"""What VeloArch's jobs do, and the records they write.

* :func:`analyse_model`: load and analyse a model in a worker process, then save its model record.
* :func:`hand_over`: export a model for AIrchitec in a worker process (ONNX + handoff.json), check the
  package with AIrchitec's own reader, store it under handoffs/<workload id>/, import it into a
  scenario and, if asked, assign it to a use case. Stages: exporting, validating, importing,
  assigning, done.

Model code runs only in the worker; this module never imports torch.
"""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import shutil
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Sequence

from veloarch.handoff import FORMAT, HANDOFF_NAME, default_workload_id, handoff_blockers, sha256_file

from .airchitec_bridge import AirchitecBridge, BridgeError, import_summary
from .jobs import JobContext, JobFailed
from .store import Store, install_dir


def utc_now() -> str:
    """ISO 8601 UTC with milliseconds: records sort by it, newest first, even when made in the same second."""
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def json_safe(value: Any) -> Any:
    """``value`` with every non-finite float replaced by None: JSON has no NaN or infinity."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    return value


def file_entry(path: Path, name: Optional[str] = None) -> dict:
    """{name, sha256, size} of a file (``name`` defaults to the file's own)."""
    return {"name": name or path.name, "sha256": sha256_file(path), "size": path.stat().st_size}


# ------------------------------------------------------------------------------- model records
def model_record(*, model_id: str, name: str, task_type: str, kind: str, input_shape: Sequence[int],
                 source: dict, analysis: dict) -> dict:
    """The stored model record built from the worker's analysis (``veloarch.analysis.analyze_file``)."""
    a = json_safe(analysis)
    operations = float(a.get("operations") or 0.0)
    memory_bytes = float(a.get("memory_bytes") or 0.0)
    layers = list(a.get("layers") or [])
    return {
        "id": model_id, "name": name, "task_type": task_type, "kind": kind, "input_shape": list(input_shape),
        "created_at": utc_now(),
        "source": {"weights": source.get("weights"), "code": source.get("code"),
                   "sample_id": source.get("sample_id"), "load_method": a.get("load_method"),
                   "load_notes": list(a.get("load_notes") or [])},
        "precision": a.get("precision"), "params": a.get("params"),
        "operations": operations, "operations_hooks": a.get("operations_hooks"), "counted": a.get("counted"),
        "memory_bytes": memory_bytes, "input_bytes": float(a.get("input_bytes") or 0.0),
        "arithmetic_intensity": operations / memory_bytes if memory_bytes > 0 else None,
        "coverage": a.get("coverage"), "forward_ok": bool(a.get("forward_ok")),
        "forward_error": a.get("forward_error"), "partial_analysis": bool(a.get("partial_analysis")),
        "warnings": list(a.get("warnings") or []),
        "uncounted_layer_types": dict(a.get("uncounted_layer_types") or {}),
        "has_conv3d": bool(a.get("has_conv3d")), "layer_count": len(layers),
        "type_breakdown": list(a.get("type_breakdown") or []), "layers": layers,
    }


def manual_model_record(*, model_id: str, name: str, task_type: str, operations: float,
                        memory_bytes: float) -> dict:
    """A model given by its totals only (no file, no layers)."""
    return {
        "id": model_id, "name": name, "task_type": task_type, "kind": "manual", "input_shape": None,
        "created_at": utc_now(),
        "source": {"weights": None, "code": None, "sample_id": None, "load_method": None, "load_notes": []},
        "precision": None, "params": None, "operations": float(operations), "operations_hooks": None,
        "counted": None, "memory_bytes": float(memory_bytes), "input_bytes": 0.0,
        "arithmetic_intensity": operations / memory_bytes if memory_bytes > 0 else None,
        "coverage": None, "forward_ok": True, "forward_error": None, "partial_analysis": False,
        "warnings": [], "uncounted_layer_types": {}, "has_conv3d": False, "layer_count": 0,
        "type_breakdown": [], "layers": [],
    }


def handoff_readiness(record: dict, files_present: bool) -> dict:
    """{"ready", "blockers", "default_workload_id"}: whether the model can be handed over to AIrchitec, and the
    workload id a hand-over gets unless the user names one."""
    blockers = handoff_blockers(record)
    exportable = record.get("kind") != "manual" and bool(record.get("input_shape"))
    if exportable and not files_present:
        blockers.insert(0, "The model file is no longer available on the server.")
    default_id = default_workload_id(record["name"], record["input_shape"]) if exportable else None
    return {"ready": not blockers, "blockers": blockers, "default_workload_id": default_id}


# ------------------------------------------------------------------------------------- analysis
@dataclass(frozen=True)
class AnalysisPlan:
    model_id: str
    name: str
    task_type: str
    kind: str                       # "file" | "sample"
    input_shape: list[int]
    weights: Path
    code: Optional[Path]
    allow_code: bool
    source: dict                    # {"weights": {name, sha256, size}, "code": {...} | None, "sample_id": ...}
    owns_folder: bool               # the model folder holds the upload: remove it when no record results


def analyse_model(ctx: JobContext, store: Store, plan: AnalysisPlan) -> dict:
    """Job: analyse the model in a worker process and save its record; returns the record."""
    saved = False
    try:
        ctx.progress("analysing", "Loading the model and running one forward pass in a separate process")
        analysis = ctx.run_worker({"task": "analyze", "weights": str(plan.weights),
                                   "code": str(plan.code) if plan.code else None,
                                   "input_shape": list(plan.input_shape), "allow_code": plan.allow_code})
        ctx.progress("saving", "Saving the model record")
        record = model_record(model_id=plan.model_id, name=plan.name, task_type=plan.task_type, kind=plan.kind,
                              input_shape=plan.input_shape, source=plan.source, analysis=analysis)
        store.write_model(record)
        saved = True
        return record
    finally:
        if plan.owns_folder and not saved:
            shutil.rmtree(store.model_dir(plan.model_id), ignore_errors=True)


# ------------------------------------------------------------------------------------- hand-over
@dataclass(frozen=True)
class HandoffPlan:
    model: dict                     # the model record
    weights: Path
    code: Optional[Path]
    allow_code: bool
    workload_id: str
    precision: dict                 # {"value", "basis"}
    rate_per_s: Optional[dict]      # {"value", "basis"} or None
    deadline_ms: Optional[dict]
    use_case: Optional[str]
    scenario: str
    assign: Optional[dict]          # {"uc", "role", "rate", "deadline_ms"} or None
    replace: bool


def check_package(folder: Path) -> dict:
    """VeloArch's own checks of a hand-over package (used when AIrchitec is not installed): handoff.json
    has the contract's format and names an ONNX file in the folder whose SHA-256 matches."""
    try:
        doc = json.loads((folder / HANDOFF_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise JobFailed(f"the hand-over package has no readable {HANDOFF_NAME} ({err})", "internal") from None
    if not isinstance(doc, dict) or doc.get("format") != FORMAT or \
            not str(doc.get("format_version", "")).startswith("1."):
        raise JobFailed(f"{HANDOFF_NAME} is not a version 1 hand-over ({FORMAT})", "internal")
    onnx = doc.get("onnx_file") if isinstance(doc.get("onnx_file"), dict) else {}
    name = onnx.get("name")
    if not isinstance(name, str) or Path(name).name != name or not (folder / name).is_file():
        raise JobFailed(f"{HANDOFF_NAME} names no ONNX file of the package", "internal")
    if sha256_file(folder / name) != onnx.get("sha256"):
        raise JobFailed(f"the SHA-256 of {name} is not the one in {HANDOFF_NAME}", "internal")
    return doc


def commit_package(store: Store, staging: Path, workload_id: str) -> Path:
    """Move a checked package from its staging folder to handoffs/<workload_id>/, replacing an older one."""
    return install_dir(staging, store.handoff_dir(workload_id))


def _not_checked(handoff: dict, reason: Optional[str]) -> dict:
    """The ``airchitec`` part of a record whose package AIrchitec did not read."""
    totals = handoff.get("totals") if isinstance(handoff.get("totals"), dict) else {}
    return {"imported": False, "reason": reason, "scenario": None, "workload_id": None, "replaced": False,
            "layers": 0, "skipped": {}, "unsupported": {}, "warnings": [],
            "crosscheck": {"veloarch_ops": totals.get("ops"), "airchitec_ops": None, "ratio": None,
                           "text": "Not cross-checked: AIrchitec is not installed."}}


def hand_over(ctx: JobContext, store: Store, bridge: AirchitecBridge, plan: HandoffPlan,
              commit_lock: threading.Lock) -> dict:
    """Job: export, check, store, import and assign one hand-over; returns its record (also saved).

    Cancelling stops the job until the package is stored; from then on it completes, so that the
    package, the record and AIrchitec's scenario always agree.
    """
    model, wid = plan.model, plan.workload_id
    staging_root = store.make_tmp_dir("handoff-")
    staging = staging_root / wid
    staging.mkdir()
    try:
        ctx.progress("exporting", "Exporting the model to ONNX in a separate process")
        export = ctx.run_worker({
            "task": "handoff", "weights": str(plan.weights), "code": str(plan.code) if plan.code else None,
            "input_shape": list(model["input_shape"]), "allow_code": plan.allow_code, "out_dir": str(staging),
            "workload_id": wid, "model_name": model["name"], "task_type": model["task_type"],
            "source_file": {"name": model["source"]["weights"]["name"],
                            "sha256": model["source"]["weights"]["sha256"]},
            "precision": plan.precision, "rate_per_s": plan.rate_per_s, "deadline_ms": plan.deadline_ms,
            "use_case": plan.use_case})
        export = json_safe(export)
        if bridge.available:
            ctx.progress("validating", "Checking the package with AIrchitec's reader")
            try:
                validated = bridge.validate_handoff(staging)
            except BridgeError as err:
                raise JobFailed(str(err)) from None
            airchitec_part = {"imported": False, "reason": None, "scenario": plan.scenario, "workload_id": None,
                              "replaced": False, **json_safe(import_summary(validated[1]))}
        else:
            ctx.progress("validating", "Checking the package")
            check_package(staging)
            validated = None
            airchitec_part = _not_checked(export.get("handoff") or {}, bridge.reason)
        ctx.check_cancelled()
        with commit_lock:
            if not plan.replace and store.handoff_dir(wid).exists():
                raise JobFailed(f"a hand-over with workload id {wid!r} exists: allow replacing it, or choose "
                                "another workload id")
            folder = commit_package(store, staging, wid)
            record = {"id": wid, "model_id": model["id"], "model_name": model["name"], "created_at": utc_now(),
                      "status": "exported", "error": None, "files": export.get("files"),
                      "handoff": export.get("handoff"), "export": export.get("export"),
                      "notes": list(export.get("notes") or []), "airchitec": airchitec_part,
                      "assignment": None}
            store.write_handoff(record)
        if not bridge.available:
            ctx.progress("done", "Package exported (AIrchitec is not installed)", cancellable=False)
            return record

        try:
            _import_and_assign(ctx, store, bridge, plan, record, folder, validated)
        except Exception as err:                 # the stored package stays; the record says what failed
            record["status"] = "failed"
            record["error"] = str(err) if isinstance(err, JobFailed) else \
                "an internal error stopped the hand-over: see the server log"
            store.write_handoff(record)
            raise
        ctx.progress("done", "Hand-over complete", cancellable=False)
        return record
    finally:
        shutil.rmtree(staging_root, ignore_errors=True)


def _import_and_assign(ctx: JobContext, store: Store, bridge: AirchitecBridge, plan: HandoffPlan, record: dict,
                       folder: Path, validated: Any) -> None:
    """The stages after the package is stored: import into the scenario, then assign (both update ``record``)."""
    ctx.progress("importing", f"Importing the workload into scenario {plan.scenario}", cancellable=False)
    try:
        imported = bridge.import_handoff_into_scenario(folder, plan.scenario, plan.replace, validated=validated)
    except BridgeError as err:
        record["airchitec"]["reason"] = str(err)
        raise JobFailed(f"The package was exported but not imported into scenario {plan.scenario}: {err}") from None
    record["airchitec"].update(json_safe(imported))
    record["status"] = "imported"
    store.write_handoff(record)
    if not plan.assign:
        return
    uc = plan.assign["uc"]
    ctx.progress("assigning", f"Assigning the workload to use case {uc}", cancellable=False)
    body = {"uc": uc, "workload": plan.workload_id, "role": plan.assign["role"], "rate": plan.assign.get("rate"),
            "deadline_ms": plan.assign.get("deadline_ms")}
    try:
        bridge.assign(plan.scenario, body)
    except BridgeError as err:
        raise JobFailed(f"The workload was imported into scenario {plan.scenario} but not assigned to use case "
                        f"{uc}: {err}") from None
    record["assignment"] = {"uc": uc, "role": body["role"], "rate": body["rate"], "deadline_ms": body["deadline_ms"]}
    record["status"] = "assigned"
    store.write_handoff(record)
