"""Studies: one model taken from its analysis to an architecture recommendation for one use case.

A study is a VeloArch record (``<data>/studies/<id>.json``) backed 1:1 by an exploration-engine
(AIrchitec) scenario whose name is the study id. Everything done for the study in the engine lives in
that scenario: the model as a workload, its assignment to the use case, edits, explorations. The
engine's base data is never changed, and studies never see each other's changes.

The steps of a study (model, hardware, use case, exploration, results, report) and why a step is
blocked are derived from the record on every read (:func:`present_study`). Attaching the model to
the use case is a job (:func:`run_attach`): export the model package in a worker process, check it
with the engine's reader, import it into the study scenario, assign it to the use case (in "replace"
mode the use case's other AI workloads are unassigned). Before a new attachment, or when the model or
the use case changes, the previous attachment is undone (:func:`undo_attachment`), so the use case is
back to what it was before the study touched it.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import shutil
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

from veloarch.handoff import PRECISIONS, USE_CASE_RE
from veloarch.roofline import PRESETS

from .airchitec_bridge import BridgeError, import_summary
from .jobs import JobCancelled, JobContext, JobFailed
from .routes_velo import ServerContext, model_files
from .store import NotFound, Store, install_dir
from .tasks import handoff_readiness, json_safe, utc_now

log = logging.getLogger("veloarch.server")

STEP_IDS = ("model", "hardware", "usecase", "explore", "results", "report")
MODES = ("replace", "add")
ATTACH_STATES = ("none", "running", "done", "failed")
FINAL_JOB_STATES = ("done", "failed", "cancelled")
HISTORY_KEEP = 10
SCENARIO_NOTES = "VeloArch study: {name}"
DEFAULT_BASIS = "entered in VeloArch study {name}"

NOT_INSTALLED = "Architecture exploration is not installed."
NEED_MODEL = "Choose and analyse a model first."
NEED_ATTACH = "Attach the model to a use case first."
NEED_EXPLORATION = "Run the exploration first."
INTERRUPTED = "The exploration stopped when the server restarted. Run it again."

# units the engine uses for rates and deadlines, converted to 1/s and ms
RATE_UNITS = {"1/s": 1.0, "hz": 1.0, "ops/s": 1.0, "frames/s": 1.0, "1/min": 1 / 60, "1/h": 1 / 3600}
TIME_UNITS_MS = {"ms": 1.0, "s": 1000.0, "us": 1e-3, "µs": 1e-3, "ns": 1e-6}


# ------------------------------------------------------------------------------------ records
def empty_attach() -> dict:
    return {"status": "none", "job_id": None, "error": None, "use_case": None, "workload_id": None,
            "crosscheck": None, "layers": 0, "skipped": {}, "unsupported": {}, "warnings": [], "replaced": [],
            "settings": None, "at": None}


def new_study_record(study_id: str, name: str, model: Optional[dict]) -> dict:
    now = utc_now()
    return {"id": study_id, "name": name, "created_at": now, "updated_at": now,
            "model_id": model["id"] if model else None, "model_name": model["name"] if model else None,
            "architecture_ids": list(PRESETS), "hardware_confirmed": False,
            "use_case": None, "use_case_name": None, "mode": "replace",
            "rate": None, "rate_basis": None, "deadline_ms": None, "deadline_basis": None, "precision": None,
            "attach": empty_attach(), "exploration": None, "exploration_history": [], "restore": None}


def touch(record: dict) -> None:
    record["updated_at"] = utc_now()


def attach_settings(record: dict, precision: Optional[dict]) -> dict:
    """What an attachment depends on besides the model and the use case (to tell when it is outdated)."""
    return {"mode": record.get("mode"), "rate": record.get("rate"), "deadline_ms": record.get("deadline_ms"),
            "precision": (precision or {}).get("value")}


def default_basis(record: dict) -> str:
    return DEFAULT_BASIS.format(name=record.get("name") or record.get("id"))


# ------------------------------------------------------------------------------- unit helpers
def per_second(quantity: Any) -> Optional[float]:
    """A rate {value, unit} of the engine in 1/s (None when absent or in an unknown unit)."""
    if not isinstance(quantity, dict) or not isinstance(quantity.get("value"), (int, float)):
        return None
    factor = RATE_UNITS.get(str(quantity.get("unit") or "1/s").strip().lower())
    return float(quantity["value"]) * factor if factor is not None else None


def milliseconds(quantity: Any) -> Optional[float]:
    """A duration {value, unit} of the engine in ms (None when absent or in an unknown unit)."""
    if not isinstance(quantity, dict) or not isinstance(quantity.get("value"), (int, float)):
        return None
    factor = TIME_UNITS_MS.get(str(quantity.get("unit") or "ms").strip())
    return float(quantity["value"]) * factor if factor is not None else None


def _q(text: str) -> str:
    return quote(str(text), safe="")


def first_line(text: Any) -> Optional[str]:
    lines = [line.strip() for line in str(text or "").splitlines() if line.strip()]
    return lines[0] if lines else None


# ------------------------------------------------------------------------------- the engine
def scenario_of(ctx: ServerContext, record: dict) -> Optional[str]:
    """The study's scenario name when the exploration engine is installed (it is named after the study)."""
    return record["id"] if ctx.bridge.available else None


def ensure_scenario(ctx: ServerContext, record: dict) -> bool:
    """Create the study scenario when it is missing; returns True when it had to be (re)created."""
    bridge = ctx.bridge
    if not bridge.available:
        return False
    name = record["id"]
    if bridge.scenario_exists(name):
        return False
    from airchitec.ui.scenarios import ScenarioError
    with bridge._write_lock:
        if bridge.store.exists(name):
            return False
        try:
            bridge.store.create(name, SCENARIO_NOTES.format(name=record.get("name") or name)[:500])
        except (ScenarioError, OSError) as err:
            if not bridge.store.exists(name):
                raise BridgeError(f"the study data could not be created: {err}", status=500) from None
    return True


def delete_scenario(ctx: ServerContext, name: str) -> None:
    if not ctx.bridge.available or not ctx.bridge.scenario_exists(name):
        return
    try:
        ctx.bridge.request("DELETE", f"/api/scenarios/{_q(name)}?confirm=true")
    except BridgeError as err:
        if err.status != 404:
            raise


def use_case_name(ctx: ServerContext, scenario: Optional[str], uc: Optional[str]) -> Optional[str]:
    if not uc or not scenario or not ctx.bridge.available:
        return None
    try:
        doc = ctx.bridge.store.library(scenario).docs.get("uc_profile", {}).get(uc)
    except Exception:                            # an unreadable scenario: no name, the caller copes
        log.warning("could not read use case %s in %s", uc, scenario, exc_info=True)
        return None
    return getattr(doc, "name", None) if doc is not None else None


def engine_job(ctx: ServerContext, job_id: Optional[str]) -> Any:
    if not job_id or not ctx.bridge.available:
        return None
    return ctx.bridge.app.state.jobs.get(job_id)


def cancel_engine_job(ctx: ServerContext, job_id: Optional[str]) -> None:
    if job_id and ctx.bridge.available:
        ctx.bridge.app.state.jobs.cancel(job_id)


def snapshot_use_case(ctx: ServerContext, scenario: str, uc: str, workload_id: str) -> dict:
    """The use case as it is before the model is attached: what undoing the attachment needs."""
    detail = ctx.bridge.request("GET", f"/api/ucs/{_q(uc)}?scenario={_q(scenario)}")
    rows = [{"ref": r.get("ref"), "role": r.get("role"), "layers": int(r.get("layers") or 0),
             "rate": per_second(r.get("rate")), "rate_from": r.get("rate_from"),
             "deadline_ms": milliseconds(r.get("deadline"))}
            for r in detail.get("workloads") or [] if r.get("ref") != workload_id]
    entries = [e for e in (detail.get("profile") or {}).get("workloads") or [] if e.get("workload_ref") != workload_id]
    return {"uc": uc, "workload_id": workload_id, "origin": detail.get("origin"), "rows": rows, "entries": entries,
            "replaced": []}


def undo_attachment(ctx: ServerContext, scenario: str, restore: Optional[dict]) -> None:
    """Put the use case back as it was before the study attached its model (see the module docstring).

    A use case that was the base data's is reverted to it; one the study data had changed or created gets
    the model unassigned and the workloads it replaced assigned again.
    """
    bridge = ctx.bridge
    if not restore or not bridge.available or not bridge.scenario_exists(scenario):
        return
    uc, workload_id = restore.get("uc"), restore.get("workload_id")
    if not uc or not bridge.has_document(scenario, "uc_profile", uc):
        return
    sc = _q(scenario)
    if restore.get("origin") == "base":
        try:
            bridge.request("POST", f"/api/scenarios/{sc}/revert", {"kind": "uc_profile", "id": uc})
            return
        except BridgeError as err:
            if err.status == 422 and "not changed" in str(err):
                return                           # nothing of the study is left in the use case
            if err.status != 409:                # 409: reverting would break a reference; unassign instead
                raise
    profile = bridge.request("GET", f"/api/ucs/{_q(uc)}?scenario={sc}")
    present = {r.get("ref") for r in profile.get("workloads") or []}
    if workload_id in present:
        bridge.request("POST", f"/api/scenarios/{sc}/unassign", {"uc": uc, "workload": workload_id})
    replaced = set(restore.get("replaced") or [])
    for entry in restore.get("entries") or []:
        ref = entry.get("workload_ref")
        if ref not in replaced or ref in present or not bridge.has_document(scenario, "workload", ref):
            continue
        body = {"uc": uc, "workload": ref, "role": entry.get("role") or "primary",
                "rate": per_second(entry.get("rate")), "deadline_ms": milliseconds(entry.get("deadline"))}
        bridge.assign(scenario, body)


def remove_workload(ctx: ServerContext, scenario: str, workload_id: Optional[str]) -> None:
    """Move a study model's workload to the study data's trash (when the study changes its model)."""
    bridge = ctx.bridge
    if not workload_id or not bridge.available or not bridge.scenario_exists(scenario):
        return
    if bridge.store.origin(scenario, "workload", workload_id) != "user":
        return                                   # only a workload the study made itself
    try:
        bridge.request("DELETE", f"/api/scenarios/{_q(scenario)}/docs/workload/{_q(workload_id)}"
                                 "?confirm=true&cascade=true")
    except BridgeError as err:
        log.info("study workload %s stays in %s: %s", workload_id, scenario, err)


# ------------------------------------------------------------------------------- reset
def reset_attachment(ctx: ServerContext, record: dict, *, drop_workload: bool) -> None:
    """Undo the study's attachment in the engine and forget it and the exploration (model or use case changed)."""
    scenario = scenario_of(ctx, record)
    exploration = record.get("exploration") or {}
    if exploration.get("status") in ("queued", "running"):
        cancel_engine_job(ctx, exploration.get("job_id"))
    if scenario:
        undo_attachment(ctx, scenario, record.get("restore"))
        if drop_workload:
            remove_workload(ctx, scenario, (record.get("attach") or {}).get("workload_id"))
    record["restore"] = None
    record["attach"] = empty_attach()
    archive_exploration(record)


def archive_exploration(record: dict) -> None:
    """Move the current exploration (if any) to the history."""
    exploration = record.get("exploration")
    if exploration:
        history = [exploration, *(record.get("exploration_history") or [])]
        record["exploration_history"] = history[:HISTORY_KEEP]
    record["exploration"] = None


# ------------------------------------------------------------------------------- exploration
def recommended_from_results(ctx: ServerContext, scenario: str, uc: str) -> Optional[dict]:
    """{point_id, name, variant} of the rank-1 design of the study's last stored run (the engine's summary)."""
    summary = ctx.bridge.request("GET", f"/api/results/{_q(uc)}?scenario={_q(scenario)}")
    recommendations = summary.get("recommendations") or []
    if not recommendations:
        return None
    point_id = recommendations[0].get("point_id")
    names = (summary.get("names") or {}).get(point_id) or []
    return {"point_id": point_id, "name": names[0] if names else point_id,
            "variant": names[1] if len(names) > 1 else None}


def recommended_from_job(result: Any, uc: str) -> Optional[dict]:
    """The same from the finished exploration job's own result (used when the stored run cannot be read)."""
    for entry in (result or {}).get("ucs") or [] if isinstance(result, dict) else []:
        if entry.get("uc") == uc and entry.get("recommended"):
            point_id = entry["recommended"]
            names = (entry.get("names") or {}).get(point_id) or []
            return {"point_id": point_id, "name": names[0] if names else point_id,
                    "variant": names[1] if len(names) > 1 else None}
    return None


def stored_run_written(ctx: ServerContext, scenario: str, uc: str) -> Optional[dt.datetime]:
    """When the stored run of ``uc`` in the scenario was written (UTC), or None."""
    try:
        runs = ctx.bridge.request("GET", f"/api/results?scenario={_q(scenario)}")
    except BridgeError:
        return None
    for run in runs or []:
        if run.get("uc") == uc and run.get("written"):
            try:
                return dt.datetime.fromisoformat(run["written"]).astimezone(dt.timezone.utc)
            except ValueError:
                return None
    return None


def _parse_utc(text: Optional[str]) -> Optional[dt.datetime]:
    if not text:
        return None
    try:
        return dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def refresh_exploration(ctx: ServerContext, record: dict) -> bool:
    """Bring ``record["exploration"]`` up to date with the engine's job list; True when it changed."""
    exploration = record.get("exploration")
    if not exploration or not ctx.bridge.available:
        return False
    changed = False
    status = exploration.get("status")
    if status not in FINAL_JOB_STATES:
        job = engine_job(ctx, exploration.get("job_id"))
        if job is None:                          # the server restarted: did the run finish before?
            written = stored_run_written(ctx, record["id"], record.get("use_case") or "")
            started = _parse_utc(exploration.get("started_at"))
            if written is not None and started is not None and written >= started.replace(microsecond=0):
                exploration.update(status="done", finished_at=written.isoformat().replace("+00:00", "Z"))
            else:
                exploration.update(status="failed", error=INTERRUPTED, finished_at=utc_now())
            changed = True
        elif job.status != status:
            exploration["status"] = job.status
            if job.status in FINAL_JOB_STATES:
                exploration["finished_at"] = utc_now()
                if job.status == "failed":
                    exploration["error"] = first_line(job.error) or "The exploration failed."
                elif job.status == "done":
                    exploration["job_recommended"] = recommended_from_job(job.result, record.get("use_case") or "")
            changed = True
    if exploration.get("status") == "done" and "recommended" not in exploration:
        try:
            exploration["recommended"] = recommended_from_results(ctx, record["id"], record.get("use_case") or "")
        except BridgeError as err:
            log.info("study %s: recommendation not readable from the stored run: %s", record["id"], err)
            exploration["recommended"] = exploration.get("job_recommended")
        exploration.pop("job_recommended", None)
        changed = True
    return changed


def live_progress(ctx: ServerContext, record: dict) -> Optional[dict]:
    exploration = record.get("exploration") or {}
    if exploration.get("status") not in ("queued", "running"):
        return None
    job = engine_job(ctx, exploration.get("job_id"))
    return dict(job.progress) if job is not None and isinstance(job.progress, dict) else None


# ------------------------------------------------------------------------------- the API view
def resolve_model(ctx: ServerContext, record: dict) -> Optional[dict]:
    model_id = record.get("model_id")
    if not model_id:
        return None
    try:
        return ctx.store.read_model(model_id)
    except NotFound:
        return None


def resolve_precision(record: dict, model: Optional[dict]) -> Optional[dict]:
    """The deployment precision: the study's own, else the model's detected one."""
    own = record.get("precision")
    if isinstance(own, dict) and own.get("value") in PRECISIONS:
        return {"value": own["value"], "basis": str(own.get("basis") or "").strip() or default_basis(record)}
    detected = (model or {}).get("precision")
    if isinstance(detected, dict) and detected.get("value") in PRECISIONS:
        return {"value": detected["value"], "basis": str(detected.get("basis") or "detected by VeloArch")}
    return None


def known_architectures(ctx: ServerContext) -> set[str]:
    return set(PRESETS) | {str(r.get("id")) for r in ctx.store.read_architectures()}


def latest_done_run(record: dict) -> Optional[dict]:
    """The run whose results the study shows: the current exploration when it finished, else the newest earlier run
    of the same use case that finished after the model was attached (a re-run that is running, was cancelled or
    failed keeps the earlier results; the engine replaces a stored run only when a new one finishes)."""
    exploration = record.get("exploration") or {}
    if exploration.get("status") == "done":
        return exploration
    attach = record.get("attach") or {}
    since = _parse_utc(attach.get("at"))
    if attach.get("status") != "done" or since is None:
        return None
    uc = record.get("use_case")
    for entry in record.get("exploration_history") or []:
        started = _parse_utc(entry.get("started_at"))
        if (entry.get("status") == "done" and started is not None and started >= since
                and (entry.get("use_case") or uc) == uc):
            return entry
    return None


def derive_steps(ctx: ServerContext, record: dict, model: Optional[dict]) -> tuple[dict, dict]:
    """(steps, blocked_reason) of a study: each step "done", "ready" or "blocked" (with a plain reason)."""
    steps: dict[str, str] = {}
    blocked: dict[str, str] = {}
    model_done = model is not None
    steps["model"] = "done" if model_done else "ready"

    if not model_done:
        steps["hardware"], blocked["hardware"] = "blocked", NEED_MODEL
    else:
        steps["hardware"] = "done" if record.get("hardware_confirmed") and record.get("architecture_ids") else "ready"

    attach = record.get("attach") or {}
    if not ctx.bridge.available:
        steps["usecase"], blocked["usecase"] = "blocked", NOT_INSTALLED
    elif not model_done:
        steps["usecase"], blocked["usecase"] = "blocked", NEED_MODEL
    elif attach.get("status") == "done":
        steps["usecase"] = "done"
    else:
        weights, _ = model_files(ctx, model)
        readiness = handoff_readiness(model, files_present=weights is not None)
        if readiness["ready"]:
            steps["usecase"] = "ready"
        else:
            steps["usecase"] = "blocked"
            blocked["usecase"] = " ".join(readiness["blockers"])

    if not ctx.bridge.available:
        steps["explore"], blocked["explore"] = "blocked", NOT_INSTALLED
    elif attach.get("status") != "done":
        steps["explore"], blocked["explore"] = "blocked", NEED_ATTACH
    else:
        steps["explore"] = "done" if latest_done_run(record) else "ready"

    if not ctx.bridge.available:
        steps["results"], blocked["results"] = "blocked", NOT_INSTALLED
    elif steps["explore"] == "done":
        steps["results"] = "ready"
    else:
        steps["results"], blocked["results"] = "blocked", blocked.get("explore") or NEED_EXPLORATION

    if model_done:
        steps["report"] = "ready"
    else:
        steps["report"], blocked["report"] = "blocked", NEED_MODEL
    return steps, blocked


def present_study(ctx: ServerContext, record: dict, *, detail: bool) -> dict:
    """The API view of a study: the stored record plus what is derived from the models and the engine."""
    model = resolve_model(ctx, record)
    steps, blocked = derive_steps(ctx, record, model)
    exploration = record.get("exploration")
    recommended = (latest_done_run(record) or {}).get("recommended")
    summary = {
        "id": record["id"], "name": record.get("name"), "created_at": record.get("created_at"),
        "updated_at": record.get("updated_at"), "model_id": record.get("model_id"),
        "model_name": model["name"] if model else record.get("model_name"),
        "use_case": record.get("use_case"), "use_case_name": record.get("use_case_name"),
        "scenario": scenario_of(ctx, record), "steps": steps, "blocked_reason": blocked,
        "exploration": {"status": exploration.get("status")} if exploration else None,
        "recommended": recommended.get("name") if recommended else None,
    }
    if not detail:
        return summary
    attach = dict(record.get("attach") or empty_attach())
    precision = resolve_precision(record, model)
    settings = attach.pop("settings", None)
    attach["outdated"] = bool(attach.get("status") == "done" and settings is not None
                              and settings != attach_settings(record, precision))
    weights, _ = model_files(ctx, model) if model else (None, None)
    readiness = handoff_readiness(model, files_present=weights is not None) if model else None
    known = known_architectures(ctx)
    full_exploration = None
    if exploration:
        full_exploration = {k: v for k, v in exploration.items() if k != "job_recommended"}
        full_exploration["progress"] = live_progress(ctx, record)
    return {
        **summary,
        "model_missing": bool(record.get("model_id")) and model is None,
        "model_partial": bool(model and model.get("partial_analysis")),
        "model_kind": model.get("kind") if model else None,
        "architecture_ids": [a for a in record.get("architecture_ids") or [] if a in known],
        "hardware_confirmed": bool(record.get("hardware_confirmed")),
        "mode": record.get("mode") or "replace",
        "rate": record.get("rate"), "rate_basis": record.get("rate_basis"),
        "deadline_ms": record.get("deadline_ms"), "deadline_basis": record.get("deadline_basis"),
        "precision": precision,
        "workload_id": attach.get("workload_id") or (readiness or {}).get("default_workload_id"),
        "attach": attach,
        "exploration": full_exploration,
        "exploration_history": list(record.get("exploration_history") or []),
        "recommended_point": recommended,
        "package": {"available": attach.get("status") == "done" and package_dir(ctx.store, record["id"]).is_dir()},
    }


def package_dir(store: Store, study_id: str) -> Path:
    return store.study_dir(study_id) / "package"


# ------------------------------------------------------------------------------- the use-case preview
def usecase_preview(ctx: ServerContext, record: dict, uc: str) -> dict:
    """What a use case assumes before the study's model joins it, and the rate and deadline to suggest."""
    bridge = ctx.bridge
    scenario = record["id"] if bridge.scenario_exists(record["id"]) else "base"
    detail = bridge.request("GET", f"/api/ucs/{_q(uc)}?scenario={_q(scenario)}")
    workloads = {w["id"]: w for w in bridge.request("GET", f"/api/workloads?scenario={_q(scenario)}")}
    attach, restore = record.get("attach") or {}, record.get("restore") or {}
    own_id = attach.get("workload_id")
    if restore.get("uc") == uc and restore.get("rows") is not None:
        rows = restore["rows"]                   # the study changed this use case: show it as it was before
    else:
        rows = [{"ref": r.get("ref"), "role": r.get("role"), "layers": int(r.get("layers") or 0),
                 "rate": per_second(r.get("rate")), "rate_from": r.get("rate_from"),
                 "deadline_ms": milliseconds(r.get("deadline"))}
                for r in detail.get("workloads") or [] if r.get("ref") != own_id]
    assumed = []
    for row in rows:
        info = workloads.get(row["ref"]) or {}
        assumed.append({"id": row["ref"], "name": info.get("name") or row["ref"], "role": row.get("role"),
                        "rate": row.get("rate"), "rate_from": row.get("rate_from"),
                        "deadline_ms": row.get("deadline_ms"), "has_layers": row.get("layers", 0) > 0,
                        "layers": row.get("layers", 0), "macs": info.get("macs")})
    dnn = [w for w in assumed if w["has_layers"]]
    pick = sorted(dnn, key=lambda w: (w["role"] != "primary", -(w["macs"] or 0)))[0] if dnn else None
    if pick is not None:
        basis = f"Taken from {pick['name']}, the AI workload this use case assumes."
        suggested = {"rate": pick["rate"], "deadline_ms": pick["deadline_ms"], "basis": basis,
                     "workload_id": pick["id"]}
    else:
        suggested = {"rate": None, "deadline_ms": None, "basis": None, "workload_id": None}
    profile = detail.get("profile") or {}
    return {"uc": uc, "name": profile.get("name") or uc, "scenario": scenario,
            "assumed_workloads": assumed, "would_replace": [w["id"] for w in dnn],
            "suggested": suggested, "incomplete": list(detail.get("incomplete") or []),
            "attached": attach.get("status") == "done" and attach.get("use_case") == uc}


# ------------------------------------------------------------------------------- the attach job
def commit_study_package(store: Store, study_id: str, staging: Path) -> Path:
    """Move a checked package into studies/<id>/package/, replacing the previous one."""
    return install_dir(staging, package_dir(store, study_id))


def _update_study(ctx: ServerContext, study_id: str, job_id: str, change) -> Optional[dict]:
    """Apply ``change(record)`` when the study still exists and this job is still its attachment."""
    with ctx.store.lock:
        try:
            record = ctx.store.read_study(study_id)
        except NotFound:
            return None
        if (record.get("attach") or {}).get("job_id") != job_id:
            return None
        change(record)
        touch(record)
        ctx.store.write_study(record)
        return record


def run_attach(jc: JobContext, ctx: ServerContext, study_id: str, plan: dict) -> dict:
    """Job: export, check, import and assign the study's model (stages exporting, validating, importing,
    assigning, done). Until the package is stored, cancelling leaves the study as it was."""
    store, bridge = ctx.store, ctx.bridge
    scenario, uc, wid = plan["scenario"], plan["use_case"], plan["workload_id"]
    model = plan["model"]
    staging_root = store.make_tmp_dir("attach-")
    staging = staging_root / "package"
    staging.mkdir()
    committed = False
    try:
        jc.progress("exporting", "Exporting the model to ONNX")
        jc.run_worker({
            "task": "handoff", "weights": str(plan["weights"]), "code": str(plan["code"]) if plan["code"] else None,
            "input_shape": list(model["input_shape"]), "allow_code": plan["allow_code"], "out_dir": str(staging),
            "workload_id": wid, "model_name": model["name"], "task_type": model["task_type"],
            "source_file": {"name": model["source"]["weights"]["name"],
                            "sha256": model["source"]["weights"]["sha256"]},
            "precision": plan["precision"], "rate_per_s": plan["rate_per_s"], "deadline_ms": plan["deadline_ms"],
            "use_case": uc if USE_CASE_RE.fullmatch(uc) else None})
        jc.progress("validating", "Checking the model package")
        try:
            validated = bridge.validate_handoff(staging)
        except BridgeError as err:
            raise JobFailed(str(err)) from None
        jc.check_cancelled()
        with store.lock:                         # a study deleted meanwhile gets no package and no scenario back
            try:
                previous = store.read_study(study_id).get("restore")
            except NotFound:
                raise JobFailed("The study was deleted.") from None
            package = commit_study_package(store, study_id, staging)
            committed = True
        jc.progress("importing", "Adding the model to the study data", cancellable=False)
        try:
            ensure_scenario(ctx, {"id": study_id, "name": plan["study_name"]})
            undo_attachment(ctx, scenario, previous)
        except BridgeError as err:
            raise JobFailed(f"The previous attachment could not be undone: {err}") from None
        _update_study(ctx, study_id, jc.job_id, lambda r: r.update(restore=None))
        try:
            imported = bridge.import_handoff_into_scenario(package, scenario, True, validated=validated)
        except BridgeError as err:
            raise JobFailed(f"The model could not be added to the study data: {err}") from None

        uc_label = plan["use_case_name"] or uc
        jc.progress("assigning", f"Assigning the model to {uc_label}", cancellable=False)
        snapshot = snapshot_use_case(ctx, scenario, uc, wid)
        _update_study(ctx, study_id, jc.job_id, lambda r: r.update(restore=snapshot))
        try:
            bridge.assign(scenario, {"uc": uc, "workload": wid, "role": "primary", "rate": plan["rate"],
                                     "deadline_ms": plan["deadline"]})
        except BridgeError as err:
            raise JobFailed(f"The model was added to the study data but not assigned to {uc_label}: {err}") from None
        replaced: list[str] = []
        if plan["mode"] == "replace":
            for row in snapshot["rows"]:
                if row["layers"] > 0 and row["ref"] != wid:
                    try:
                        bridge.request("POST", f"/api/scenarios/{_q(scenario)}/unassign",
                                       {"uc": uc, "workload": row["ref"]})
                    except BridgeError as err:
                        raise JobFailed(f"The model was assigned to {uc_label}, but {row['ref']} could not be "
                                        f"replaced: {err}") from None
                    replaced.append(row["ref"])
                    snapshot["replaced"] = list(replaced)
                    _update_study(ctx, study_id, jc.job_id, lambda r: r.update(restore=dict(snapshot)))

        summary = json_safe({**import_summary(validated[1]), **imported})
        attach = {"status": "done", "job_id": jc.job_id, "error": None, "use_case": uc, "workload_id": wid,
                  "crosscheck": summary.get("crosscheck"), "layers": summary.get("layers", 0),
                  "skipped": summary.get("skipped") or {}, "unsupported": summary.get("unsupported") or {},
                  "warnings": summary.get("warnings") or [], "replaced": replaced, "settings": plan["settings"],
                  "at": utc_now()}

        def finish(record: dict) -> None:
            record["attach"] = attach
            archive_exploration(record)

        record = _update_study(ctx, study_id, jc.job_id, finish)
        jc.progress("done", f"The model is attached to {uc_label}", cancellable=False)
        return {"study": present_study(ctx, record, detail=True) if record else None}
    except JobCancelled:
        if not committed:
            _update_study(ctx, study_id, jc.job_id, lambda r: r.update(attach=plan["previous_attach"]))
        raise
    except Exception as err:
        message = str(err) if isinstance(err, JobFailed) else \
            "An internal error stopped the attachment: see the server log."
        _update_study(ctx, study_id, jc.job_id,
                      lambda r: r.update(attach={**empty_attach(), "status": "failed", "job_id": jc.job_id,
                                                 "error": message, "use_case": uc, "workload_id": wid,
                                                 "at": utc_now()}))
        raise
    finally:
        shutil.rmtree(staging_root, ignore_errors=True)
