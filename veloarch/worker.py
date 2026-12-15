"""VeloArch worker: run one model task (analysis or hand-over export) in a child process.

Child side::

    python -m veloarch.worker TASK_JSON RESULT_JSON

TASK_JSON is {"task": "analyze", "weights", "code", "input_shape", "allow_code"} or {"task": "handoff", "weights",
"code", "input_shape", "allow_code", "out_dir", "workload_id", "model_name", "task_type", "source_file",
"precision", "rate_per_s", "deadline_ms", "use_case"}. The worker writes RESULT_JSON as {"ok": true, "result": {...}}
or {"ok": false, "error": "plain message", "kind": "user" | "internal", "trace": "..."} and exits with 0 in both
cases; any other exit is a crash.

Parent side: ``run_task(task, timeout, workdir, cancel=None)`` starts the child in its own session (process group),
waits, and kills the whole group on timeout or cancellation. This module imports neither torch nor the analysis
code at import time, so the web server can use ``run_task`` freely.
"""
from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Mapping, Sequence

POLL_SECONDS = 0.1
LOG_TAIL_CHARS = 4000
_SUBJECT = {"analyze": "the analysis", "handoff": "the hand-over export"}
_PATH_FIELDS = ("weights", "code", "out_dir")
_HIDDEN_ENV = ("VELOARCH_AUTH_USER", "VELOARCH_AUTH_PASSWORD",    # the child runs user code: no server secrets
               "VELOARCH_LOCK_PASSWORD")
_PACKAGE_PARENT = Path(__file__).resolve().parent.parent


# ----------------------------------------------------------------------------------------------------- parent side
def run_task(task: Mapping[str, Any], timeout: float, workdir: str | os.PathLike[str], *,
             cancel: threading.Event | None = None) -> dict[str, Any]:
    """Run ``task`` in a worker process and return its result; never raises for a failing task.

    Returns the worker's {"ok": true, "result": ...} or {"ok": false, "error", "kind", "trace"}, where ``kind`` is
    "user" or "internal" (reported by the worker), "timeout", "cancelled" or "crashed" (decided here). ``workdir``
    holds the task's temporary folder, which is also the worker's working directory (files the model code writes
    land there) and is removed afterwards; relative paths in the task are relative to the caller's working
    directory. Setting ``cancel`` stops the task within POLL_SECONDS.
    """
    subject = _SUBJECT.get(str(task.get("task")), "the task")
    payload = {key: os.path.abspath(value) if key in _PATH_FIELDS and value else value for key, value in task.items()}
    root = Path(workdir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="task-", dir=root))
    try:
        task_path, result_path, log_path = folder / "task.json", folder / "result.json", folder / "worker.log"
        task_path.write_text(json.dumps(payload, allow_nan=False), "utf-8")
        with open(log_path, "wb") as log:
            process = subprocess.Popen(
                [sys.executable, "-m", "veloarch.worker", str(task_path), str(result_path)],
                cwd=folder, env=_child_env(), stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                start_new_session=True)
            try:
                outcome = _wait(process, timeout, cancel)
            finally:
                _kill_group(process)          # also ends anything the task left running
        if outcome == "timeout":
            return _failure(f"{subject} took longer than {timeout:g} s and was stopped", "timeout")
        if outcome == "cancelled":
            return _failure(f"{subject} was cancelled", "cancelled")
        if process.returncode == 0 and result_path.is_file():
            try:
                return json.loads(result_path.read_text("utf-8"))
            except ValueError:
                pass
        return _failure(f"{subject} stopped unexpectedly ({_exit_reason(process.returncode)})", "crashed",
                        _tail(log_path))
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _child_env() -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if key not in _HIDDEN_ENV}
    env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(_PACKAGE_PARENT), env.get("PYTHONPATH"))))
    env["PYTHONUNBUFFERED"] = "1"      # output reaches the log even when the process dies
    env["PYTHONFAULTHANDLER"] = "1"    # and a hard crash (segfault, abort) logs the Python stack
    return env


def _wait(process: subprocess.Popen, timeout: float, cancel: threading.Event | None) -> str:
    deadline = time.monotonic() + timeout
    while True:
        try:
            process.wait(timeout=POLL_SECONDS)
            return "done"
        except subprocess.TimeoutExpired:
            pass
        if cancel is not None and cancel.is_set():
            return "cancelled"
        if time.monotonic() >= deadline:
            return "timeout"


def _kill_group(process: subprocess.Popen) -> None:
    """Kill the worker's whole process group (the worker leads it) and reap the worker."""
    try:
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGKILL)
        elif process.poll() is None:
            process.kill()
    except (ProcessLookupError, PermissionError):
        pass                                   # the group is already gone
    process.wait()


def _exit_reason(code: int | None) -> str:
    if code is not None and code < 0:
        try:
            name = signal.Signals(-code).name
        except ValueError:
            name = f"signal {-code}"
        hint = ", possibly out of memory" if name == "SIGKILL" else ""
        return f"killed by {name}{hint}"
    return f"exit code {code}" if code else "no result was written"


def _tail(path: Path) -> str:
    try:
        text = path.read_text("utf-8", errors="replace")
    except OSError:
        return ""
    return text[-LOG_TAIL_CHARS:]


def _failure(message: str, kind: str, trace: str = "") -> dict[str, Any]:
    return {"ok": False, "error": message, "kind": kind, "trace": trace}


# ----------------------------------------------------------------------------------------------------- child side
def execute(task: Mapping[str, Any]) -> dict[str, Any]:
    """Run one task in this process (the worker's body); raises ValueError for a problem with the user's input."""
    kind = task.get("task")
    if kind == "analyze":
        from .analysis import analyze_file

        return analyze_file(task["weights"], task.get("code"), task["input_shape"], bool(task.get("allow_code")))
    if kind == "handoff":
        return _handoff(task)
    raise ValueError(f"unknown worker task {kind!r}; expected 'analyze' or 'handoff'")


def _handoff(task: Mapping[str, Any]) -> dict[str, Any]:
    from .analysis import analyze_model, load_model
    from .handoff import default_workload_id, export_handoff, sha256_file

    weights, shape = Path(task["weights"]), list(task["input_shape"])
    model, _, _ = load_model(weights, task.get("code"), bool(task.get("allow_code")))
    analysis = analyze_model(model, shape)
    name = task.get("model_name") or weights.stem
    return export_handoff(
        model, analysis, task["out_dir"],
        workload_id=task.get("workload_id") or default_workload_id(name, shape),
        model_name=name,
        task_type=task.get("task_type") or "other",
        input_shape=shape,
        source_file=task.get("source_file") or {"name": weights.name, "sha256": sha256_file(weights)},
        precision=task.get("precision") or analysis["precision"],
        rate_per_s=task.get("rate_per_s"),
        deadline_ms=task.get("deadline_ms"),
        use_case=task.get("use_case"),
    )


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) != 2:
        print("usage: python -m veloarch.worker TASK_JSON RESULT_JSON", file=sys.stderr)
        return 2
    task_path, result_path = Path(args[0]), Path(args[1])
    try:
        payload: dict[str, Any] = {"ok": True, "result": execute(json.loads(task_path.read_text("utf-8")))}
    except ValueError as exc:
        payload = _failure(str(exc), "user")
    except MemoryError:
        payload = _failure("there was not enough memory to load or run the model; try a smaller input shape",
                           "user")
    except SystemExit:
        payload = _failure("the model code called exit() instead of returning", "user")
    except Exception as exc:
        payload = _failure(f"internal error in the worker ({type(exc).__name__}: {exc})", "internal",
                           traceback.format_exc())
    try:
        text = json.dumps(payload, allow_nan=False)
    except ValueError as exc:
        text = json.dumps(_failure(f"internal error in the worker: the result is not valid JSON ({exc})",
                                   "internal", traceback.format_exc()))
    partial = result_path.with_name(result_path.name + ".tmp")
    partial.write_text(text, "utf-8")
    os.replace(partial, result_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
