"""VeloArch -> AIrchitec hand-over: the ONNX export and ``handoff.json`` (contract airchitec.veloarch_handoff 1.0).

A hand-over is one folder holding ``model.onnx`` and ``handoff.json``, as AIrchitec's interface note
(docs/interfaces/VELOARCH_TO_AIRCHITEC.md in AIrchitec) describes. ``export_handoff`` runs the model, so it is used
only inside the worker process; torch and onnx are imported when it runs. The other helpers
(``default_workload_id``, ``handoff_blockers``, ``sha256_file``) are pure and safe to use in the web server.
"""
from __future__ import annotations

import contextlib
import copy
import datetime as dt
import hashlib
import io
import json
import math
import os
import re
import threading
import warnings
from pathlib import Path, PureWindowsPath
from typing import Any, Callable, Mapping, Sequence

from . import __version__, git_commit
from .roofline import OPS_PER_MAC, normalize_task_type

FORMAT = "airchitec.veloarch_handoff"
FORMAT_VERSION = "1.0"
ONNX_NAME = "model.onnx"
HANDOFF_NAME = "handoff.json"
LEGACY_OPSET = 17          # TorchScript-based exporter: the opset of the interface note
DYNAMO_OPSET = 18          # torch.export-based exporter: its native opset (no version conversion)
PRECISIONS =("int4", "int8", "int16", "int32", "fp8", "fp16", "bf16", "fp32", "fp64")
WORKLOAD_ID_MAX = 128
DEFAULT_ID_MAX = 64

_FOLD_MAX_ELEMENTS = 4096      # shape arithmetic is small; larger tensors (weights) are never folded
_FOLD_MAX_ROUNDS = 64
_NEVER_FOLD = frozenset({"RandomNormal", "RandomNormalLike", "RandomUniform", "RandomUniformLike", "Multinomial",
                         "Bernoulli"})

WORKLOAD_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
USE_CASE_RE = re.compile(r"UC_[A-Za-z0-9_]+")
# An '@' that could start the domain part of an e-mail address; AIrchitec refuses personal data in copied texts.
_EMAIL_AT = re.compile(r"@(?=[^\s@]*\.[^\s@])")
_SHA256_RE = re.compile(r"[0-9a-f]{64}")

_EXPORT_LOCK = threading.Lock()     # torch.onnx.export keeps process-wide state: one export at a time


class HandoffError(ValueError):
    """A hand-over that cannot be written; the message says why in plain words."""


# ----------------------------------------------------------------------------------------------------- pure helpers
def default_workload_id(model_name: str, input_shape: Sequence[int]) -> str:
    """``wl_va_<slug>_<B>x<C>x<H>x<W>``: lower-case, [a-z0-9_] slug, at most 64 characters."""
    dims = "x".join(str(int(d)) for d in input_shape)
    slug = re.sub(r"[^a-z0-9]+", "_", str(model_name).lower()).strip("_") or "model"
    room = max(1, DEFAULT_ID_MAX - len("wl_va_") - len(dims) - 1)
    slug = slug[:room].strip("_") or "model"
    return f"wl_va_{slug}_{dims}"[:DEFAULT_ID_MAX]


def handoff_blockers(model: Mapping[str, Any]) -> list[str]:
    """Why a model record (or analysis result) cannot be handed over; empty when it can be."""
    if model.get("kind") == "manual":
        return ["A model entered by hand has no network to export: attaching a model to a use case needs an "
                "analysed model file."]
    blockers = []
    if model.get("has_conv3d"):
        blockers.append("The exploration engine does not import 3-D convolutions: this model contains Conv3d or "
                        "3-D pooling layers, so it cannot be attached to a use case.")
    counted = model.get("counted") or {}
    if not counted.get("layer_types"):
        blockers.append("The model cannot be attached to a use case: nothing VeloArch counts can be cross-checked "
                        "(no Conv1d, Conv2d or Linear layer ran in the analysis).")
    elif model.get("partial_analysis") and not counted.get("ops"):
        blockers.append("The model cannot be attached to a use case: the analysis is partial and counted no "
                        "operations to cross-check.")
    return blockers


def sha256_file(path: str | os.PathLike[str]) -> str:
    """Lower-case hex SHA-256 of a file."""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _clean_text(text: Any, what: str, notes: list[str]) -> str:
    """One line of text without e-mail-like parts (an '@' before a domain becomes ' at ')."""
    line = " ".join(str(text or "").split())
    cleaned = _EMAIL_AT.sub(" at ", line)
    if cleaned != line:
        notes.append(f"An e-mail-like text in the {what} was changed ('@' -> 'at'): AIrchitec refuses personal data.")
    return cleaned


def _valued(entry: Any, what: str, notes: list[str]) -> dict[str, Any] | None:
    """An optional {"value": number > 0, "basis": text} entry (rate, deadline)."""
    if entry is None:
        return None
    if not isinstance(entry, Mapping):
        raise HandoffError(f"the {what} must be given as a value and a basis")
    value = entry.get("value")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise HandoffError(f"the {what} must be a number greater than 0, got {value!r}")
    basis = _clean_text(entry.get("basis"), f"{what} basis", notes)
    if not basis:
        raise HandoffError(f"the {what} needs a basis: say who stated it and where")
    return {"value": value, "basis": basis}


def _checked_precision(entry: Any, notes: list[str]) -> dict[str, str]:
    if not isinstance(entry, Mapping) or entry.get("value") not in PRECISIONS:
        value = entry.get("value") if isinstance(entry, Mapping) else entry
        raise HandoffError(f"the precision must be one of {', '.join(PRECISIONS)}, got {value!r}")
    basis = _clean_text(entry.get("basis"), "precision basis", notes)
    if not basis:
        raise HandoffError("the precision needs a basis, such as 'dtype of the model parameters'")
    return {"value": entry["value"], "basis": basis}


def _source_file(entry: Any, notes: list[str]) -> dict[str, str]:
    if not isinstance(entry, Mapping):
        raise HandoffError("the source file must be given as a name and a SHA-256")
    name = PureWindowsPath(" ".join(str(entry.get("name") or "").split())).name   # no folder in either syntax
    name = _clean_text(name, "source file name", notes)
    if name in ("", ".", ".."):
        raise HandoffError("the source file needs a file name")
    sha256 = str(entry.get("sha256") or "").strip().lower()
    if not _SHA256_RE.fullmatch(sha256):
        raise HandoffError("the source file's SHA-256 must be 64 hexadecimal digits")
    return {"name": name, "sha256": sha256}


def _run_at() -> str:
    """Minutes, UTC, no zone: the contract's YYYY-MM-DDThh:mm."""
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M")


def _write_json(path: Path, document: Mapping[str, Any]) -> None:
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + "\n", "utf-8")
    os.replace(temporary, path)


# ----------------------------------------------------------------------------------------------------- export
def export_handoff(model: Any, analysis: Mapping[str, Any], out_dir: str | os.PathLike[str], *, workload_id: str,
                   model_name: str, task_type: str, input_shape: Sequence[int], source_file: Mapping[str, Any],
                   precision: Mapping[str, Any], rate_per_s: Mapping[str, Any] | None = None,
                   deadline_ms: Mapping[str, Any] | None = None, use_case: str | None = None) -> dict[str, Any]:
    """Export ``model`` to ``out_dir/model.onnx`` and write ``out_dir/handoff.json``.

    ``analysis`` is ``veloarch.analysis.analyze_model``'s result for the same model and input shape. Everything is
    checked before a file is written; refusals raise HandoffError (a ValueError) with a plain message.
    Returns {"folder", "files": {"onnx": {name, sha256, size}, "handoff": {name}}, "handoff": <handoff.json>,
    "export": {"exporter", "opset", "nodes"}, "notes": [..]}.
    """
    blockers = handoff_blockers(analysis)
    if blockers:
        raise HandoffError(" ".join(blockers))
    notes: list[str] = []
    if not isinstance(workload_id, str) or not WORKLOAD_ID_RE.fullmatch(workload_id) \
            or len(workload_id) > WORKLOAD_ID_MAX:
        raise HandoffError(f"the workload id {workload_id!r} must start with a letter or digit and use only letters, "
                           f"digits, '_', '.' and '-' (at most {WORKLOAD_ID_MAX} characters)")
    name = _clean_text(model_name, "model name", notes)
    if not name:
        raise HandoffError("the model needs a name")
    shape = list(input_shape)
    if len(shape) < 2 or any(isinstance(d, bool) or not isinstance(d, int) or d < 1 for d in shape):
        raise HandoffError("the input shape must give at least two whole numbers of at least 1, the batch first")
    analysed = analysis.get("input_shape")
    if analysed is not None and list(analysed) != shape:
        raise HandoffError(f"the analysis used the input shape {analysed}, the export {shape}: VeloArch's totals "
                           f"would not describe the exported model")
    if use_case is not None and not (isinstance(use_case, str) and USE_CASE_RE.fullmatch(use_case)):
        raise HandoffError(f"{use_case!r} is not a use-case id (UC_ followed by letters, digits or '_')")
    counted = analysis["counted"]
    totals = {"ops": float(counted["ops"]), "memory_bytes": float(analysis["memory_bytes"]),
              "ops_per_mac": OPS_PER_MAC, "counted_layers": list(counted["layer_types"])}
    if not all(math.isfinite(totals[key]) and totals[key] >= 0 for key in ("ops", "memory_bytes")):
        raise HandoffError("VeloArch's totals are not finite non-negative numbers")
    optional: dict[str, Any] = {}
    for key, what, entry in (("rate_per_s", "rate (1/s)", rate_per_s), ("deadline_ms", "deadline (ms)", deadline_ms)):
        valued = _valued(entry, what, notes)
        if valued is not None:
            optional[key] = valued
    if use_case is not None:
        optional["use_case"] = use_case
    source = _source_file(source_file, notes)
    checked_precision = _checked_precision(precision, notes)

    folder = Path(out_dir)
    folder.mkdir(parents=True, exist_ok=True)
    for stale in (ONNX_NAME, ONNX_NAME + ".data", HANDOFF_NAME):
        (folder / stale).unlink(missing_ok=True)
    export = _export_onnx(model, shape, folder / ONNX_NAME, notes)
    onnx_path = folder / ONNX_NAME
    onnx_entry = {"name": ONNX_NAME, "sha256": sha256_file(onnx_path), "size": onnx_path.stat().st_size}
    document = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "model_id": workload_id,
        "model_name": name,
        "task_type": normalize_task_type(task_type),
        "source_file": source,
        "onnx_file": {"name": ONNX_NAME, "sha256": onnx_entry["sha256"]},
        "input_shape": shape,
        "precision": checked_precision,
        **optional,
        "veloarch": {"version": __version__, "commit": git_commit(), "run_at": _run_at()},
        "totals": totals,
        "partial_analysis": bool(analysis["partial_analysis"]),
    }
    _write_json(folder / HANDOFF_NAME, document)
    return {"folder": str(folder), "files": {"onnx": onnx_entry, "handoff": {"name": HANDOFF_NAME}},
            "handoff": document, "export": export, "notes": notes}


def _export_onnx(model: Any, shape: list[int], path: Path, notes: list[str]) -> dict[str, Any]:
    """Write an fp32 eval copy of the model as ONNX with one input: the TorchScript-based exporter at opset 17
    first, the torch.export-based one at opset 18 (weights inside the file) as the fallback. Shape arithmetic the
    exporter left in the graph is folded into constants (see _fold_static_shapes)."""
    import onnx
    import torch

    scripted = isinstance(model, torch.jit.ScriptModule)
    failures: list[str] = []
    with _EXPORT_LOCK, warnings.catch_warnings(), contextlib.redirect_stdout(io.StringIO()):
        warnings.simplefilter("ignore")
        probe = copy.deepcopy(model)
        if any(t.is_floating_point() and t.dtype != torch.float32 for t in probe.parameters()):
            probe = probe.float()
        probe.eval()
        x = torch.zeros(shape, dtype=torch.float32)
        fastpath = torch.backends.mha.get_fastpath_enabled()
        torch.backends.mha.set_fastpath_enabled(False)   # fused attention kernels have no ONNX export
        try:
            exporter = _try_export(failures, "TorchScript exporter", lambda: torch.onnx.export(
                probe, (x,), str(path), dynamo=False, opset_version=LEGACY_OPSET, input_names=["input"]),
                "torchscript", path)
            if exporter is None and not scripted:          # torch.export cannot capture a TorchScript module
                exporter = _try_export(failures, "torch.export exporter", lambda: torch.onnx.export(
                    probe, (x,), str(path), dynamo=True, opset_version=DYNAMO_OPSET, external_data=False,
                    input_names=["input"]), "dynamo", path)
        finally:
            torch.backends.mha.set_fastpath_enabled(fastpath)
    if exporter is None:
        raise HandoffError("the model could not be exported to ONNX (" + "; ".join(failures) + ")")

    graph = onnx.load(str(path), load_external_data=False)
    constants = {init.name for init in graph.graph.initializer}
    inputs = [value for value in graph.graph.input if value.name not in constants]
    if len(inputs) != 1 or len(inputs[0].type.tensor_type.shape.dim) != len(shape):
        path.unlink(missing_ok=True)
        raise HandoffError(f"the exported model has {len(inputs)} input(s); a hand-over needs exactly one input of "
                           f"rank {len(shape)}")
    folded, unknown = _fold_static_shapes(graph)
    if folded:
        onnx.save(graph, str(path))
        notes.append(f"{folded} shape computation(s) in the exported graph were replaced by their values (the input "
                     f"shape is fixed), so that every tensor shape is known.")
    if unknown:
        notes.append(f"{unknown} tensor(s) of the exported graph still have an unknown shape; AIrchitec may refuse "
                     f"the import.")
    opset = next((o.version for o in graph.opset_import if o.domain in ("", "ai.onnx")), None)
    return {"exporter": exporter, "opset": opset, "nodes": len(graph.graph.node)}


def _static_shapes(model: Any) -> dict[str, list[int]]:
    """Tensor name -> shape for every tensor whose shape ONNX shape inference fully determines."""
    from onnx import shape_inference

    inferred = shape_inference.infer_shapes(model, strict_mode=False, data_prop=True)
    shapes: dict[str, list[int]] = {}
    for value in (*inferred.graph.input, *inferred.graph.value_info, *inferred.graph.output):
        tensor = value.type.tensor_type
        if tensor.HasField("shape") and all(d.HasField("dim_value") for d in tensor.shape.dim):
            shapes[value.name] = [d.dim_value for d in tensor.shape.dim]
    return shapes


def _fold_static_shapes(model: Any) -> tuple[int, int]:
    """Replace shape arithmetic by constants, in place: ``(nodes folded, tensors still without a static shape)``.

    The exporters may compute sizes at run time (``Shape`` -> ``Div`` -> ``Slice``, e.g. for ``chunk``), which
    ONNX shape inference cannot follow, and AIrchitec refuses a tensor of unknown shape. With the input shape
    fixed, every ``Shape`` of a known shape and every small node whose inputs are all constants has one value,
    so the graph is unchanged in meaning. Weights are never touched (only tensors up to _FOLD_MAX_ELEMENTS).
    """
    import numpy as np
    from onnx import AttributeProto, helper, numpy_helper
    from onnx.reference import ReferenceEvaluator

    graph = model.graph
    opsets = {o.domain or "": o.version for o in model.opset_import}
    folded = 0
    shapes = _static_shapes(model)
    for _ in range(_FOLD_MAX_ROUNDS):
        if all(o in shapes for node in graph.node for o in node.output if o):
            break
        known = {init.name: numpy_helper.to_array(init) for init in graph.initializer
                 if math.prod(init.dims) <= _FOLD_MAX_ELEMENTS}
        nodes, changed = [], 0
        for node in graph.node:
            values = None
            if node.domain not in ("", "ai.onnx") or node.op_type in _NEVER_FOLD or any(
                    a.type in (AttributeProto.GRAPH, AttributeProto.GRAPHS) for a in node.attribute):
                pass
            elif node.op_type == "Shape" and node.input[0] in shapes:
                start = next((a.i for a in node.attribute if a.name == "start"), 0)
                end = next((a.i for a in node.attribute if a.name == "end"), None)
                values = [np.array(shapes[node.input[0]][start:end], dtype=np.int64)]
            elif node.op_type == "Constant" or (node.input and all(i in known for i in node.input if i)):
                try:
                    values = ReferenceEvaluator(node, opsets=opsets).run(None, {i: known[i] for i in node.input if i})
                except Exception:   # an operator the reference runtime cannot evaluate: leave it in the graph
                    values = None
            if values is None or any(np.asarray(v).size > _FOLD_MAX_ELEMENTS for v in values):
                nodes.append(node)
                continue
            known.update((name, np.asarray(v)) for name, v in zip(node.output, values))
            if node.op_type == "Constant":
                nodes.append(node)
                continue
            changed += 1
            nodes.extend(helper.make_node("Constant", [], [name], value=numpy_helper.from_array(np.asarray(v), name))
                         for name, v in zip(node.output, values))
        if not changed:
            break
        folded += changed
        graph.ClearField("node")
        graph.node.extend(nodes)
        shapes = _static_shapes(model)
    if folded:
        _drop_unused_constants(graph)       # removes only constants: the other shapes stay as inferred
    return folded, sum(1 for node in graph.node for o in node.output if o and o not in shapes)


def _drop_unused_constants(graph: Any) -> None:
    while True:
        used = {i for node in graph.node for i in node.input} | {o.name for o in graph.output}
        kept = [n for n in graph.node if n.op_type != "Constant" or any(o in used for o in n.output)]
        if len(kept) == len(graph.node):
            return
        graph.ClearField("node")
        graph.node.extend(kept)


def _try_export(failures: list[str], label: str, run: Callable[[], Any], exporter: str, path: Path) -> str | None:
    """Run one exporter; on failure record why, remove what it wrote and return None."""
    side_file = path.with_name(path.name + ".data")
    try:
        run()
        if side_file.exists():    # the hand-over hash must cover the weights: one self-contained file
            raise RuntimeError("the weights were written to a separate file")
        return exporter
    except Exception as exc:
        failures.append(f"{label}: {type(exc).__name__}: {' '.join(str(exc).split())[:300]}")
        for stale in (path, side_file):
            stale.unlink(missing_ok=True)
        return None
