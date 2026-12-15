"""AIrchitec inside VeloArch: detection, the mounted API, its guards and the in-process hand-over import.

AIrchitec (external/airchitec, a private git submodule) is optional: without it VeloArch works fully
and reports the exploration features as "not installed". When it is installed, its FastAPI app is
created with its writable folders inside VeloArch's data folder, stripped of its own front-end (the
"/" page and "/static"), and mounted at /airchitec, so its API answers at /airchitec/api/... behind
VeloArch's security middlewares. The submodule fixes the problems below at the source too (its CHANGELOG,
"Unreleased — VeloArch integration"); these three layers stay as defence in depth, so that an AIrchitec
checkout without those fixes is safe as well:

* ``POST /airchitec/api/workloads/import`` is answered by VeloArch's own route with AIrchitec's
  contract: the upload is stored under a generated name (AIrchitec writes it under the client's file
  name), the scenario and the workload id are checked first, and the import runs in a worker thread.
* ``POST /airchitec/api/scenarios/{name}/revert`` and ``/restore`` pass only when the body's ``kind``
  is an AIrchitec document kind and its ``id`` a document id (AIrchitec joins both into file paths).
* A failed AIrchitec job carries a Python traceback: its job answers show the first line and an error
  id instead, and the traceback goes to the server log.

Partner IPs: unless VELOARCH_PARTNER_IPS=1, AIrchitec runs on a public copy of its data (``public_data``):
without the project partners' IP cards, the I3 IP inventory and its source extracts, the NPU templates built on
partner IPs and the IP-level requirements (``partner_documents``), and with every sentence of the remaining
cards, platforms and templates that names an I3 IP, a partner IP or its partner removed. Explorations,
results, reports and the card library use the generic cards and the visitor's own cards only. The example
architectures and the calibration example that use partner IPs are left out, the assumptions register keeps
only the entries that name none, and AIrchitec's own CLI results (``external/airchitec/results``) are never
shown. A required system function that no card of the public data offers (only the host core in software,
not feasibly) is listed as a need for an IP (``needs an IP: ...`` in the design's notes) instead of making every
design infeasible; a visitor's card that offers it makes it an ordinary demand again.
"""
from __future__ import annotations

import asyncio
import functools
import hashlib
import importlib.util
import inspect
import json
import logging
import os
import re
import shutil
import tempfile
import threading
from pathlib import Path, PureWindowsPath
from typing import Any, Callable, Optional
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .security import error_response, internal_error_handler, new_error_id, plain_errors, route_path

log = logging.getLogger("veloarch.server")

MOUNT_PATH = "/airchitec"
BASE_SCENARIO = "base"
SCENARIO_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_\-]{0,63}")    # AIrchitec's scenario name rule
DOC_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.\-]*")          # AIrchitec's document id rule
UPLOAD_SUFFIXES = (".onnx", ".json")
GUARDED_POST = re.compile(r"/api/scenarios/[^/]+/(?:revert|restore)")
JOB_PATH = re.compile(r"/api/jobs(?:/[^/]+)?")
JOB_EVENTS_PATH = re.compile(r"/api/jobs/([^/]+)/events")
GUARD_BODY_LIMIT = 64 * 1024
OPEN_NEEDS_ENV = "AIRCHITEC_OPEN_NEEDS"
DOCS_ROUTES = frozenset({"/docs", "/docs/oauth2-redirect", "/openapi.json"})
HANDOFF_SCENARIO_NOTES = "Models handed over by VeloArch"
NOT_INSTALLED = ("AIrchitec is not installed: run `git submodule update --init` and "
                 "`pip install -e external/airchitec`")
NOT_IN_ENVIRONMENT = ("AIrchitec is not installed in this Python environment: run "
                      "`pip install -e external/airchitec`")


class BridgeError(Exception):
    """AIrchitec refused an operation. The message is plain; ``status`` is the HTTP status that fits."""

    def __init__(self, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.status = status


def import_summary(report: Any) -> dict:
    """The parts of AIrchitec's HandoffReport a hand-over record keeps."""
    check = report.check
    return {"layers": report.onnx.layers, "skipped": dict(report.onnx.skipped),
            "unsupported": dict(report.onnx.unsupported), "warnings": [*report.onnx.warnings, *report.warnings],
            "crosscheck": {"veloarch_ops": check.veloarch_ops, "airchitec_ops": check.airchitec_ops,
                           "ratio": check.ratio, "text": check.text()}}


def parse_dims(dims: Optional[str]) -> Optional[dict[str, int]]:
    """The ``dims`` form field: a JSON object binding symbolic input dimensions, e.g. {"seq": 128}."""
    if not dims:
        return None
    problem = 'dims must be a JSON object of positive whole numbers, such as {"seq": 128}'
    try:
        bound = json.loads(dims)
    except ValueError:
        raise HTTPException(422, problem) from None
    if not isinstance(bound, dict) or not all(
            isinstance(v, int) and not isinstance(v, bool) and v > 0 for v in bound.values()):
        raise HTTPException(422, problem)
    return bound


class RevertRestoreGuard:
    """ASGI wrapper of the AIrchitec app: checks the body of POST .../revert and .../restore.

    The body is read (at most 64 KB), checked, and replayed unchanged to AIrchitec.
    """

    def __init__(self, app: ASGIApp, kinds: frozenset[str]) -> None:
        self.app = app
        self.kinds = kinds

    def problem(self, body: bytes) -> Optional[str]:
        """Why the body cannot be passed on, or None when it can."""
        try:
            data = json.loads(body or b"null")
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return "the request body must be a JSON object with 'kind' and 'id'"
        kind, doc_id = data.get("kind"), data.get("id")
        if not isinstance(kind, str) or kind not in self.kinds:
            return f"'kind' must be one of AIrchitec's document kinds: {', '.join(sorted(self.kinds))}"
        if not isinstance(doc_id, str) or not DOC_ID_RE.fullmatch(doc_id):
            return "'id' must be a document id: letters, digits, '_', '.' and '-', starting with a letter or digit"
        return None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") != "POST" or \
                not GUARDED_POST.fullmatch(route_path(scope)):
            await self.app(scope, receive, send)
            return
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body += message.get("body", b"")
            if len(body) > GUARD_BODY_LIMIT:
                await error_response(scope, 413, "the request body is too large")(scope, receive, send)
                return
            if not message.get("more_body", False):
                break
        problem = self.problem(bytes(body))
        if problem:
            await error_response(scope, 400, problem)(scope, receive, send)
            return
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            return await receive()

        await self.app(scope, replay, send)


class JobErrorFilter:
    """ASGI wrapper of the AIrchitec app: a failed AIrchitec job carries a Python traceback in its ``error``.
    The job answers (GET /api/jobs, /api/jobs/{id} and the /api/jobs/{id}/events stream) keep the error's first
    line and name an error id instead; the traceback goes to the server log, once per job and error."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self._logged: set[str] = set()
        self._lock = threading.Lock()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = route_path(scope) if scope["type"] == "http" and scope.get("method") == "GET" else ""
        events = JOB_EVENTS_PATH.fullmatch(path)
        if events:
            await self.app(scope, receive, self._filtered_stream(send, events.group(1)))
        elif JOB_PATH.fullmatch(path):
            await self._filtered_json(scope, receive, send)
        else:
            await self.app(scope, receive, send)

    def plain(self, error: str, job_id: Optional[str]) -> str:
        """The first line of ``error`` and an error id when it holds a traceback; the traceback is logged."""
        if "\n" not in error:
            return error
        error_id = hashlib.sha256(f"{job_id}\n{error}".encode()).hexdigest()[:6].upper()
        with self._lock:
            first_time = error_id not in self._logged
            self._logged.add(error_id)
        if first_time:
            log.error("AIrchitec job %s failed (error id %s):\n%s", job_id, error_id, error)
        return f"{error.splitlines()[0].strip()} (error id {error_id}; details in the server log)"

    def clean(self, data: Any, job_id: Optional[str] = None) -> Any:
        if isinstance(data, list):
            return [self.clean(item) for item in data]
        if isinstance(data, dict) and isinstance(data.get("error"), str):
            return {**data, "error": self.plain(data["error"], data.get("id") or job_id)}
        return data

    def _filtered_stream(self, send: Send, job_id: str) -> Send:
        async def filtered(message: Message) -> None:
            body = message.get("body", b"")
            if message["type"] == "http.response.body" and b"\\n" in body:
                lines = body.decode("utf-8", errors="surrogateescape").split("\n")
                for i, line in enumerate(lines):
                    if line.startswith("data: "):
                        try:
                            data = json.loads(line[len("data: "):])
                        except ValueError:          # not a whole event: pass it on unchanged
                            continue
                        lines[i] = "data: " + json.dumps(self.clean(data, job_id), ensure_ascii=False)
                message = {**message, "body": "\n".join(lines).encode("utf-8", errors="surrogateescape")}
            await send(message)
        return filtered

    async def _filtered_json(self, scope: Scope, receive: Receive, send: Send) -> None:
        start: Optional[Message] = None
        body = bytearray()

        async def capture(message: Message) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                start = message
            elif message["type"] == "http.response.body":
                body.extend(message.get("body", b""))
                if not message.get("more_body", False):
                    await self._send_cleaned(start, bytes(body), send)
            else:
                await send(message)

        await self.app(scope, receive, capture)

    async def _send_cleaned(self, start: Optional[Message], body: bytes, send: Send) -> None:
        if start is not None and start["status"] == 200 and b"\\n" in body:
            try:
                body = json.dumps(self.clean(json.loads(body)), ensure_ascii=False, allow_nan=False,
                                  separators=(",", ":")).encode("utf-8")
            except ValueError:
                pass
            else:
                MutableHeaders(scope=start)["content-length"] = str(len(body))
        if start is not None:
            await send(start)
        await send({"type": "http.response.body", "body": body, "more_body": False})


# ------------------------------------------------------------------------------------- partner IPs
@functools.lru_cache(maxsize=1)
def full_library() -> Any:
    """AIrchitec's base data with every document, partner IPs included (read only; loaded once)."""
    from airchitec.documents import ROOT, Library
    return Library.load(Path(ROOT) / "data")


def _mentions(doc: Any, ids: set[str]) -> bool:
    text = doc.model_dump_json() if hasattr(doc, "model_dump_json") else json.dumps(doc)
    return any(f'"{i}"' in text for i in ids)


@functools.lru_cache(maxsize=1)
def partner_documents() -> tuple[tuple[str, str], ...]:
    """The (kind, id) pairs of AIrchitec's base data that are the project partners' IPs or are built on them:
    partner PE cards, the I3 IP inventory and its source extracts, and NPU templates that use a partner card."""
    lib = full_library()
    cards = {c.id for c in lib.all("pe_card") if c.card_type == "partner"}
    hidden = {("pe_card", i) for i in cards}
    hidden |= {("ip_inventory", d.id) for d in lib.all("ip_inventory")}
    hidden |= {("source_extract", d.id) for d in lib.all("source_extract") if d.id.upper().startswith("I3")}
    hidden |= {("npu_template", t.id) for t in lib.all("npu_template") if _mentions(t, cards)}
    return tuple(sorted(hidden))


SCRUBBED_KINDS = frozenset({"pe_card", "platform", "npu_template"})
_SENTENCE = re.compile(r"(?<=[.;])\s+")
WITHHELD = "Withheld."


@functools.lru_cache(maxsize=1)
def partner_words() -> re.Pattern:
    """Words that name an I3 IP, a partner IP or a partner (from the I3 inventory and the partner cards)."""
    lib = full_library()
    cards = [c for c in lib.all("pe_card") if c.card_type == "partner"]
    words = {c.id for c in cards} | {c.name for c in cards}
    partners = {c.partner.value for c in cards if c.partner}
    for inv in lib.all("ip_inventory"):
        for label, entry in inv.entries.items():
            if len(label) >= 4 and label != "AIrchitec":
                words.add(label)
            for f in (entry.partner, entry.collaborating_partners):
                value = getattr(f, "value", None)
                for name in ([value] if isinstance(value, str) else value or []):
                    partners.update(p.strip() for p in str(name).split(",") if p.strip())
    exact = "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True))
    codes = "|".join(re.escape(p) for p in sorted(partners, key=len, reverse=True))
    return re.compile(rf"(?:{exact})|\b(?:{codes})\b|IP[ -]Overview|\bIP-[A-Za-z0-9]")


def _scrub(value: Any, words: re.Pattern) -> Any:
    """``value`` without the I3 'IP Overview' source rows and without the sentences that name a partner IP."""
    if isinstance(value, dict):
        return {k: ([r for r in v if not (isinstance(r, dict) and r.get("input_id") == "I3"
                                         and r.get("sheet") == "IP Overview")]
                    if k == "source_rows" and isinstance(v, list) else _scrub(v, words)) for k, v in value.items()}
    if isinstance(value, list):
        return [_scrub(v, words) for v in value]
    if isinstance(value, str) and words.search(value):
        kept = [part for part in _SENTENCE.split(value) if not words.search(part)]
        return " ".join(kept) if kept else WITHHELD
    return value


def public_data(folder: Path) -> Path:
    """AIrchitec's data without the partner IPs (see the module notes), built once per folder and checked: it
    must load without errors or broken references."""
    from airchitec.documents import ROOT, Library
    if (folder / ".complete").is_file():
        return folder
    lib, words = full_library(), partner_words()
    hidden = set(partner_documents()) | {("requirement_set", d.id) for d in lib.all("requirement_set")}
    source = Path(ROOT) / "data"
    staging = Path(tempfile.mkdtemp(prefix=".data-", dir=_parent(folder)))
    try:
        for (kind, doc_id), path in lib.paths.items():
            if (kind, doc_id) in hidden:
                continue
            doc = json.loads(Path(path).read_text("utf-8"))
            if kind in SCRUBBED_KINDS:
                doc = _scrub(doc, words)
            dest = staging / Path(path).relative_to(source)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", "utf-8")
        check = Library.load(staging)
        problems = check.errors + check.reference_errors()
        if problems:
            raise RuntimeError("the public data does not load: " + "; ".join(problems[:5]))
        (staging / ".complete").touch()
        try:
            staging.rename(folder)
        except OSError:                          # built meanwhile by another workspace
            shutil.rmtree(staging, ignore_errors=True)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return folder


def examples_without(hidden: tuple[tuple[str, str], ...], folder: Path) -> Path:
    """A copy of AIrchitec's examples (architectures, calibration example) without the files that use a hidden
    document; built once per folder."""
    from airchitec.documents import ROOT
    if (folder / ".complete").is_file():
        return folder
    ids = {i for _, i in hidden}
    staging = Path(tempfile.mkdtemp(prefix=".examples-", dir=_parent(folder)))
    source = Path(ROOT) / "examples"
    for rel in [*sorted((source / "architectures").glob("*.json")),
                source / "calibration" / "synthetic_calibration_example.json"]:
        if not rel.is_file():
            continue
        text = rel.read_text("utf-8")
        if any(f'"{i}"' in text for i in ids):
            continue
        dest = staging / rel.relative_to(source)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, "utf-8")
    (staging / "architectures").mkdir(exist_ok=True)
    (staging / ".complete").touch()
    try:
        staging.rename(folder)
    except OSError:                              # built meanwhile by another workspace
        shutil.rmtree(staging, ignore_errors=True)
    return folder


def _parent(folder: Path) -> Path:
    folder.parent.mkdir(parents=True, exist_ok=True)
    return folder.parent


class NotInstalledApp:
    """Answers every request under /airchitec with 503 and the reason, when AIrchitec is missing."""

    def __init__(self, reason: str) -> None:
        self.reason = reason

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            await error_response(scope, 503, self.reason)(scope, receive, send)


class AirchitecBridge:
    """AIrchitec as VeloArch sees it: ``available``, ``version``, ``schema_version``, ``reason`` and ``app``."""

    def __init__(self, *, available: bool, reason: Optional[str] = None, app: Optional[FastAPI] = None,
                 version: Optional[str] = None, schema_version: Optional[str] = None,
                 kinds: frozenset[str] = frozenset(), tmp_dir: Optional[Path] = None) -> None:
        self.available = available
        self.reason = reason
        self.app = app
        self.version = version
        self.schema_version = schema_version
        self.kinds = kinds
        self.tmp_dir = tmp_dir
        self._write_lock = threading.Lock()

    # ------------------------------------------------------------------------------ creation
    @classmethod
    def unavailable(cls, reason: str) -> "AirchitecBridge":
        return cls(available=False, reason=reason)

    @classmethod
    def create(cls, *, scenarios_dir: Path, runs_dir: Path, tmp_dir: Path, api_docs: bool,
               airchitec_dir: Optional[Path] = None, partner_ips: bool = False,
               shared_dir: Optional[Path] = None) -> "AirchitecBridge":
        """Detect AIrchitec and build its app; any failure gives an unavailable bridge with a plain reason.

        ``partner_ips`` False hides the partner IP documents (see the module notes); ``shared_dir`` holds the
        examples folder without them (default: ``tmp_dir``)."""
        if importlib.util.find_spec("airchitec") is None:
            in_tree = airchitec_dir is not None and (Path(airchitec_dir) / "airchitec" / "__init__.py").is_file()
            return cls.unavailable(NOT_IN_ENVIRONMENT if in_tree else NOT_INSTALLED)
        try:
            from airchitec import __version__ as version
            from airchitec.documents import ROOT
            from airchitec.schema import KINDS
            from airchitec.schema.common import SCHEMA_VERSION
            from airchitec.ui.server import create_app
        except Exception as err:                 # a broken install or a missing dependency
            log.warning("AIrchitec could not be loaded", exc_info=True)
            return cls.unavailable(f"AIrchitec could not be loaded ({type(err).__name__}: {err})")
        if not (Path(ROOT) / "config").is_dir() or not (Path(ROOT) / "data").is_dir():
            return cls.unavailable("AIrchitec is installed without its config/ and data/ folders: install it from "
                                   "the submodule with `pip install -e external/airchitec`")
        try:
            shared = Path(shared_dir or tmp_dir)
            data = None if partner_ips else public_data(shared / "airchitec-data")
            # without partner IPs no card offers some required system functions (e.g. a security module): they
            # are listed as needs for an IP instead of making every design infeasible (AIrchitec's option)
            os.environ[OPEN_NEEDS_ENV] = "0" if partner_ips else "1"
            examples = Path(ROOT) / "examples" if partner_ips else \
                examples_without(partner_documents(), shared / "airchitec-examples")
            app = create_app(scenarios_dir=Path(scenarios_dir), runs_dir=Path(runs_dir), data_dir=data,
                             cli_results_dir=None, examples_dir=examples)
        except Exception as err:
            log.exception("AIrchitec could not start")
            return cls.unavailable(f"AIrchitec could not start ({type(err).__name__}: {err})")
        keep_docs = DOCS_ROUTES if api_docs else frozenset()
        # AIrchitec's own front-end ("/" and "/static") is replaced by VeloArch's UI; ReDoc is not offered;
        # its import route is answered by VeloArch (see mount()).
        app.router.routes[:] = [
            r for r in app.router.routes
            if getattr(r, "path", "") != "/api/workloads/import"
            and (getattr(r, "path", "").startswith("/api/") or getattr(r, "path", "") in keep_docs)]
        app.add_exception_handler(Exception, internal_error_handler)
        return cls(available=True, app=app, version=version, schema_version=SCHEMA_VERSION,
                   kinds=frozenset(KINDS), tmp_dir=Path(tmp_dir))

    def mount(self, parent: FastAPI, partner_ips: bool = False) -> None:
        """Mount AIrchitec's API at /airchitec, after VeloArch's guarded import route (which must come first).
        Without ``partner_ips`` the assumptions register keeps only the entries that name no partner IP."""
        if not self.available:
            parent.mount(MOUNT_PATH, NotInstalledApp(self.reason or NOT_INSTALLED), name="airchitec")
            return
        bridge = self

        @parent.get(f"{MOUNT_PATH}/api/assumptions", include_in_schema=False)
        def assumptions_register() -> dict:
            from airchitec.ui.analysis import assumptions
            register = assumptions()
            if partner_ips:
                return register
            names = partner_words()
            return {k: v for k, v in register.items() if not names.search(json.dumps(v, ensure_ascii=False))}

        @parent.post(f"{MOUNT_PATH}/api/workloads/import", tags=["AIrchitec"],
                     summary="Import an ONNX model or an AIrchitec workload JSON into a scenario")
        def import_workload(file: UploadFile = File(...), scenario: str = Form(...), workload_id: str = Form(...),
                            precision: Optional[str] = Form(None), batch: Optional[int] = Form(None),
                            rate: Optional[float] = Form(None), dims: Optional[str] = Form(None)) -> dict:
            """AIrchitec's import, answered by VeloArch: the same form fields and answer; the upload is stored
            under a generated name, and the scenario and the workload id are checked before anything is
            written."""
            return bridge.import_workload(file, scenario=scenario, workload_id=workload_id, precision=precision,
                                          batch=batch, rate=rate, dims=dims)

        parent.mount(MOUNT_PATH, RevertRestoreGuard(JobErrorFilter(self.app), self.kinds), name="airchitec")

    def shutdown(self) -> None:
        """Ask AIrchitec's queued and running jobs to stop, so that the process can exit promptly."""
        if not self.available:
            return
        runner = self.app.state.jobs
        for job in runner.list():
            if job.status in ("queued", "running"):
                runner.cancel(job.id)

    # ---------------------------------------------------------------------------- scenarios
    @property
    def store(self) -> Any:
        """AIrchitec's ScenarioStore."""
        return self.app.state.store

    def scenario_exists(self, name: str) -> bool:
        from airchitec.ui.scenarios import ScenarioError
        try:
            return bool(self.store.exists(name))
        except ScenarioError:                    # an invalid name: no such scenario
            return False

    def has_document(self, scenario: str, kind: str, doc_id: str) -> bool:
        """Whether the library of ``scenario`` has the document (the base data's, if the scenario does not exist)."""
        name = scenario if self.scenario_exists(scenario) else BASE_SCENARIO
        return doc_id in self.store.library(name).docs.get(kind, {})

    # ------------------------------------------------------------------- workload import
    def import_workload(self, upload: UploadFile, *, scenario: str, workload_id: str,
                        precision: Optional[str] = None, batch: Optional[int] = None,
                        rate: Optional[float] = None, dims: Optional[str] = None) -> dict:
        """AIrchitec's POST /api/workloads/import, safely: see the module docstring."""
        from airchitec.documents import DocumentError

        if scenario == BASE_SCENARIO:
            raise HTTPException(422, "imports go into a named scenario, never into the base data")
        if not self.scenario_exists(scenario):
            raise HTTPException(404, f"no scenario {scenario!r}")
        if not DOC_ID_RE.fullmatch(workload_id):
            raise HTTPException(422, f"workload id {workload_id!r} is not an id (letters, digits, '_', '.', '-')")
        suffix = Path(upload.filename or "").suffix.lower()
        if suffix not in UPLOAD_SUFFIXES:
            raise HTTPException(422, "give an .onnx model or an AIrchitec workload .json")
        bound = parse_dims(dims)
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="air-import-", dir=self.tmp_dir) as tmp:
            path = Path(tmp) / f"upload{suffix}"          # a generated name: never the client's file name
            with path.open("wb") as out:
                shutil.copyfileobj(upload.file, out, 1 << 20)
            try:
                if suffix == ".onnx":
                    from airchitec.onnx_import import import_onnx
                    # the file's own name for the workload's name and provenance (display only), when the
                    # installed AIrchitec takes it
                    shown = ({"file_name": PureWindowsPath(upload.filename or "").name}
                             if "file_name" in inspect.signature(import_onnx).parameters else {})
                    workload, rep = import_onnx(path, workload_id=workload_id, precision=precision or None,
                                                batch=batch, rate=rate, dims=bound, **shown)
                    report = {"layers": rep.layers, "skipped": dict(rep.skipped), "unsupported": dict(rep.unsupported),
                              "warnings": rep.warnings, "batch_source": rep.batch_source}
                else:
                    from airchitec.json_import import import_json
                    workload, notes = import_json(path, workload_id=workload_id)
                    report = {"layers": len(workload.layers), "notes": notes}
            except DocumentError as err:
                raise HTTPException(422, "; ".join(err.messages)) from None
            except (ValueError, KeyError) as err:
                raise HTTPException(422, str(err)) from None
            except Exception as err:             # a file the importer cannot parse, e.g. a corrupt ONNX protobuf
                error_id = new_error_id()
                log.warning("workload import %s failed", error_id, exc_info=True)
                raise HTTPException(422, f"the file could not be imported ({type(err).__name__}; error id "
                                         f"{error_id})") from None
        with self._write_lock:
            self.store.write_doc(scenario, workload)
        return {"workload": workload.id, "report": report}

    # --------------------------------------------------------------------- the hand-over
    def validate_handoff(self, folder: Path) -> tuple[Any, Any]:
        """AIrchitec's own reader on a hand-over folder: (Workload, HandoffReport); nothing is written."""
        from airchitec.veloarch_import import import_handoff
        try:
            return import_handoff(Path(folder))
        except ValueError as err:                # HandoffError, OnnxImportError, DocumentError
            raise BridgeError(f"AIrchitec refuses this hand-over: {err}") from None
        except Exception as err:                 # ONNX shape inference or protobuf errors
            raise BridgeError(f"AIrchitec cannot read this hand-over ({type(err).__name__}: {err})") from None

    def import_handoff_into_scenario(self, folder: Path, scenario: str, replace: bool = True, *,
                                     validated: Optional[tuple[Any, Any]] = None) -> dict:
        """The hand-over in ``folder`` becomes a workload of ``scenario`` (created when missing; never the base
        data). An id of AIrchitec's base data is refused, and an existing workload unless ``replace``.

        ``validated`` is the (Workload, HandoffReport) of :meth:`validate_handoff` on this folder, if known.
        Returns the record's ``airchitec`` part.
        """
        from airchitec.ui.scenarios import ScenarioError

        if scenario == BASE_SCENARIO or not SCENARIO_RE.fullmatch(scenario or ""):
            raise BridgeError(f"{scenario!r} cannot take a hand-over: give a scenario name (letters, digits, "
                              "'_' and '-'; not 'base')")
        workload, report = validated or self.validate_handoff(folder)
        store = self.store
        with self._write_lock:
            if not store.exists(scenario):
                try:
                    store.create(scenario, HANDOFF_SCENARIO_NOTES)
                except (ScenarioError, OSError) as err:
                    if not store.exists(scenario):
                        raise BridgeError(f"scenario {scenario!r} could not be created: {err}") from None
            if workload.id in store.library(BASE_SCENARIO).docs.get("workload", {}):
                raise BridgeError(f"workload {workload.id!r} is part of AIrchitec's base data: choose another "
                                  "workload id", status=409)
            existed = workload.id in store.library(scenario).docs.get("workload", {})
            if existed and not replace:
                raise BridgeError(f"workload {workload.id!r} exists in scenario {scenario!r}: allow replacing it, "
                                  "or choose another workload id", status=409)
            store.write_doc(scenario, workload)
        return {"imported": True, "reason": None, "scenario": scenario, "workload_id": workload.id,
                "replaced": existed, **import_summary(report)}

    def assign(self, scenario: str, body: dict) -> dict:
        """AIrchitec's POST /api/scenarios/{scenario}/assign, called in process so that its own validation
        applies. Returns the use case profile after the change; BridgeError when AIrchitec refuses."""
        return self.request("POST", f"/api/scenarios/{quote(scenario, safe='')}/assign", body)

    def request(self, method: str, path: str, body: Any = None) -> Any:
        """One request to the AIrchitec app (an AIrchitec path, without /airchitec), from a worker thread."""
        import httpx

        async def call() -> httpx.Response:
            transport = httpx.ASGITransport(app=self.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://airchitec.internal") as client:
                return await client.request(method, path, json=body)

        response = asyncio.run(call())
        if response.status_code >= 400:
            raise BridgeError(_detail_text(response), status=response.status_code)
        return response.json()


def _detail_text(response: Any) -> str:
    """The plain message of an AIrchitec error answer."""
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if isinstance(detail, str) and detail:
        return detail
    if isinstance(detail, list):
        return plain_errors(d for d in detail if isinstance(d, dict))
    return f"AIrchitec answered with status {response.status_code}"
