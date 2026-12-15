"""VeloArch's Studies API under /api/studies: a study takes one model from its analysis to an architecture
recommendation for one use case (see :mod:`veloarch.server.studies`).

* GET /api/studies, POST /api/studies, GET/PATCH/DELETE /api/studies/{id}
* POST /api/studies/{id}/attach (a job), POST /api/studies/{id}/explore (an exploration-engine job)
* GET /api/studies/{id}/package (the model package as a zip), GET /api/studies/{id}/usecase-preview?uc=
"""
from __future__ import annotations

import logging
import shutil
import time
import zipfile
from typing import Any, Literal, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import Field
from starlette.background import BackgroundTask

from veloarch.handoff import HANDOFF_NAME, PRECISIONS, WORKLOAD_ID_RE

from . import studies as st
from .airchitec_bridge import BridgeError
from .routes_velo import Body, Ctx, ServerContext, model_files
from .store import NotFound
from .tasks import handoff_readiness, utc_now

log = logging.getLogger("veloarch.server")

router = APIRouter(prefix="/api/studies", tags=["studies"])

MAX_SAMPLES = 10_000
MAX_SEED = 2 ** 32 - 1
MAX_STUDY_NAME = 80


# ------------------------------------------------------------------------------- request bodies
class StudyIn(Body):
    name: str = Field(min_length=1, max_length=MAX_STUDY_NAME)
    model_id: Optional[str] = None


class PrecisionPatch(Body):
    value: str
    basis: Optional[str] = Field(None, max_length=500)


class StudyPatch(Body):
    name: Optional[str] = Field(None, min_length=1, max_length=MAX_STUDY_NAME)
    model_id: Optional[str] = None
    architecture_ids: Optional[list[str]] = Field(None, min_length=1, max_length=50)
    use_case: Optional[str] = Field(None, min_length=1, max_length=64)
    mode: Optional[Literal["replace", "add"]] = None
    rate: Optional[float] = Field(None, gt=0, description="inferences per second")
    rate_basis: Optional[str] = Field(None, max_length=500)
    deadline_ms: Optional[float] = Field(None, gt=0)
    deadline_basis: Optional[str] = Field(None, max_length=500)
    precision: Optional[PrecisionPatch] = None


class ExploreIn(Body):
    samples: Optional[int] = Field(None, ge=0, le=MAX_SAMPLES,
                                   description="Monte Carlo samples; 0 = no sensitivity analysis (quick)")
    seed: Optional[int] = Field(None, ge=0, le=MAX_SEED)


# ------------------------------------------------------------------------------------- helpers
def _bridge_error(err: BridgeError) -> HTTPException:
    status = err.status if 400 <= err.status < 500 else 502
    return HTTPException(status, str(err))


def _read(ctx: ServerContext, study_id: str) -> dict:
    """The study, its exploration refreshed from the engine (and saved when it changed)."""
    with ctx.store.lock:
        record = ctx.store.read_study(study_id)
        if ctx.bridge.available:
            changed = False
            try:
                if st.ensure_scenario(ctx, record) and (record.get("attach") or {}).get("status") == "done":
                    record["attach"], record["restore"] = st.empty_attach(), None
                    st.archive_exploration(record)
                    changed = True
                changed = st.refresh_exploration(ctx, record) or changed
            except BridgeError as err:
                log.warning("study %s: the exploration engine could not be read: %s", study_id, err)
            if changed:
                ctx.store.write_study(record)
        return record


def _model_or_422(ctx: ServerContext, model_id: str) -> dict:
    try:
        return ctx.store.read_model(model_id)
    except NotFound:
        raise HTTPException(422, f"there is no model {model_id!r}: analyse a model first") from None


def _need_engine(ctx: ServerContext) -> None:
    if not ctx.bridge.available:
        raise HTTPException(422, f"{st.NOT_INSTALLED} {ctx.bridge.reason or ''}".strip())


def _busy(record: dict) -> Optional[str]:
    if (record.get("attach") or {}).get("status") == "running":
        return "The model is being attached: wait until it finishes or cancel it."
    return None


# --------------------------------------------------------------------------------------- routes
@router.get("", summary="Every study (summaries, most recently updated first)")
def list_studies(ctx: Ctx) -> list[dict]:
    out = []
    for record in ctx.store.list_studies():
        try:
            record = _read(ctx, record["id"])
        except NotFound:                         # deleted meanwhile
            continue
        out.append(st.present_study(ctx, record, detail=False))
    out.sort(key=lambda s: str(s.get("updated_at") or ""), reverse=True)
    return out


@router.post("", status_code=201, summary="Start a study (with a model, or choose it later)")
def create_study(body: StudyIn, ctx: Ctx) -> dict:
    model = _model_or_422(ctx, body.model_id) if body.model_id else None
    with ctx.store.lock:
        study_id = ctx.store.new_study_id(body.name)
        while ctx.store.study_path(study_id).exists() or \
                (ctx.bridge.available and ctx.bridge.scenario_exists(study_id)):
            study_id = ctx.store.new_study_id(body.name)
        record = st.new_study_record(study_id, body.name, model)
        try:
            st.ensure_scenario(ctx, record)
        except BridgeError as err:
            raise _bridge_error(err) from None
        ctx.store.write_study(record)
    return st.present_study(ctx, record, detail=True)


@router.get("/{study_id}", summary="One study with its steps, attachment and exploration")
def get_study(study_id: str, ctx: Ctx) -> dict:
    return st.present_study(ctx, _read(ctx, study_id), detail=True)


@router.patch("/{study_id}", summary="Change a study; a new model or use case undoes the attachment")
def patch_study(study_id: str, body: StudyPatch, ctx: Ctx) -> dict:
    given = body.model_fields_set
    with ctx.store.lock:
        record = _read(ctx, study_id)
        model_changes = "model_id" in given and body.model_id != record.get("model_id")
        uc_changes = "use_case" in given and body.use_case != record.get("use_case")
        if (model_changes or uc_changes) and _busy(record):
            raise HTTPException(409, _busy(record))
        if model_changes and body.model_id is not None:
            new_model = _model_or_422(ctx, body.model_id)
        if "architecture_ids" in given:
            if body.architecture_ids is None:
                raise HTTPException(422, "choose at least one hardware target")
            known = st.known_architectures(ctx)
            unknown = [a for a in body.architecture_ids if a not in known]
            if unknown:
                raise HTTPException(422, f"unknown hardware: {', '.join(unknown)}")
        if uc_changes and body.use_case is not None:
            _need_engine(ctx)
            st.ensure_scenario(ctx, record)
            if not ctx.bridge.has_document(record["id"], "uc_profile", body.use_case):
                raise HTTPException(422, f"there is no use case {body.use_case!r} in the study data")
        if body.precision is not None and body.precision.value not in PRECISIONS:
            raise HTTPException(422, f"the precision must be one of {', '.join(PRECISIONS)}")

        if model_changes or uc_changes:
            try:
                st.reset_attachment(ctx, record, drop_workload=model_changes)
            except BridgeError as err:
                raise _bridge_error(err) from None
        if "name" in given and body.name is not None:
            record["name"] = body.name
        if model_changes:
            record["model_id"] = body.model_id
            record["model_name"] = new_model["name"] if body.model_id is not None else None
            record["precision"] = None           # the new model's detected precision applies
        if "architecture_ids" in given:
            record["architecture_ids"] = list(dict.fromkeys(body.architecture_ids))
            record["hardware_confirmed"] = True
        if uc_changes:
            record["use_case"] = body.use_case
            record["use_case_name"] = st.use_case_name(ctx, record["id"], body.use_case)
            if "rate" not in given:              # the previous use case's values do not carry over
                record["rate"], record["rate_basis"] = None, None
            if "deadline_ms" not in given:
                record["deadline_ms"], record["deadline_basis"] = None, None
        if "mode" in given and body.mode is not None:
            record["mode"] = body.mode
        if "rate" in given:
            record["rate"] = body.rate
            record["rate_basis"] = body.rate_basis if body.rate is not None else None
        elif "rate_basis" in given and record.get("rate") is not None:
            record["rate_basis"] = body.rate_basis
        if "deadline_ms" in given:
            record["deadline_ms"] = body.deadline_ms
            record["deadline_basis"] = body.deadline_basis if body.deadline_ms is not None else None
        elif "deadline_basis" in given and record.get("deadline_ms") is not None:
            record["deadline_basis"] = body.deadline_basis
        if "precision" in given:
            record["precision"] = body.precision.model_dump() if body.precision is not None else None
        st.touch(record)
        ctx.store.write_study(record)
    return st.present_study(ctx, record, detail=True)


@router.delete("/{study_id}", summary="Delete a study, its study data and its model package")
def delete_study(study_id: str, ctx: Ctx, confirm: bool = False) -> dict:
    if not confirm:
        raise HTTPException(422, "deleting a study needs confirm=true")
    record = ctx.store.read_study(study_id)
    # stop the study's jobs first, outside the lock (their last writes need it): an attachment stops before its
    # package is stored or completes its engine changes; an exploration stops at its next progress report
    attach_job = ctx.jobs.get((record.get("attach") or {}).get("job_id") or "")
    if attach_job is not None and not attach_job.final:
        ctx.jobs.cancel(attach_job.id)
        _wait(lambda: attach_job.final, 60)
    engine_job = st.engine_job(ctx, (record.get("exploration") or {}).get("job_id"))
    if engine_job is not None and engine_job.status in ("queued", "running"):
        st.cancel_engine_job(ctx, engine_job.id)
        _wait(lambda: engine_job.status not in ("queued", "running"), 30)
    with ctx.store.lock:
        ctx.store.read_study(study_id)           # 404 when deleted meanwhile
        try:
            st.delete_scenario(ctx, study_id)
        except BridgeError as err:
            raise _bridge_error(err) from None
        ctx.store.delete_study(study_id)
    return {"deleted": study_id}


def _wait(done, timeout_s: float) -> None:
    deadline = time.time() + timeout_s
    while not done() and time.time() < deadline:
        time.sleep(0.05)


@router.post("/{study_id}/attach", status_code=202,
             summary="Attach the study's model to its use case: export, check, import, assign (a job)")
def attach_model(study_id: str, ctx: Ctx) -> dict:
    _need_engine(ctx)
    with ctx.store.lock:
        record = _read(ctx, study_id)
        if _busy(record):
            raise HTTPException(409, _busy(record))
        if ((record.get("exploration") or {}).get("status")) in ("queued", "running"):
            raise HTTPException(409, "An exploration of this study is running: wait until it finishes or cancel it.")
        if not record.get("model_id"):
            raise HTTPException(422, "Choose a model for this study first.")
        model = st.resolve_model(ctx, record)
        if model is None:
            raise HTTPException(422, "The study's model no longer exists: choose another model.")
        weights, code = model_files(ctx, model)
        readiness = handoff_readiness(model, files_present=weights is not None)
        if not readiness["ready"]:
            raise HTTPException(422, " ".join(readiness["blockers"]))
        uc = record.get("use_case")
        if not uc:
            raise HTTPException(422, "Choose a use case first.")
        try:
            st.ensure_scenario(ctx, record)
        except BridgeError as err:
            raise _bridge_error(err) from None
        scenario = record["id"]
        if not ctx.bridge.has_document(scenario, "uc_profile", uc):
            raise HTTPException(422, f"there is no use case {uc!r} in the study data: choose another use case")
        if record.get("rate") is None:
            raise HTTPException(422, "Give the rate (inferences per second) first.")
        precision = st.resolve_precision(record, model)
        if precision is None:
            raise HTTPException(422, f"Choose the deployment precision ({', '.join(PRECISIONS)}).")
        workload_id = readiness["default_workload_id"]
        if not workload_id or not WORKLOAD_ID_RE.fullmatch(workload_id):
            raise HTTPException(422, "the model's name gives no usable workload id: rename the model")
        if ctx.bridge.has_document("base", "workload", workload_id):
            raise HTTPException(409, f"the engine's base data has a workload {workload_id!r}: rename the model")

        basis = st.default_basis(record)
        plan = {
            "model": model, "weights": weights, "code": code,
            "allow_code": model.get("kind") == "sample" or bool(ctx.settings.allow_code_upload),
            "workload_id": workload_id, "precision": precision, "scenario": scenario, "use_case": uc,
            "use_case_name": record.get("use_case_name") or st.use_case_name(ctx, scenario, uc),
            "study_name": record.get("name"), "mode": record.get("mode") or "replace",
            "rate": record["rate"], "deadline": record.get("deadline_ms"),
            "rate_per_s": {"value": record["rate"], "basis": record.get("rate_basis") or basis},
            "deadline_ms": ({"value": record["deadline_ms"], "basis": record.get("deadline_basis") or basis}
                            if record.get("deadline_ms") is not None else None),
            "restore": record.get("restore"), "previous_attach": dict(record.get("attach") or st.empty_attach()),
            "settings": st.attach_settings(record, precision),
        }

        def job(jc) -> dict:
            return st.run_attach(jc, ctx, study_id, plan)

        submitted = ctx.jobs.submit("attach", f"Attach {model['name']} to {plan['use_case_name'] or uc}", job,
                                     params={"study_id": record["id"], "use_case": uc})
        record["attach"] = {**st.empty_attach(), "status": "running", "job_id": submitted.id, "use_case": uc,
                            "workload_id": workload_id, "at": utc_now()}
        st.touch(record)
        ctx.store.write_study(record)
    return submitted.public()


@router.post("/{study_id}/explore", status_code=202,
             summary="Explore architectures for the study's use case (an exploration-engine job)")
def explore(study_id: str, ctx: Ctx, body: Optional[ExploreIn] = None) -> dict:
    _need_engine(ctx)
    body = body or ExploreIn()
    with ctx.store.lock:
        record = _read(ctx, study_id)
        if (record.get("attach") or {}).get("status") != "done":
            raise HTTPException(422, st.NEED_ATTACH)
        if ((record.get("exploration") or {}).get("status")) in ("queued", "running"):
            raise HTTPException(409, "An exploration of this study is running already.")
        try:
            job = ctx.bridge.request("POST", "/api/jobs/explore", {
                "scenario": record["id"], "ucs": [record["use_case"]], "samples": body.samples, "seed": body.seed})
        except BridgeError as err:
            raise _bridge_error(err) from None
        st.archive_exploration(record)
        record["exploration"] = {"job_id": job["id"], "status": job.get("status") or "queued",
                                 "started_at": utc_now(), "finished_at": None, "error": None,
                                 "use_case": record["use_case"], "samples": body.samples, "seed": body.seed}
        st.touch(record)
        ctx.store.write_study(record)
    return {"job_id": job["id"]}


@router.get("/{study_id}/package", response_class=FileResponse,
            summary="The study model's package as a zip: <workload id>/model.onnx and handoff.json")
def download_package(study_id: str, ctx: Ctx) -> FileResponse:
    record = ctx.store.read_study(study_id)
    folder = st.package_dir(ctx.store, study_id)
    if (record.get("attach") or {}).get("status") != "done" or not folder.is_dir():
        raise HTTPException(404, "the study has no model package yet: attach the model to a use case first")
    members = [(folder / HANDOFF_NAME, zipfile.ZIP_DEFLATED), (folder / "model.onnx", zipfile.ZIP_STORED)]
    if not all(path.is_file() for path, _ in members):
        raise HTTPException(404, "the package files of this study are missing: attach the model again")
    inner = record["attach"].get("workload_id") or "package"
    tmp = ctx.store.make_tmp_dir("download-")
    archive = tmp / f"{study_id}-package.zip"
    try:
        with zipfile.ZipFile(archive, "w") as zf:
            for path, compression in members:
                zf.write(path, f"{inner}/{path.name}", compress_type=compression)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return FileResponse(archive, media_type="application/zip", filename=archive.name,
                        background=BackgroundTask(shutil.rmtree, tmp, ignore_errors=True))


@router.get("/{study_id}/usecase-preview",
            summary="What a use case assumes now, and the rate and deadline suggested for the study's model")
def usecase_preview(study_id: str, ctx: Ctx, uc: str = Query(..., min_length=1, max_length=64)) -> dict[str, Any]:
    _need_engine(ctx)
    record = _read(ctx, study_id)
    try:
        return st.usecase_preview(ctx, record, uc)
    except BridgeError as err:
        raise _bridge_error(err) from None
