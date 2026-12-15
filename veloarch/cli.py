"""The ``veloarch`` command: serve the web app, analyse a model, write a hand-over, print the version.

``analyze`` and ``handoff`` run the model in this process: they are meant for files you trust on your own machine.
The web server runs models in worker processes instead (veloarch.worker).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import socket
import sys
import threading
import time
import webbrowser
from importlib import metadata
from pathlib import Path
from typing import Any, Sequence

from . import __version__, git_commit
from .config import Settings
from .roofline import TASK_TYPES, Workload, evaluate, preset_architectures

_LOOPBACK = {"127.0.0.1", "localhost", "::1"}


# ----------------------------------------------------------------------------------------------------- formatting
def _si(value: float | None, unit: str, digits: int = 3) -> str:
    if value is None:
        return "–"
    if value == 0:
        return f"0 {unit}"
    for factor, prefix in ((1e15, "P"), (1e12, "T"), (1e9, "G"), (1e6, "M"), (1e3, "k"), (1.0, ""), (1e-3, "m"),
                           (1e-6, "µ"), (1e-9, "n"), (1e-12, "p")):
        if abs(value) >= factor:
            return f"{value / factor:.{digits}g} {prefix}{unit}"
    return f"{value:.{digits}g} {unit}"


def _time(seconds: float | None) -> str:
    if seconds is None:
        return "–"
    for factor, unit in ((1.0, "s"), (1e-3, "ms"), (1e-6, "µs")):
        if seconds >= factor:
            return f"{seconds / factor:.3g} {unit}"
    return f"{seconds * 1e9:.3g} ns"


def _shape(text: str) -> list[int]:
    """'1,3,224,224', '1x3x224x224' or '[1, 3, 224, 224]' -> [1, 3, 224, 224]."""
    parts = re.split(r"\s*[,x×]\s*", text.strip().strip("[]()").strip())
    if not all(part.isdecimal() and int(part) >= 1 for part in parts):
        raise argparse.ArgumentTypeError(f"{text!r} is not an input shape such as 1,3,224,224")
    return [int(part) for part in parts]


def _valued(value: float | None, basis: str) -> dict[str, Any] | None:
    return None if value is None else {"value": value, "basis": basis}


# ----------------------------------------------------------------------------------------------------- commands
def _serve(args: argparse.Namespace) -> int:
    settings = Settings.from_env(host=args.host, port=args.port, data_dir=args.data_dir)
    settings.ensure_data_dirs()
    import uvicorn

    url_host = "127.0.0.1" if settings.host in ("0.0.0.0", "") else ("::1" if settings.host == "::" else settings.host)
    url = f"http://{f'[{url_host}]' if ':' in url_host else url_host}:{settings.port}/"
    where = "private temporary workspaces" if settings.sessions else f"data folder {settings.data_dir}"
    print(f"VeloArch {__version__}: {url}  ({where})", flush=True)
    if settings.host not in _LOOPBACK and not settings.lock_password:
        print("WARNING: VeloArch listens beyond this computer without VELOARCH_LOCK_PASSWORD: partner IPs and "
              "uploads of own model files stay locked for everyone. List the names clients use in "
              "VELOARCH_ALLOWED_HOSTS.", file=sys.stderr)
    if args.open:
        _open_when_ready(url, url_host, settings.port)
    options: dict[str, Any] = {"host": settings.host, "port": settings.port, "workers": 1, "proxy_headers": True,
                               "forwarded_allow_ips": os.environ.get("FORWARDED_ALLOW_IPS")}
    if args.reload:
        # the reloader starts a fresh process: hand it the command-line settings through the environment
        os.environ.update({"VELOARCH_HOST": settings.host, "VELOARCH_PORT": str(settings.port),
                           "VELOARCH_DATA_DIR": str(settings.data_dir)})
        uvicorn.run("veloarch.cli:create_app_from_env", factory=True, reload=True,
                    reload_dirs=[str(Path(__file__).resolve().parent)], **options)
    else:
        from .server.app import create_server

        uvicorn.run(create_server(settings), **options)
    return 0


def create_app_from_env() -> Any:
    """App factory for ``serve --reload``: the settings come from the environment."""
    from .server.app import create_server

    return create_server(Settings.from_env())


def _open_when_ready(url: str, host: str, port: int, wait_s: float = 30.0) -> None:
    """Open the browser once the server accepts connections (in the background)."""
    def wait_and_open() -> None:
        deadline = time.monotonic() + wait_s
        while time.monotonic() < deadline:
            try:
                with socket.create_connection((host, port), timeout=0.5):
                    webbrowser.open(url)
                    return
            except OSError:
                time.sleep(0.25)

    threading.Thread(target=wait_and_open, name="veloarch-open-browser", daemon=True).start()


def _analyze(args: argparse.Namespace) -> int:
    from .analysis import analyze_file

    result = analyze_file(args.weights, args.code, args.shape, allow_code=True)
    if args.json:
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0
    name = Path(args.weights).stem
    print(f"{name}  input {'×'.join(map(str, args.shape))}  ({result['load_method']})")
    rows = [("FLOPs", _si(result["operations"], "FLOP")),
            ("memory traffic", _si(result["memory_bytes"], "B")),
            ("arithmetic intensity", f"{result['operations'] / result['memory_bytes']:.3g} FLOP/B"
             if result["memory_bytes"] else "–"),
            ("parameters", f"{result['params']:,}"),
            ("precision", f"{result['precision']['value']} ({result['precision']['basis']})"),
            ("layers measured", str(len(result["layers"]))),
            ("status", "complete" if not result["partial_analysis"] else "PARTIAL")]
    for label, value in rows:
        print(f"  {label:<22}{value}")
    for entry in result["type_breakdown"]:
        count = f"{entry['count']} layer{'s' if entry['count'] != 1 else ''}"
        print(f"    {entry['type']:<18}{count:>10}  {_si(entry['ops'], 'FLOP'):>14}")
    for note in result["load_notes"]:
        print(f"  note: {note}")
    for warning in result["warnings"]:
        print(f"  warning: {warning}")
    workload = Workload.from_model(result, name=name)
    print("\n  roofline on the presets")
    print(f"    {'hardware':<12}{'latency':>12}{'layer-by-layer':>16}{'energy':>12}{'bound by':>10}")
    for row in evaluate([workload], preset_architectures()):
        layerwise = None if row["latency_layerwise_ms"] is None else row["latency_layerwise_ms"] / 1e3
        print(f"    {row['architecture']:<12}{_time(row['latency_s']):>12}{_time(layerwise):>16}"
              f"{_si(row['energy_j'], 'J'):>12}{row['bottleneck']:>10}")
    return 0


def _handoff(args: argparse.Namespace) -> int:
    from .analysis import analyze_model, load_model
    from .handoff import default_workload_id, export_handoff, sha256_file

    weights = Path(args.weights)
    name = args.name or weights.stem
    model, method, _ = load_model(weights, args.code, allow_code=True)
    analysis = analyze_model(model, args.shape)
    precision = ({"value": args.precision, "basis": args.precision_basis} if args.precision
                 else analysis["precision"])
    result = export_handoff(
        model, analysis, args.out,
        workload_id=args.id or default_workload_id(name, args.shape),
        model_name=name,
        task_type=args.task,
        input_shape=args.shape,
        source_file={"name": weights.name, "sha256": sha256_file(weights)},
        precision=precision,
        rate_per_s=_valued(args.rate, args.rate_basis),
        deadline_ms=_valued(args.deadline, args.deadline_basis),
        use_case=args.use_case,
    )
    export = result["export"]
    print(f"hand-over {result['handoff']['model_id']} written to {result['folder']}")
    print(f"  {result['files']['onnx']['name']}: {_si(result['files']['onnx']['size'], 'B')}, "
          f"{export['nodes']} nodes, {export['exporter']} exporter, opset {export['opset']}")
    print(f"  {result['files']['handoff']['name']}: {_si(analysis['counted']['ops'], 'FLOP')} counted over "
          f"{', '.join(analysis['counted']['layer_types'])}; precision {precision['value']}")
    for note in result["notes"]:
        print(f"  note: {note}")
    return _check_with_airchitec(result["folder"])


def _check_with_airchitec(folder: str) -> int:
    try:
        from airchitec.veloarch_import import import_handoff
    except ImportError:
        print("  AIrchitec is not installed here: the folder was not checked by its importer.")
        return 0
    try:
        workload, report = import_handoff(folder)
    except ValueError as exc:
        print(f"error: AIrchitec refuses this hand-over: {exc}", file=sys.stderr)
        return 1
    print(f"  AIrchitec accepts it: workload {workload.id}, {report.onnx.layers} layers")
    print(f"  {report.check.text()}")
    for warning in [*report.onnx.warnings, *report.warnings]:
        print(f"  AIrchitec warning: {warning}")
    return 0


def _version(_: argparse.Namespace) -> int:
    try:
        torch_version = metadata.version("torch")
    except metadata.PackageNotFoundError:
        torch_version = "not installed"
    print(f"VeloArch {__version__} (commit {git_commit()}), Python {sys.version.split()[0]}, torch {torch_version}")
    return 0


# ----------------------------------------------------------------------------------------------------- parser
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="veloarch", description="Analyse PyTorch models on accelerator hardware "
                                     "and hand them over to AIrchitec for architecture exploration.")
    parser.add_argument("--version", action="version", version=f"VeloArch {__version__}")
    commands = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    serve = commands.add_parser("serve", help="run the web app (one process)")
    serve.add_argument("--host", help="address to bind (default VELOARCH_HOST or 127.0.0.1)")
    serve.add_argument("--port", type=int, help="port (default VELOARCH_PORT or 5001)")
    serve.add_argument("--data-dir", help="data folder (default VELOARCH_DATA_DIR or <repo>/var)")
    serve.add_argument("--open", action="store_true", help="open the browser when the server is ready")
    serve.add_argument("--reload", action="store_true", help="restart on code changes (development)")
    serve.set_defaults(run=_serve)

    model_args = argparse.ArgumentParser(add_help=False)
    model_args.add_argument("weights", help="model file (.pt / .pth)")
    model_args.add_argument("--code", help="class file (.py) for a state dict or a custom class")

    analyze = commands.add_parser("analyze", parents=[model_args], help="count a model's FLOPs and memory traffic")
    analyze.add_argument("--shape", type=_shape, default=[1, 3, 224, 224],
                         help="input shape, batch first (default 1,3,224,224)")
    analyze.add_argument("--json", action="store_true", help="print the full analysis as JSON")
    analyze.set_defaults(run=_analyze)

    handoff = commands.add_parser("handoff", parents=[model_args],
                                  help="write an AIrchitec hand-over folder (model.onnx + handoff.json)")
    handoff.add_argument("--shape", type=_shape, required=True, help="input shape, batch first, e.g. 1,3,224,224")
    handoff.add_argument("--out", required=True, help="the hand-over folder to write")
    handoff.add_argument("--name", help="model name (default: the file name)")
    handoff.add_argument("--id", help="workload id (default wl_va_<name>_<shape>)")
    handoff.add_argument("--task", default="other", choices=TASK_TYPES, help="task type (default other)")
    handoff.add_argument("--precision", help="deployment precision, e.g. int8 (default: the parameters' dtype)")
    handoff.add_argument("--precision-basis", default="deployment precision given on the VeloArch command line",
                         help="who stated the precision, and where")
    handoff.add_argument("--rate", type=float, help="inferences per second a use case needs")
    handoff.add_argument("--rate-basis", default="stated on the VeloArch command line",
                         help="who stated the rate, and where")
    handoff.add_argument("--deadline", type=float, help="deadline per inference in ms")
    handoff.add_argument("--deadline-basis", default="stated on the VeloArch command line",
                         help="who stated the deadline, and where")
    handoff.add_argument("--use-case", help="AIrchitec use-case id (UC_ followed by letters, digits or _)")
    handoff.set_defaults(run=_handoff)

    version = commands.add_parser("version", help="print the version")
    version.set_defaults(run=_version)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.run(args)
    except ValueError as exc:          # a problem with the input: say it plainly, no traceback
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
