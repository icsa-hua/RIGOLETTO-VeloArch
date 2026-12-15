"""Private, temporary workspaces (one per visitor) and the lock on the sensitive parts.

Workspaces (VELOARCH_SESSIONS=1, the server's default): every browser gets its own workspace, a complete
VeloArch application (``create_app``) with its own data folder under ``<data>/workspaces/<id>``. Nothing is
shared between visitors and nothing outlives the visit: a workspace is deleted after VELOARCH_SESSION_IDLE_MIN
minutes without a request, when its visitor chooses "Start over" (``POST /api/session/reset``), and when the
server stops or starts. The browser holds only a signed session cookie; the signing key lives in memory, so a
restarted server never accepts an old cookie.

The page ("/"), its assets and the health check are answered without a workspace; a workspace is created by
the first API request of a visitor. Every workspace answer carries the header ``X-VeloArch-Workspace`` (a random
token per workspace): the UI compares it with the one it started with and starts again when the workspace was
replaced (deleted while idle, reset from another tab, server restarted).

Lock (``Access``): uploads of own model files (loading a PyTorch file runs code on the server) and the
server-wide settings need the lock password (VELOARCH_LOCK_PASSWORD) once per workspace. Without a password a
local server (loopback host names only) is open and a reachable one stays locked.
"""
from __future__ import annotations

import asyncio
import dataclasses
import hashlib
import hmac
import json
import logging
import re
import secrets
import shutil
import threading
import time
from dataclasses import dataclass, field
from http.cookies import SimpleCookie
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, Field
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from veloarch import __version__
from veloarch.config import Settings

from .security import CSRF_HEADER, error_response, route_path, same_origin

log = logging.getLogger("veloarch.server")

COOKIE = "veloarch_ws"
WORKSPACE_HEADER = "x-veloarch-workspace"
RESET_PATH = "/api/session/reset"
FRONT_PATHS = ("/", "/favicon.ico", "/api/health")
FRONT_PREFIXES = ("/assets/",)
SWEEP_EVERY_S = 60.0
BUSY_GRACE_S = 300.0                         # a workspace used this recently is never pushed out for a new one
MAX_UNLOCK_FAILURES = 5
UNLOCK_FAILURE_DELAY_S = 1.0
LOCKED_MESSAGE = "This part is locked. Unlock it with the password."
_SID = re.compile(r"[A-Za-z0-9_-]{22}\.[0-9a-f]{32}")


# ------------------------------------------------------------------------------------------- lock
@dataclass
class Access:
    """What one workspace may open. ``lock_enabled`` False: everything; else only after ``unlock``."""

    lock_enabled: bool
    password: Optional[str] = field(default=None, repr=False)
    unlocked: bool = False
    failures: int = 0

    @classmethod
    def for_settings(cls, settings: Settings) -> "Access":
        return cls(lock_enabled=settings.lock_enabled, password=settings.lock_password)

    @property
    def open(self) -> bool:
        return not self.lock_enabled or self.unlocked

    def check(self, password: str) -> bool:
        if not self.password:
            return False
        ok = hmac.compare_digest(password.encode("utf-8"), self.password.encode("utf-8"))
        if ok:
            self.unlocked, self.failures = True, 0
        else:
            self.failures += 1
        return ok


def require_open(access: Access, message: str = LOCKED_MESSAGE) -> None:
    """403 with a plain message unless the workspace is unlocked (or nothing is locked)."""
    if not access.open:
        raise HTTPException(403, message)


# ------------------------------------------------------------------------------------- routes
class UnlockIn(BaseModel):
    password: str = Field(..., max_length=256)


router = APIRouter(prefix="/api", tags=["session"])


def _ctx(request: Request) -> Any:
    return request.app.state.veloarch


@router.get("/session", summary="This workspace: private or shared, locked or not")
def session_info(request: Request, ctx: Any = Depends(_ctx)) -> dict:
    s, access = ctx.settings, ctx.access
    return {"workspace": "private" if s.sessions else "shared", "idle_minutes": s.session_idle_min,
            "lock": access.lock_enabled, "unlocked": access.open, "can_unlock": bool(access.password),
            "partner_ips_in_explorations": bool(s.partner_ips)}


@router.post("/session/unlock", summary="Unlock the locked parts with the lock password")
async def session_unlock(body: UnlockIn, ctx: Any = Depends(_ctx)) -> dict:
    access: Access = ctx.access
    if access.open:
        return {"unlocked": True}
    if not access.password:
        raise HTTPException(403, "This server has no unlock password.")
    if access.failures >= MAX_UNLOCK_FAILURES:
        raise HTTPException(429, "Too many wrong passwords. Choose Start over to try again.")
    if not access.check(body.password):
        await asyncio.sleep(UNLOCK_FAILURE_DELAY_S)
        raise HTTPException(403, "Wrong password.")
    return {"unlocked": True}


@router.post("/session/reset", include_in_schema=False)
def session_reset_shared() -> dict:
    raise HTTPException(409, "This server keeps one shared workspace; there is nothing to start over.")


# --------------------------------------------------------------------------------- workspaces
@dataclass
class Workspace:
    sid: str
    folder: Path
    app: Any
    token: str
    last_seen: float = field(default_factory=time.monotonic)


AppFactory = Callable[[Settings, Access], Any]


class Workspaces:
    """The live workspaces by session id, their folders, and the sweeper that deletes idle ones."""

    def __init__(self, settings: Settings, factory: AppFactory) -> None:
        self.settings = settings
        self.factory = factory
        self.root = settings.data_dir / "workspaces"
        self.shared = settings.data_dir / "shared"
        self.key = secrets.token_bytes(32)
        self.items: dict[str, Workspace] = {}
        self.lock = threading.Lock()
        self.idle_s = settings.session_idle_min * 60.0
        self._stop = threading.Event()
        self._sweeper: Optional[threading.Thread] = None
        for folder in (self.root, self.shared):    # nothing from an earlier run survives
            shutil.rmtree(folder, ignore_errors=True)
        self.root.mkdir(parents=True, exist_ok=True)
        self.shared.mkdir(parents=True, exist_ok=True)

    # ---- session ids
    def new_sid(self) -> str:
        nonce = secrets.token_urlsafe(16)
        return f"{nonce}.{self._sign(nonce)}"

    def valid(self, sid: Optional[str]) -> bool:
        if not sid or not _SID.fullmatch(sid):
            return False
        nonce, _, mac = sid.partition(".")
        return hmac.compare_digest(mac, self._sign(nonce))

    def _sign(self, nonce: str) -> str:
        return hmac.new(self.key, nonce.encode(), hashlib.sha256).hexdigest()[:32]

    # ---- workspaces
    def exists(self, sid: str) -> bool:
        with self.lock:
            return sid in self.items

    def get(self, sid: str) -> Workspace:
        """The workspace of ``sid``, created when it has none; RuntimeError when the server is full."""
        with self.lock:
            ws = self.items.get(sid)
            if ws is None:
                self._make_room()
                ws = self._create(sid)
                self.items[sid] = ws
            ws.last_seen = time.monotonic()
            return ws

    def _create(self, sid: str) -> Workspace:
        name = hashlib.sha256(sid.encode()).hexdigest()[:16]
        folder = self.root / name
        shutil.rmtree(folder, ignore_errors=True)
        settings = dataclasses.replace(self.settings, data_dir=folder, work_dir=folder / "tmp")
        app = self.factory(settings, Access.for_settings(self.settings))
        log.info("workspace %s created (%d live)", name, len(self.items) + 1)
        return Workspace(sid=sid, folder=folder, app=app, token=secrets.token_hex(8))

    def _make_room(self) -> None:
        if len(self.items) < self.settings.max_sessions:
            return
        oldest = min(self.items.values(), key=lambda w: w.last_seen)
        if time.monotonic() - oldest.last_seen < BUSY_GRACE_S:
            raise RuntimeError("full")
        self._drop(oldest.sid)

    def drop(self, sid: str) -> None:
        with self.lock:
            self._drop(sid)

    def _drop(self, sid: str) -> None:
        ws = self.items.pop(sid, None)
        if ws is None:
            return
        ctx = getattr(getattr(ws.app, "state", None), "veloarch", None)
        if ctx is not None:
            for stop in (ctx.jobs.shutdown, ctx.bridge.shutdown):
                try:
                    stop()
                except Exception:                # a workspace that fails to stop is still deleted
                    log.warning("workspace %s did not stop cleanly", ws.folder.name, exc_info=True)
        shutil.rmtree(ws.folder, ignore_errors=True)
        log.info("workspace %s deleted (%d live)", ws.folder.name, len(self.items))

    def sweep(self) -> None:
        now = time.monotonic()
        with self.lock:
            for sid in [s for s, w in self.items.items() if now - w.last_seen > self.idle_s]:
                self._drop(sid)

    def start(self) -> None:
        if self._sweeper is None:
            self._sweeper = threading.Thread(target=self._sweep_loop, name="veloarch-sweeper", daemon=True)
            self._sweeper.start()

    def _sweep_loop(self) -> None:
        while not self._stop.wait(SWEEP_EVERY_S):
            try:
                self.sweep()
            except Exception:
                log.exception("workspace sweep failed")

    def close(self) -> None:
        self._stop.set()
        with self.lock:
            for sid in list(self.items):
                self._drop(sid)
        shutil.rmtree(self.root, ignore_errors=True)
        shutil.rmtree(self.shared, ignore_errors=True)


class WorkspaceRouter:
    """The ASGI app of a server with workspaces: the page, its assets and the health check from ``front``,
    every other request from the visitor's own workspace app."""

    def __init__(self, front: ASGIApp, workspaces: Workspaces) -> None:
        self.front = front
        self.workspaces = workspaces

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self._lifespan(receive, send)
            return
        if scope["type"] not in ("http", "websocket"):
            return
        path = route_path(scope)
        sid = _cookie(scope)
        ok = self.workspaces.valid(sid)
        if path in FRONT_PATHS or path.startswith(FRONT_PREFIXES):
            # the page starts a new visit unless its workspace is alive (a reload keeps the work)
            fresh = path == "/" and not (ok and self.workspaces.exists(sid))
            await self.front(scope, receive, self._with_cookie(send, scope, self.workspaces.new_sid())
                             if fresh else send)
            return
        if scope["type"] == "http" and scope.get("method") == "POST" and path == RESET_PATH:
            await self._reset(scope, receive, send, sid if ok else None)
            return
        new_sid = None
        if not ok:
            sid = new_sid = self.workspaces.new_sid()
        try:
            ws = await asyncio.to_thread(self.workspaces.get, sid)
        except RuntimeError:
            await error_response(scope, 503, "VeloArch is busy right now. Try again in a few minutes.",
                                 headers={"Retry-After": "120"})(scope, receive, send)
            return
        reply = self._with_token(send, ws.token)
        if new_sid:
            reply = self._with_cookie(reply, scope, new_sid)
        await ws.app(scope, receive, reply)

    async def _reset(self, scope: Scope, receive: Receive, send: Send, sid: Optional[str]) -> None:
        headers = Headers(scope=scope)
        if headers.get(CSRF_HEADER) != "1" or ("origin" in headers and not same_origin(headers["origin"], scope)):
            await error_response(scope, 403, "cross-site request refused")(scope, receive, send)
            return
        if sid:
            await asyncio.to_thread(self.workspaces.drop, sid)
        body = json.dumps({"reset": True}).encode()
        reply = self._with_cookie(send, scope, self.workspaces.new_sid())
        await reply({"type": "http.response.start", "status": 200,
                     "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store")]})
        await reply({"type": "http.response.body", "body": body})

    async def _lifespan(self, receive: Receive, send: Send) -> None:
        while True:
            message = await receive()
            if message["type"] == "lifespan.startup":
                self.workspaces.start()
                await send({"type": "lifespan.startup.complete"})
            elif message["type"] == "lifespan.shutdown":
                await asyncio.to_thread(self.workspaces.close)
                await send({"type": "lifespan.shutdown.complete"})
                return

    @staticmethod
    def _with_token(send: Send, token: str) -> Send:
        async def reply(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)[WORKSPACE_HEADER] = token
            await send(message)
        return reply

    @staticmethod
    def _with_cookie(send: Send, scope: Scope, sid: str) -> Send:
        secure = "; Secure" if scope.get("scheme") in ("https", "wss") else ""
        value = f"{COOKIE}={sid}; Path=/; HttpOnly; SameSite=Lax{secure}"

        async def reply(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).append("set-cookie", value)
            await send(message)
        return reply


def _cookie(scope: Scope) -> Optional[str]:
    raw = Headers(scope=scope).get("cookie")
    if not raw:
        return None
    jar = SimpleCookie()
    try:
        jar.load(raw)
    except Exception:                            # a malformed Cookie header: no session
        return None
    morsel = jar.get(COOKIE)
    return morsel.value if morsel else None


def front_app(add_web_ui: Callable[[FastAPI], None], airchitec_available: bool) -> FastAPI:
    """The page, its assets and the health check, answered without a workspace."""
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/api/health", include_in_schema=False)
    def health() -> dict:
        return {"status": "ok", "version": __version__, "airchitec": {"available": airchitec_available}}

    @app.head("/api/health", include_in_schema=False)
    def health_head() -> dict:
        return health()

    add_web_ui(app)
    return app
