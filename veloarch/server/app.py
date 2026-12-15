"""``create_server(settings)``: the VeloArch web server; ``create_app(settings)``: one workspace of it.

With workspaces (VELOARCH_SESSIONS=1) every visitor gets a private, temporary ``create_app`` of their own
(:mod:`veloarch.server.sessions`); without, one ``create_app`` serves everyone from the data folder.

One ``create_app`` serves VeloArch's API (/api), AIrchitec's API (/airchitec/api, when the submodule is
installed) and the single-page UI (/ and /assets), behind the pure-ASGI security middlewares of
:mod:`veloarch.server.security`. Run it in ONE process: jobs (VeloArch's and AIrchitec's) live in
memory.
"""
from __future__ import annotations

import importlib.metadata
import importlib.util
import logging
import platform
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles

from veloarch import __version__, git_commit
from veloarch.config import Settings

from .airchitec_bridge import MOUNT_PATH, AirchitecBridge
from .jobs import JobManager, WorkerRunner
from .routes_studies import router as studies_router
from .routes_velo import ServerContext, apply_profile, router
from .sessions import Access, WorkspaceRouter, Workspaces, front_app
from .sessions import router as session_router
from .security import (BasicAuthMiddleware, BodyLimitMiddleware, CSRFMiddleware, ErrorShieldMiddleware,
                       PathGuardMiddleware, SecurityHeadersMiddleware, TrustedHostMiddleware, error_response,
                       internal_error_handler, plain_errors)
from .store import NotFound, Store

log = logging.getLogger("veloarch.server")

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
API_DOCS_URL = "/api/docs"
DOCS_PAGES = (API_DOCS_URL, f"{API_DOCS_URL}/oauth2-redirect", f"{MOUNT_PATH}/docs",
              f"{MOUNT_PATH}/docs/oauth2-redirect")
DESCRIPTION = ("Analyse PyTorch models on accelerator hardware (roofline) and hand them over to AIrchitec for "
               "architecture exploration. AIrchitec's own API, when installed, is documented at /airchitec/docs. "
               "Every POST, PUT, PATCH and DELETE needs the header `X-VeloArch: 1`.")


def worker_runner(workdir: Path) -> WorkerRunner:
    """The real worker processes (``veloarch.worker.run_task``), with their files under ``workdir``."""
    def run(task: dict, timeout: float, cancel: threading.Event) -> dict:
        from veloarch.worker import run_task
        return run_task(task, timeout, workdir, cancel=cancel)
    return run


def create_server(settings: Optional[Settings] = None) -> Any:
    """The ASGI app ``veloarch serve`` runs: private workspaces when ``settings.sessions``, else one shared one."""
    settings = settings or Settings.from_env()
    if not settings.sessions:
        return create_app(settings)
    _configure_logging()
    workspaces = Workspaces(settings, lambda ws_settings, access: create_app(
        ws_settings, access=access, shared_dir=workspaces.shared))
    available = importlib.util.find_spec("airchitec") is not None
    app: Any = PathGuardMiddleware(WorkspaceRouter(front_app(_add_web_ui, available), workspaces))
    if settings.auth_enabled:
        app = BasicAuthMiddleware(app, username=settings.auth_user, password=settings.auth_password)
    app = ErrorShieldMiddleware(TrustedHostMiddleware(app, allowed_hosts=settings.allowed_hosts))
    log.info("VeloArch %s: private workspaces under %s (deleted after %d idle minutes); %s", __version__,
             workspaces.root, settings.session_idle_min,
             "partner IPs in explorations" if settings.partner_ips else "partner IPs hidden")
    return SecurityHeadersMiddleware(app, docs_paths=DOCS_PAGES if settings.api_docs else ())


def create_app(settings: Optional[Settings] = None, *, runner: Optional[WorkerRunner] = None,
               bridge: Optional[AirchitecBridge] = None, access: Optional[Access] = None,
               shared_dir: Optional[Path] = None) -> FastAPI:
    """The VeloArch application for ``settings`` (default: ``Settings.from_env()``): one workspace.

    ``runner`` replaces the worker processes and ``bridge`` the AIrchitec detection; tests use them, the
    server never does. ``access`` is the workspace's lock (default: locked as ``settings`` say);
    ``shared_dir`` holds files all workspaces share (default: ``<data>/shared``).
    """
    settings = settings or Settings.from_env()
    _configure_logging()
    store = Store(settings.data_dir, settings.tmp_dir)
    store.ensure_layout()
    apply_profile(store.read_settings().get("dse_profile"))
    if bridge is None:
        bridge = AirchitecBridge.create(scenarios_dir=store.airchitec_scenarios_dir,
                                        runs_dir=store.airchitec_runs_dir, tmp_dir=store.tmp_dir,
                                        api_docs=settings.api_docs, airchitec_dir=settings.airchitec_dir,
                                        partner_ips=settings.partner_ips,
                                        shared_dir=shared_dir or store.root / "shared")
    jobs = JobManager(runner=runner or worker_runner(store.tmp_dir), max_workers=settings.max_workers,
                      timeout=settings.analysis_timeout)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        jobs.shutdown()                          # stop the worker processes of running jobs
        bridge.shutdown()                        # and ask AIrchitec's explorations to stop

    docs = settings.api_docs
    app = FastAPI(title="VeloArch", version=__version__, description=DESCRIPTION, lifespan=lifespan,
                  docs_url=API_DOCS_URL if docs else None, openapi_url="/api/openapi.json" if docs else None,
                  swagger_ui_oauth2_redirect_url=f"{API_DOCS_URL}/oauth2-redirect" if docs else None,
                  redoc_url=None)
    app.state.veloarch = ServerContext(settings=settings, store=store, jobs=jobs, bridge=bridge,
                                       versions=_versions(), access=access or Access.for_settings(settings))
    _add_error_handlers(app)
    app.include_router(router)
    app.include_router(session_router)
    app.include_router(studies_router)
    bridge.mount(app, settings.partner_ips)
    _add_web_ui(app)
    _add_security(app, settings)
    log.info("VeloArch %s: data in %s; AIrchitec %s", __version__, store.root,
             f"{bridge.version} at {MOUNT_PATH}" if bridge.available else f"not available ({bridge.reason})")
    return app


def _versions() -> dict:
    try:
        torch_version: Optional[str] = importlib.metadata.version("torch")
    except importlib.metadata.PackageNotFoundError:
        torch_version = None
    return {"version": __version__, "commit": git_commit(), "python": platform.python_version(),
            "torch": torch_version}


def _configure_logging() -> None:
    """Give VeloArch's log a handler when nothing else configured logging (error ids must reach a log)."""
    logger = logging.getLogger("veloarch")
    if logger.handlers or logging.getLogger().handlers:
        return
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)


def _add_error_handlers(app: FastAPI) -> None:
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(request.scope, 422, plain_errors(exc.errors()))

    async def not_found(request: Request, exc: NotFound) -> JSONResponse:
        return error_response(request.scope, 404, str(exc))

    app.add_exception_handler(RequestValidationError, validation_error)
    app.add_exception_handler(NotFound, not_found)
    app.add_exception_handler(Exception, internal_error_handler)


class NoCacheStaticFiles(StaticFiles):
    """Static files the browser revalidates on every use (ETag), so an upgrade never mixes old and new modules."""

    def file_response(self, *args, **kwargs) -> Response:
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


def _add_web_ui(app: FastAPI) -> None:
    @app.get("/", include_in_schema=False)
    def index() -> Response:
        page = WEB_DIR / "index.html"
        if not page.is_file():
            return PlainTextResponse("The VeloArch web UI is missing (veloarch/web/index.html).", status_code=503)
        return FileResponse(page, headers={"Cache-Control": "no-cache"})

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon() -> Response:
        icon = WEB_DIR / "assets" / "favicon.svg"
        if not icon.is_file():
            raise NotFound("no favicon")
        return FileResponse(icon, media_type="image/svg+xml", headers={"Cache-Control": "no-cache"})

    app.mount("/assets", NoCacheStaticFiles(directory=WEB_DIR / "assets", check_dir=False), name="assets")


def _add_security(app: FastAPI, settings: Settings) -> None:
    """The middlewares, added innermost first (each add_middleware wraps the ones before it)."""
    app.add_middleware(BodyLimitMiddleware, max_bytes=settings.max_upload_bytes)
    app.add_middleware(CSRFMiddleware)
    app.add_middleware(PathGuardMiddleware)
    if settings.auth_enabled:
        app.add_middleware(BasicAuthMiddleware, username=settings.auth_user, password=settings.auth_password)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)
    app.add_middleware(ErrorShieldMiddleware)
    app.add_middleware(SecurityHeadersMiddleware, docs_paths=DOCS_PAGES if settings.api_docs else ())
