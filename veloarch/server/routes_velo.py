"""VeloArch's HTTP API under /api: status, settings, hardware, models, jobs, roofline evaluation and
hand-overs. Errors are JSON ``{"detail": "<plain message>"}`` (the VeloArch 1.x multipart
``POST /api/evaluate`` keeps its ``{"error": ...}`` shape).

Model code never runs in this process: analyses and exports run in worker processes through the
job manager, and only the pure-Python roofline model is evaluated here.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import threading
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PureWindowsPath
from typing import Annotated, Any, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.background import BackgroundTask
from starlette.datastructures import FormData, UploadFile as StarletteUploadFile

from veloarch.config import Settings
from veloarch.handoff import HANDOFF_NAME, PRECISIONS, USE_CASE_RE, WORKLOAD_ID_MAX, WORKLOAD_ID_RE
from veloarch.roofline import (PRESETS, TASK_TYPES, Architecture, Workload, architecture_from_config, evaluate,
                               legacy_evaluate_response, preset_architectures, presets_by_key)
from veloarch.samples import SAMPLES, find_sample

from .airchitec_bridge import BASE_SCENARIO, MOUNT_PATH, SCENARIO_RE, AirchitecBridge
from .jobs import JobFailed, JobManager
from .security import plain_errors
from .sessions import Access, require_open
from .store import Store
from .tasks import (AnalysisPlan, HandoffPlan, analyse_model, file_entry, hand_over, handoff_readiness, json_safe,
                    manual_model_record)

DSE_PROFILE_ENV = "AIRCHITEC_DSE_PROFILE"
DSE_PROFILES = ("full", "test")
WEIGHTS_SUFFIXES = (".pt", ".pth")
MAX_NAME = 128
MAX_EVALUATE_ITEMS = 50
LEGACY_DEFAULT_SHAPE = [1, 3, 224, 224]

SHAPE_TEXT = re.compile(r"\d+(?:\s*[,x×]\s*\d+|\s+\d+)*")      # 1,3,224,224 or 1x3x224x224 or 1 3 224 224
TaskType = Literal["classification", "segmentation", "object_detection", "other"]


@dataclass
class ServerContext:
    """Everything the routes use, created once by create_app() and kept on ``app.state.veloarch``."""

    settings: Settings
    store: Store
    jobs: JobManager
    bridge: AirchitecBridge
    versions: dict                      # {"version", "commit", "python", "torch"}
    access: Access = field(default_factory=lambda: Access(lock_enabled=False))
    handoff_lock: threading.Lock = field(default_factory=threading.Lock)


OWN_FILES_LOCKED = "Unlock to use your own model files (loading a PyTorch file runs its code). The sample models are open."


def get_context(request: Request) -> ServerContext:
    return request.app.state.veloarch


Ctx = Annotated[ServerContext, Depends(get_context)]
router = APIRouter(prefix="/api")


# ------------------------------------------------------------------------------- request bodies
class Body(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, str_strip_whitespace=True)


class ArchitectureIn(Body):
    name: str = Field(min_length=1, max_length=64)
    parallel_units: float = Field(gt=0, description="multiply-accumulate (MAC) units")
    frequency: float = Field(gt=0, description="clock in Hz")
    memory_bandwidth: float = Field(gt=0, description="bytes per second")
    energy_per_op: float = Field(ge=0, description="joules per FLOP")
    energy_per_byte: float = Field(ge=0, description="joules per byte of DRAM traffic")
    description: str = Field("", max_length=500)


class SampleIn(Body):
    sample_id: str
    name: Optional[str] = Field(None, max_length=MAX_NAME)
    input_shape: Optional[Any] = Field(None, description='"1,3,224,224" or [1, 3, 224, 224]; the sample\'s own '
                                                         'shape when omitted')


class ManualModelIn(Body):
    name: str = Field(min_length=1, max_length=MAX_NAME)
    task_type: TaskType = "other"
    operations: float = Field(ge=0, description="FLOPs (1 MAC = 2 FLOPs)")
    memory_bytes: float = Field(ge=0, description="bytes of memory traffic")


class ModelPatch(Body):
    name: Optional[str] = Field(None, min_length=1, max_length=MAX_NAME)
    task_type: Optional[TaskType] = None


class EvaluateIn(Body):
    model_ids: list[str] = Field(min_length=1, max_length=MAX_EVALUATE_ITEMS)
    architecture_ids: list[str] = Field(min_length=1, max_length=MAX_EVALUATE_ITEMS)


class PrecisionIn(Body):
    value: str
    basis: str = Field(min_length=1, max_length=500)


class StatedValue(Body):
    value: float = Field(gt=0)
    basis: str = Field(min_length=1, max_length=500)


class AssignIn(Body):
    uc: str = Field(min_length=1, max_length=64)
    role: Literal["primary", "optional"] = "primary"
    rate: Optional[float] = Field(None, gt=0, description="executions per second")
    deadline_ms: Optional[float] = Field(None, gt=0)


class HandoffIn(Body):
    model_id: str
    workload_id: Optional[str] = Field(None, max_length=WORKLOAD_ID_MAX)
    precision: Optional[PrecisionIn] = None
    rate_per_s: Optional[StatedValue] = None
    deadline_ms: Optional[StatedValue] = None
    use_case: Optional[str] = None
    scenario: str = "veloarch"
    assign: Optional[AssignIn] = None
    replace: bool = True


class SettingsIn(Body):
    dse_profile: Literal["full", "test"]


# ------------------------------------------------------------------------------------- helpers
def current_profile() -> str:
    return os.environ.get(DSE_PROFILE_ENV) or "full"


def apply_profile(profile: Optional[str]) -> None:
    """Make ``profile`` AIrchitec's exploration profile (AIrchitec reads the variable at each run)."""
    if profile in DSE_PROFILES:
        os.environ[DSE_PROFILE_ENV] = profile


def parse_input_shape(value: Any, max_elements: int) -> list[int]:
    """The input shape from text ("1,3,224,224", "1x3x224x224", "[1, 3, 224, 224]") or a list, checked against
    this server's limits; ValueError with a plain message when it is not usable."""
    example = "such as 1,3,224,224"
    if isinstance(value, str):
        text = value.strip()
        if text.startswith("["):
            try:
                value = json.loads(text)
            except ValueError:
                raise ValueError(f"the input shape must be whole numbers, {example}") from None
        elif SHAPE_TEXT.fullmatch(text):
            value = re.findall(r"\d+", text)
        else:
            raise ValueError(f"the input shape must be whole numbers, {example}")
    if not isinstance(value, (list, tuple)) or not value:
        raise ValueError(f"give the input shape as whole numbers, {example}")
    dims: list[int] = []
    for item in value:
        if isinstance(item, bool):
            dim = None
        elif isinstance(item, int):
            dim = item
        elif isinstance(item, float) and item.is_integer():
            dim = int(item)
        elif isinstance(item, str) and item.strip().isdigit():
            dim = int(item.strip())
        else:
            dim = None
        if dim is None or dim < 1:
            raise ValueError(f"every dimension of the input shape must be a whole number of at least 1 (got {item!r})")
        dims.append(dim)
    if not 2 <= len(dims) <= 5:
        raise ValueError(f"the input shape needs 2 to 5 dimensions, the batch first (got {len(dims)})")
    elements = math.prod(dims)
    if elements > max_elements:
        raise ValueError(f"the input shape has {elements:,} elements; this server accepts at most {max_elements:,}")
    return dims


def client_file_name(filename: Optional[str], default: str) -> str:
    """The file's own name as the client gave it (no folder in either OS's syntax), for display only."""
    name = PureWindowsPath((filename or "").strip()).name
    name = "".join(ch for ch in name if ch.isprintable())[:255]
    return name if name not in ("", ".", "..") else default


def save_upload(upload: StarletteUploadFile, dest: Path, default_name: str) -> dict:
    """Copy an upload to ``dest``; returns {name, sha256, size} (name: the client's file name)."""
    digest, size = hashlib.sha256(), 0
    upload.file.seek(0)
    with dest.open("wb") as out:
        while chunk := upload.file.read(1 << 20):
            digest.update(chunk)
            size += len(chunk)
            out.write(chunk)
    return {"name": client_file_name(upload.filename, default_name), "sha256": digest.hexdigest(), "size": size}


def is_upload(value: Any) -> bool:
    return isinstance(value, StarletteUploadFile) and bool(value.filename)


def suffix_of(upload: StarletteUploadFile) -> str:
    return Path(client_file_name(upload.filename, "")).suffix.lower()


def handoffs_by_model(store: Store) -> dict[str, list[str]]:
    index: dict[str, list[str]] = {}
    for record in store.list_handoffs():
        index.setdefault(record.get("model_id"), []).append(record.get("id"))
    return index


def model_files(ctx: ServerContext, record: dict) -> tuple[Optional[Path], Optional[Path]]:
    """(weights, class file) of a model on this server; (None, None) when they are not available."""
    if record.get("kind") == "file":
        folder = ctx.store.model_dir(record["id"])
        weights = next((p for p in (folder / f"weights{s}" for s in WEIGHTS_SUFFIXES) if p.is_file()), None)
        code = folder / "model_code.py"
        return weights, code if code.is_file() else None
    if record.get("kind") == "sample":
        sample = find_sample((record.get("source") or {}).get("sample_id") or "")
        if sample is not None:
            weights, code = sample.paths(ctx.settings.repo_root)
            if weights.is_file():
                return weights, code
    return None, None


def present_model(ctx: ServerContext, record: dict, index: dict[str, list[str]], *, detail: bool) -> dict:
    """The API view of a model record: the summary leaves the layers out; both add the hand-over state."""
    out = {k: v for k, v in record.items() if detail or k != "layers"}
    weights, _ = model_files(ctx, record)
    out["handoff"] = handoff_readiness(record, files_present=weights is not None)
    out["handoffs"] = index.get(record["id"], [])
    return out


def find_architecture(ctx: ServerContext, arch_id: str) -> Architecture:
    if arch_id in PRESETS:
        return Architecture.from_preset(arch_id)
    for record in ctx.store.read_architectures():
        if record.get("id") == arch_id:
            return Architecture.from_dict(record)
    raise HTTPException(404, f"no architecture {arch_id!r}")


def ensure_unique_name(ctx: ServerContext, name: str, own_id: Optional[str] = None) -> None:
    taken = [a.name for a in preset_architectures()] + \
        [r.get("name", "") for r in ctx.store.read_architectures() if r.get("id") != own_id]
    if name.casefold() in (t.casefold() for t in taken):
        raise HTTPException(409, f"an architecture named {name!r} exists: choose another name")


def new_architecture_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:32].strip("-") or "arch"
    return f"custom-{slug}-{os.urandom(2).hex()}"


def build_architecture(arch_id: str, body: ArchitectureIn) -> Architecture:
    try:
        return Architecture.from_dict({"id": arch_id, "kind": "custom", "source": "user", **body.model_dump()})
    except ValueError as err:
        raise HTTPException(422, str(err)) from None


# --------------------------------------------------------------------------------------- status
@router.get("/health", tags=["status"], summary="Liveness check (no authentication)")
def health(ctx: Ctx) -> dict:
    return {"status": "ok", "version": ctx.versions["version"], "airchitec": {"available": ctx.bridge.available}}


@router.head("/health", include_in_schema=False)
def health_head(ctx: Ctx) -> dict:
    """The liveness check for probes that send HEAD."""
    return health(ctx)


@router.get("/info", tags=["status"], summary="Versions, AIrchitec status, limits and features")
def info(ctx: Ctx) -> dict:
    s, bridge = ctx.settings, ctx.bridge
    return {**ctx.versions,
            "airchitec": {"available": bridge.available, "version": bridge.version,
                          "schema_version": bridge.schema_version, "mount": MOUNT_PATH,
                          "profile": current_profile(), "reason": bridge.reason},
            "limits": {"max_upload_mb": s.max_upload_mb, "analysis_timeout_s": s.analysis_timeout,
                       "max_input_elements": s.max_input_elements, "max_workers": s.max_workers},
            "features": {"code_upload": bool(s.allow_code_upload), "auth": bool(s.auth_enabled),
                         "api_docs": bool(s.api_docs)},
            "data_dir": str(ctx.store.root)}


@router.get("/settings", tags=["settings"])
def get_settings() -> dict:
    return {"dse_profile": current_profile()}


@router.put("/settings", tags=["settings"], summary="Choose AIrchitec's exploration profile (full or test)")
def put_settings(body: SettingsIn, ctx: Ctx) -> dict:
    require_open(ctx.access, "Unlock to change the server settings.")
    with ctx.store.lock:
        saved = ctx.store.read_settings()
        saved["dse_profile"] = body.dse_profile
        ctx.store.write_settings(saved)
    apply_profile(body.dse_profile)
    return {"dse_profile": current_profile()}


# ------------------------------------------------------------------------------------- hardware
@router.get("/presets", tags=["hardware"], summary="Preset architectures by key (VeloArch 1.x shape)")
def presets() -> dict:
    return presets_by_key()


@router.get("/architectures", tags=["hardware"])
def list_architectures(ctx: Ctx) -> dict:
    return {"presets": [a.to_dict() for a in preset_architectures()],
            "custom": [Architecture.from_dict(r).to_dict() for r in ctx.store.read_architectures()]}


@router.post("/architectures", status_code=201, tags=["hardware"])
def create_architecture(body: ArchitectureIn, ctx: Ctx) -> dict:
    with ctx.store.lock:
        ensure_unique_name(ctx, body.name)
        arch = build_architecture(new_architecture_id(body.name), body)
        records = ctx.store.read_architectures()
        records.append(arch.to_dict())
        ctx.store.write_architectures(records)
    return arch.to_dict()


@router.put("/architectures/{arch_id}", tags=["hardware"])
def update_architecture(arch_id: str, body: ArchitectureIn, ctx: Ctx) -> dict:
    if arch_id in PRESETS:
        raise HTTPException(403, "presets are read-only: duplicate it as a custom architecture to change it")
    with ctx.store.lock:
        records = ctx.store.read_architectures()
        position = next((i for i, r in enumerate(records) if r.get("id") == arch_id), None)
        if position is None:
            raise HTTPException(404, f"no architecture {arch_id!r}")
        ensure_unique_name(ctx, body.name, own_id=arch_id)
        arch = build_architecture(arch_id, body)
        records[position] = arch.to_dict()
        ctx.store.write_architectures(records)
    return arch.to_dict()


@router.delete("/architectures/{arch_id}", tags=["hardware"])
def delete_architecture(arch_id: str, ctx: Ctx) -> dict:
    if arch_id in PRESETS:
        raise HTTPException(403, "presets are read-only and cannot be deleted")
    with ctx.store.lock:
        records = ctx.store.read_architectures()
        kept = [r for r in records if r.get("id") != arch_id]
        if len(kept) == len(records):
            raise HTTPException(404, f"no architecture {arch_id!r}")
        ctx.store.write_architectures(kept)
    return {"deleted": arch_id}


# --------------------------------------------------------------------------------------- chunked uploads
# Large files go up in pieces: some hosts (e.g. Google Cloud Run) refuse request bodies over 32 MB. The client
# starts an upload, PUTs the file in chunks of at most UPLOAD_CHUNK_MAX bytes, then names the upload id in the form
# field "<field>_upload" instead of sending the file. Staged files live in the scratch folder and expire after an hour.
UPLOAD_ID_RE = re.compile(r"^u_[0-9a-f]{20}$")
UPLOAD_CHUNK_MAX = 16 * 1024 * 1024


class UploadStartIn(Body):
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(ge=1)


def _staged(ctx: ServerContext, upload_id: str) -> tuple[Path, Path]:
    if not UPLOAD_ID_RE.fullmatch(upload_id or ""):
        raise HTTPException(404, "no such upload")
    folder = ctx.store.uploads_dir
    return folder / f"{upload_id}.part", folder / f"{upload_id}.json"


@router.post("/uploads", status_code=201, tags=["models"], summary="Start a chunked upload of a large file")
def start_upload(body: UploadStartIn, ctx: Ctx) -> dict:
    require_open(ctx.access, OWN_FILES_LOCKED)
    if body.size > ctx.settings.max_upload_bytes:
        raise HTTPException(413, f"the file is larger than {ctx.settings.max_upload_mb} MB")
    upload_id = "u_" + os.urandom(10).hex()
    ctx.store.uploads_dir.mkdir(parents=True, exist_ok=True)
    part, meta = _staged(ctx, upload_id)
    part.touch()
    meta.write_text(json.dumps({"name": client_file_name(body.name, "upload"), "size": body.size}), "utf-8")
    return {"id": upload_id, "chunk_size": UPLOAD_CHUNK_MAX // 2}


@router.put("/uploads/{upload_id}", tags=["models"], summary="Append one chunk to a chunked upload")
async def put_upload_chunk(upload_id: str, request: Request, ctx: Ctx, offset: int = 0) -> dict:
    require_open(ctx.access, OWN_FILES_LOCKED)
    part, meta = _staged(ctx, upload_id)
    if not meta.is_file():
        raise HTTPException(404, "no such upload (it may have expired; start again)")
    data = await request.body()
    if len(data) > UPLOAD_CHUNK_MAX:
        raise HTTPException(413, f"a chunk is limited to {UPLOAD_CHUNK_MAX // (1024 * 1024)} MB")
    expected = json.loads(meta.read_text("utf-8"))["size"]

    def append() -> int:
        current = part.stat().st_size
        if offset != current:
            raise HTTPException(409, f"expected the chunk at offset {current}, got {offset}")
        if current + len(data) > expected:
            raise HTTPException(422, "the chunks are larger than the announced file size")
        with part.open("ab") as out:
            out.write(data)
        return current + len(data)

    return {"received": await run_in_threadpool(append), "size": expected}


def take_staged(ctx: ServerContext, upload_id: str, dest: Path) -> dict:
    """Move a completed chunked upload to ``dest``; returns {name, sha256, size}."""
    part, meta = _staged(ctx, upload_id)
    if not meta.is_file():
        raise HTTPException(422, "the uploaded file has expired or is unknown; upload it again")
    info = json.loads(meta.read_text("utf-8"))
    if part.stat().st_size != info["size"]:
        raise HTTPException(422, "the upload is incomplete; upload the file again")
    digest = hashlib.sha256()
    with part.open("rb") as f:
        while chunk := f.read(1 << 20):
            digest.update(chunk)
    shutil.move(str(part), dest)
    meta.unlink(missing_ok=True)
    return {"name": info["name"], "sha256": digest.hexdigest(), "size": info["size"]}


def staged_name(ctx: ServerContext, upload_id: Optional[str]) -> Optional[str]:
    if not upload_id:
        return None
    _, meta = _staged(ctx, upload_id)
    if not meta.is_file():
        raise HTTPException(422, "the uploaded file has expired or is unknown; upload it again")
    return json.loads(meta.read_text("utf-8"))["name"]


# --------------------------------------------------------------------------------------- models
@router.get("/samples", tags=["models"], summary="The bundled sample models")
def list_samples(ctx: Ctx) -> list[dict]:
    return [sample.to_dict(ctx.settings.repo_root) for sample in SAMPLES]


@router.post("/models", status_code=202, tags=["models"], summary="Upload and analyse a PyTorch model (a job)")
def upload_model(ctx: Ctx, weights: Optional[UploadFile] = File(None, description="weights, .pt or .pth"),
                 code: Optional[UploadFile] = File(None, description="model class script, .py (optional)"),
                 weights_upload: Optional[str] = Form(None, description="id of a chunked upload of the weights"),
                 code_upload: Optional[str] = Form(None, description="id of a chunked upload of the class file"),
                 name: Optional[str] = Form(None), task_type: Optional[str] = Form(None),
                 input_shape: Optional[str] = Form(None, description='"1,3,224,224" or a JSON list')) -> dict:
    require_open(ctx.access, OWN_FILES_LOCKED)
    s = ctx.settings
    weights_name = weights.filename if is_upload(weights) else staged_name(ctx, weights_upload)
    if not weights_name:
        raise HTTPException(422, "choose the model's weights file (.pt or .pth)")
    weights_suffix = Path(client_file_name(weights_name, "")).suffix.lower()
    if weights_suffix not in WEIGHTS_SUFFIXES:
        raise HTTPException(422, "the weights file must be .pt or .pth "
                                 f"(got {client_file_name(weights_name, '?')!r})")
    code_name = code.filename if is_upload(code) else staged_name(ctx, code_upload)
    has_code = bool(code_name)
    if has_code and Path(client_file_name(code_name, "")).suffix.lower() != ".py":
        raise HTTPException(422, "the model class file must be a Python script (.py)")
    if has_code and not s.allow_code_upload:
        raise HTTPException(403, "this server does not accept Python class files (VELOARCH_ALLOW_CODE_UPLOAD=0): "
                                 "upload a full model or a TorchScript file instead")
    task = (task_type or "other").strip()
    if task not in TASK_TYPES:
        raise HTTPException(422, f"task_type must be one of {', '.join(TASK_TYPES)}")
    if not input_shape or not input_shape.strip():
        raise HTTPException(422, "give the input shape, such as 1,3,224,224")
    try:
        shape = parse_input_shape(input_shape, s.max_input_elements)
    except ValueError as err:
        raise HTTPException(422, str(err)) from None
    display_name = (name or "").strip()
    if len(display_name) > MAX_NAME:
        raise HTTPException(422, f"the name is longer than {MAX_NAME} characters")

    model_id = ctx.store.new_model_id()
    folder = ctx.store.model_dir(model_id)
    folder.mkdir(parents=True)
    try:
        weights_path = folder / f"weights{weights_suffix}"
        weights_entry = (save_upload(weights, weights_path, f"model{weights_suffix}") if is_upload(weights)
                         else take_staged(ctx, weights_upload, weights_path))
        if weights_entry["size"] == 0:
            raise HTTPException(422, "the weights file is empty")
        code_path = folder / "model_code.py" if has_code else None
        code_entry = None
        if has_code:
            code_entry = (save_upload(code, code_path, "model.py") if is_upload(code)
                          else take_staged(ctx, code_upload, code_path))
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    plan = AnalysisPlan(model_id=model_id, name=display_name or Path(weights_entry["name"]).stem or "model",
                        task_type=task, kind="file", input_shape=shape, weights=weights_path, code=code_path,
                        allow_code=bool(s.allow_code_upload),
                        source={"weights": weights_entry, "code": code_entry, "sample_id": None}, owns_folder=True)
    return _submit_analysis(ctx, plan)


@router.post("/models/from-sample", status_code=202, tags=["models"], summary="Analyse a bundled sample (a job)")
def model_from_sample(body: SampleIn, ctx: Ctx) -> dict:
    sample = find_sample(body.sample_id)
    if sample is None:
        raise HTTPException(404, f"no sample {body.sample_id!r}")
    available, reason = sample.status(ctx.settings.repo_root)
    if not available:
        raise HTTPException(422, f"the sample {sample.name} is not available: {reason}")
    try:
        shape = parse_input_shape(body.input_shape if body.input_shape is not None else list(sample.input_shape),
                                  ctx.settings.max_input_elements)
    except ValueError as err:
        raise HTTPException(422, str(err)) from None
    weights, code = sample.paths(ctx.settings.repo_root)
    plan = AnalysisPlan(model_id=ctx.store.new_model_id(), name=body.name or sample.name, task_type=sample.task_type,
                        kind="sample", input_shape=shape, weights=weights, code=code, allow_code=True,
                        source={"weights": file_entry(weights), "code": file_entry(code) if code else None,
                                "sample_id": sample.id},
                        owns_folder=False)
    return _submit_analysis(ctx, plan)


def _submit_analysis(ctx: ServerContext, plan: AnalysisPlan) -> dict:
    def job(jc) -> dict:
        record = analyse_model(jc, ctx.store, plan)
        return {"model": present_model(ctx, record, handoffs_by_model(ctx.store), detail=False)}

    return ctx.jobs.submit("analyze", f"Analyse {plan.name}", job).public()


@router.post("/models/manual", status_code=201, tags=["models"], summary="Add a model given by its totals")
def manual_model(body: ManualModelIn, ctx: Ctx) -> dict:
    if body.operations == 0 and body.memory_bytes == 0:
        raise HTTPException(422, "give the model's FLOPs or its memory traffic (both are 0)")
    record = manual_model_record(model_id=ctx.store.new_model_id(), name=body.name, task_type=body.task_type,
                                 operations=body.operations, memory_bytes=body.memory_bytes)
    ctx.store.write_model(record)
    return present_model(ctx, record, {}, detail=True)


@router.get("/models", tags=["models"], summary="Every model (summaries, newest first)")
def list_models(ctx: Ctx) -> list[dict]:
    index = handoffs_by_model(ctx.store)
    return [present_model(ctx, r, index, detail=False) for r in ctx.store.list_models()]


@router.get("/models/{model_id}", tags=["models"], summary="One model with its layers")
def get_model(model_id: str, ctx: Ctx) -> dict:
    return present_model(ctx, ctx.store.read_model(model_id), handoffs_by_model(ctx.store), detail=True)


@router.patch("/models/{model_id}", tags=["models"], summary="Rename a model or change its task type")
def patch_model(model_id: str, body: ModelPatch, ctx: Ctx) -> dict:
    with ctx.store.lock:
        record = ctx.store.read_model(model_id)
        if body.name is not None:
            record["name"] = body.name
        if body.task_type is not None:
            record["task_type"] = body.task_type
        ctx.store.write_model(record)
    return present_model(ctx, record, handoffs_by_model(ctx.store), detail=True)


@router.delete("/models/{model_id}", tags=["models"], summary="Delete a model and its uploaded files")
def delete_model(model_id: str, ctx: Ctx) -> dict:
    ctx.store.delete_model(model_id)
    return {"deleted": model_id}


# ----------------------------------------------------------------------------------------- jobs
@router.get("/jobs", tags=["jobs"], summary="VeloArch's jobs, newest first")
def list_jobs(ctx: Ctx) -> list[dict]:
    return [job.public() for job in ctx.jobs.list()]


@router.get("/jobs/{job_id}", tags=["jobs"])
def get_job(job_id: str, ctx: Ctx) -> dict:
    job = ctx.jobs.get(job_id)
    if job is None:
        raise HTTPException(404, f"no job {job_id!r}")
    return job.public()


@router.post("/jobs/{job_id}/cancel", tags=["jobs"], summary="Cancel a job (its worker process is stopped)")
def cancel_job(job_id: str, ctx: Ctx) -> dict:
    job = ctx.jobs.cancel(job_id)
    if job is None:
        raise HTTPException(404, f"no job {job_id!r}")
    return job.public()


# ------------------------------------------------------------------------------------- roofline
EVALUATE_OPENAPI = {"requestBody": {"required": True, "content": {
    "application/json": {"schema": EvaluateIn.model_json_schema()},
    "multipart/form-data": {"schema": {
        "type": "object", "description": "VeloArch 1.x: `config` (JSON with `workloads` and `architectures`) "
                                         "plus `model_file_<i>` / `code_file_<i>` for each file workload",
        "properties": {"config": {"type": "string"}}, "required": ["config"]}}}}}


@router.post("/evaluate", tags=["roofline"], openapi_extra=EVALUATE_OPENAPI,
             summary="Roofline evaluation of models on architectures")
async def evaluate_route(request: Request, ctx: Ctx) -> Any:
    """JSON ``{"model_ids", "architecture_ids"}`` evaluates stored models (pure maths, synchronous). The
    VeloArch 1.x multipart form is still accepted: its models are analysed in worker processes, and its
    answer and errors keep the 1.x shapes."""
    content_type = request.headers.get("content-type", "").lower()
    if content_type.startswith("multipart/form-data"):
        return await _legacy_evaluate(request, ctx)
    if not content_type.startswith("application/json"):
        raise HTTPException(415, 'send JSON {"model_ids": [...], "architecture_ids": [...]}, or the VeloArch 1.x '
                                 "multipart form")
    try:
        body = EvaluateIn.model_validate(await request.json())
    except ValueError as err:                    # invalid JSON, or a body that does not validate
        message = plain_errors(err.errors()) if isinstance(err, ValidationError) else "the body is not valid JSON"
        raise HTTPException(422, message) from None
    return await run_in_threadpool(_evaluate_models, ctx, body)


def _evaluate_models(ctx: ServerContext, body: EvaluateIn) -> dict:
    models = [ctx.store.read_model(model_id) for model_id in dict.fromkeys(body.model_ids)]
    architectures = [find_architecture(ctx, arch_id) for arch_id in dict.fromkeys(body.architecture_ids)]
    rows = evaluate([Workload.from_model(m) for m in models], architectures)
    index = handoffs_by_model(ctx.store)
    return {"results": rows, "models": [present_model(ctx, m, index, detail=False) for m in models],
            "architectures": [a.to_dict() for a in architectures]}


async def _legacy_evaluate(request: Request, ctx: ServerContext) -> JSONResponse:
    if not ctx.access.open:                      # the 1.x form uploads model files
        return JSONResponse({"error": OWN_FILES_LOCKED}, status_code=403)
    try:
        form = await request.form(max_files=2 * MAX_EVALUATE_ITEMS, max_fields=4 * MAX_EVALUATE_ITEMS)
    except HTTPException as err:                 # the upload limit (413) or a malformed form (400)
        return JSONResponse({"error": str(err.detail)}, status_code=err.status_code)
    try:
        return await run_in_threadpool(_legacy_evaluate_sync, ctx, form)
    finally:
        await form.close()


class LegacyError(Exception):
    """A VeloArch 1.x request error: answered as {"error": message} with ``status``."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def _legacy_evaluate_sync(ctx: ServerContext, form: FormData) -> JSONResponse:
    try:
        config = json.loads(form.get("config") or "{}")
    except (TypeError, ValueError):
        return JSONResponse({"error": "config is not valid JSON"}, status_code=400)
    workload_cfgs = config.get("workloads") if isinstance(config, dict) else None
    arch_cfgs = config.get("architectures") if isinstance(config, dict) else None
    if not isinstance(workload_cfgs, list) or not workload_cfgs:
        return JSONResponse({"error": "No workloads configured."}, status_code=400)
    if not isinstance(arch_cfgs, list) or not arch_cfgs:
        return JSONResponse({"error": "No architectures selected."}, status_code=400)
    if len(workload_cfgs) > MAX_EVALUATE_ITEMS or len(arch_cfgs) > MAX_EVALUATE_ITEMS:
        return JSONResponse({"error": f"at most {MAX_EVALUATE_ITEMS} workloads and {MAX_EVALUATE_ITEMS} "
                                      "architectures per request"}, status_code=400)
    workdir = ctx.store.make_tmp_dir("evaluate-")
    try:
        architectures = []
        for i, entry in enumerate(arch_cfgs):
            try:
                architectures.append(architecture_from_config(entry))
            except ValueError as err:
                raise LegacyError(f"Architecture #{i + 1}: {err}") from None
        workloads = [_legacy_workload(ctx, form, i, entry, workdir) for i, entry in enumerate(workload_cfgs)]
        return JSONResponse(legacy_evaluate_response(workloads, architectures))
    except LegacyError as err:
        return JSONResponse({"error": str(err)}, status_code=err.status)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _legacy_workload(ctx: ServerContext, form: FormData, i: int, entry: Any, workdir: Path) -> Workload:
    """One workload of the 1.x config: given by its totals (``manual``) or a model file analysed in a worker."""
    if not isinstance(entry, dict):
        raise LegacyError(f"Workload #{i + 1}: expected an object")
    label = f"Workload #{i + 1} ({entry.get('name') or 'unnamed'})"
    task = str(entry.get("task_type") or "custom")[:64]
    if entry.get("manual"):
        try:
            return Workload(name=str(entry.get("name") or f"Workload_{i + 1}")[:MAX_NAME],
                            operations=entry["operations"], memory_bytes=entry["memory_bytes"], task_type=task)
        except (KeyError, ValueError):
            raise LegacyError(f"{label}: invalid FLOPs or Memory value.") from None

    weights = form.get(f"model_file_{i}")
    if not is_upload(weights):
        raise LegacyError(f"{label}: no weights file selected.")
    weights_name = client_file_name(weights.filename, "model.pt")
    if suffix_of(weights) not in WEIGHTS_SUFFIXES:
        raise LegacyError(f"{label}: weights file must be .pt or .pth (got '{weights_name}').")
    code = form.get(f"code_file_{i}")
    has_code = is_upload(code)
    if has_code and suffix_of(code) != ".py":
        raise LegacyError(f"{label}: model code file must be a .py script.")
    if has_code and not ctx.settings.allow_code_upload:
        raise LegacyError(f"{label}: this server does not accept Python class files (VELOARCH_ALLOW_CODE_UPLOAD=0).",
                          403)
    try:
        shape = parse_input_shape(entry.get("input_shape", LEGACY_DEFAULT_SHAPE), ctx.settings.max_input_elements)
    except ValueError as err:
        raise LegacyError(f"{label}: {err}.") from None
    weights_path = workdir / f"weights_{i}{suffix_of(weights)}"
    save_upload(weights, weights_path, weights_name)
    code_path = workdir / f"code_{i}.py" if has_code else None
    if code_path is not None:
        save_upload(code, code_path, "model.py")
    try:
        analysis = ctx.jobs.run_worker({"task": "analyze", "weights": str(weights_path),
                                        "code": str(code_path) if code_path else None, "input_shape": shape,
                                        "allow_code": bool(ctx.settings.allow_code_upload)})
    except JobFailed as err:
        raise LegacyError(f"{label}: {err}", 400 if err.kind == "user" else 500) from None
    return Workload.from_model({**json_safe(analysis), "task_type": task},
                               name=str(entry.get("name") or Path(weights_name).stem or "model")[:MAX_NAME])


# ----------------------------------------------------------------------------------- hand-overs
@router.post("/handoffs", status_code=202, tags=["hand-over"],
             summary="Hand a model over to AIrchitec: export, check, import, assign (a job)")
def create_handoff(body: HandoffIn, ctx: Ctx) -> dict:
    store, bridge = ctx.store, ctx.bridge
    model = store.read_model(body.model_id)
    weights, code = model_files(ctx, model)
    readiness = handoff_readiness(model, files_present=weights is not None)
    if not readiness["ready"]:
        raise HTTPException(422, " ".join(readiness["blockers"]))
    workload_id = body.workload_id or readiness["default_workload_id"]
    if not WORKLOAD_ID_RE.fullmatch(workload_id):
        raise HTTPException(422, "the workload id may hold letters, digits, '_', '.' and '-', and starts with a "
                                 "letter or digit")
    precision = body.precision.model_dump() if body.precision else model.get("precision")
    if not isinstance(precision, dict) or precision.get("value") not in PRECISIONS or \
            not str(precision.get("basis") or "").strip():
        raise HTTPException(422, f"give the deployment precision ({', '.join(PRECISIONS)}) and its basis")
    if body.use_case is not None and not USE_CASE_RE.fullmatch(body.use_case):
        raise HTTPException(422, f"use_case must be a use-case id: UC_ followed by letters, digits or '_' "
                                 f"(got {body.use_case!r})")
    if body.scenario == BASE_SCENARIO:
        raise HTTPException(422, "hand-overs go into a named scenario, never into AIrchitec's base data")
    if not SCENARIO_RE.fullmatch(body.scenario):
        raise HTTPException(422, "the scenario name may hold letters, digits, '_' and '-' (64 at most)")
    if body.assign is not None and not bridge.available:
        raise HTTPException(422, f"the workload cannot be assigned to a use case: {bridge.reason}")
    if not body.replace and store.handoff_dir(workload_id).exists():
        raise HTTPException(409, f"a hand-over with workload id {workload_id!r} exists: allow replacing it, or "
                                 "choose another workload id")
    if bridge.available:
        if bridge.has_document(BASE_SCENARIO, "workload", workload_id):
            raise HTTPException(409, f"workload {workload_id!r} is part of AIrchitec's base data: choose another "
                                     "workload id")
        if not body.replace and bridge.has_document(body.scenario, "workload", workload_id):
            raise HTTPException(409, f"workload {workload_id!r} exists in scenario {body.scenario!r}: allow "
                                     "replacing it, or choose another workload id")
        if body.assign is not None and not bridge.has_document(body.scenario, "uc_profile", body.assign.uc):
            raise HTTPException(404, f"no use case {body.assign.uc!r} in scenario {body.scenario!r}")

    plan = HandoffPlan(model=model, weights=weights, code=code,
                       allow_code=model.get("kind") == "sample" or bool(ctx.settings.allow_code_upload),
                       workload_id=workload_id, precision={"value": precision["value"],
                                                           "basis": str(precision["basis"]).strip()},
                       rate_per_s=body.rate_per_s.model_dump() if body.rate_per_s else None,
                       deadline_ms=body.deadline_ms.model_dump() if body.deadline_ms else None,
                       use_case=body.use_case, scenario=body.scenario,
                       assign=body.assign.model_dump() if body.assign else None, replace=body.replace)

    def job(jc) -> dict:
        return {"handoff": hand_over(jc, store, bridge, plan, ctx.handoff_lock)}

    return ctx.jobs.submit("handoff", f"Hand over {model['name']}", job).public()


@router.get("/handoffs", tags=["hand-over"], summary="Every hand-over, newest first")
def list_handoffs(ctx: Ctx) -> list[dict]:
    return ctx.store.list_handoffs()


@router.get("/handoffs/{workload_id}", tags=["hand-over"])
def get_handoff(workload_id: str, ctx: Ctx) -> dict:
    return ctx.store.read_handoff(workload_id)


@router.get("/handoffs/{workload_id}/download", tags=["hand-over"], response_class=FileResponse,
            summary="The package as a zip: <workload id>/model.onnx and <workload id>/handoff.json")
def download_handoff(workload_id: str, ctx: Ctx) -> FileResponse:
    record = ctx.store.read_handoff(workload_id)
    folder = ctx.store.handoff_dir(workload_id)
    onnx_name = ((record.get("files") or {}).get("onnx") or {}).get("name") or "model.onnx"
    members = [(folder / HANDOFF_NAME, zipfile.ZIP_DEFLATED), (folder / Path(onnx_name).name, zipfile.ZIP_STORED)]
    if not all(path.is_file() for path, _ in members):
        raise HTTPException(404, f"the package files of hand-over {workload_id!r} are missing")
    tmp = ctx.store.make_tmp_dir("download-")
    archive = tmp / f"{workload_id}.zip"
    try:
        with zipfile.ZipFile(archive, "w") as zf:
            for path, compression in members:
                zf.write(path, f"{workload_id}/{path.name}", compress_type=compression)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return FileResponse(archive, media_type="application/zip", filename=f"{workload_id}.zip",
                        background=BackgroundTask(shutil.rmtree, tmp, ignore_errors=True))


@router.delete("/handoffs/{workload_id}", tags=["hand-over"],
               summary="Delete a hand-over package (the workload stays in its AIrchitec scenario)")
def delete_handoff(workload_id: str, ctx: Ctx) -> dict:
    ctx.store.delete_handoff(workload_id)
    return {"deleted": workload_id}
