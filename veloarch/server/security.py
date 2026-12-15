"""Pure-ASGI security middlewares of the VeloArch server.

Every middleware here works on raw ASGI messages and never buffers a response, so streamed
responses (AIrchitec's server-sent events, downloads) pass through unchanged. create_app()
stacks them in this order, outermost first::

    SecurityHeaders > ErrorShield > TrustedHost > BasicAuth > PathGuard > CSRF > BodyLimit > routes

The errors they produce are JSON ``{"detail": "<plain message>"}``. On the VeloArch 1.x
multipart ``POST /api/evaluate`` they keep that endpoint's historical shape ``{"error": ...}``.
"""
from __future__ import annotations

import base64
import binascii
import logging
import re
import secrets
from typing import Iterable, Optional
from urllib.parse import unquote, urlsplit

from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

log = logging.getLogger("veloarch.server")

CSRF_HEADER = "x-veloarch"
UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
DEFAULT_PORTS = {"http": 80, "https": 443}

CONTENT_SECURITY_POLICY = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "connect-src 'self'; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'")
# FastAPI's interactive API docs (Swagger UI) load their script and style sheet from a CDN and start
# with an inline script: only those pages get this wider policy.
DOCS_CONTENT_SECURITY_POLICY = (
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "img-src 'self' data: https://fastapi.tiangolo.com https://cdn.jsdelivr.net; connect-src 'self'; "
    "object-src 'none'; base-uri 'self'; form-action 'self'")
SECURITY_HEADERS = (("x-content-type-options", "nosniff"), ("referrer-policy", "same-origin"),
                    ("x-frame-options", "SAMEORIGIN"))

ERROR_ID_ATTR = "veloarch_error_id"
_SEGMENT_SPLIT = re.compile(r"[/\\]")


# --------------------------------------------------------------------------------------- helpers
def route_path(scope: Scope) -> str:
    """The request path relative to the application (``root_path`` removed, as Starlette routes it)."""
    path: str = scope.get("path", "")
    root = scope.get("root_path", "")
    if root and path.startswith(root) and (len(path) == len(root) or path[len(root)] == "/"):
        return path[len(root):] or "/"
    return path


def wants_legacy_errors(scope: Scope) -> bool:
    """True for the VeloArch 1.x multipart POST /api/evaluate, whose clients read ``{"error": ...}``."""
    if scope.get("method") != "POST" or route_path(scope) != "/api/evaluate":
        return False
    return Headers(scope=scope).get("content-type", "").lower().startswith("multipart/form-data")


def error_response(scope: Scope, status: int, message: str,
                   headers: Optional[dict[str, str]] = None) -> JSONResponse:
    """The JSON error every VeloArch layer returns: ``{"detail": message}`` (``{"error": ...}`` on legacy)."""
    key = "error" if wants_legacy_errors(scope) else "detail"
    return JSONResponse({key: message}, status_code=status, headers=headers)


def plain_errors(errors: Iterable[dict]) -> str:
    """Pydantic validation errors as one plain line: ``field: message; other.field: message``."""
    parts = []
    for error in errors:
        location = ".".join(str(p) for p in error.get("loc", ()) if p not in ("body", "query", "path", "form"))
        message = str(error.get("msg", "invalid value")).removeprefix("Value error, ")
        parts.append(f"{location}: {message}" if location else message)
    return "; ".join(parts) or "invalid request"


def new_error_id() -> str:
    return secrets.token_hex(3).upper()


def internal_error_message(error_id: str) -> str:
    return f"internal error (id {error_id}); see the server log"


def log_internal_error(exc: BaseException, scope: Scope) -> str:
    """Log ``exc`` with its traceback under a new error id (once per exception) and return the id."""
    existing = getattr(exc, ERROR_ID_ATTR, None)
    if existing:
        return existing
    error_id = new_error_id()
    log.error("internal error %s on %s %s", error_id, scope.get("method", "-"), scope.get("path", "-"),
              exc_info=(type(exc), exc, exc.__traceback__))
    try:
        setattr(exc, ERROR_ID_ATTR, error_id)
    except AttributeError:                       # exceptions without a __dict__ cannot be tagged
        pass
    return error_id


async def internal_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """Exception handler for FastAPI apps (the root app and the mounted AIrchitec app)."""
    error_id = log_internal_error(exc, request.scope)
    return error_response(request.scope, 500, internal_error_message(error_id))


def _hostname(host_header: str) -> str:
    """The host name of a Host header value, lower-case, without the port (IPv6 without brackets)."""
    value = host_header.strip().lower()
    if value.startswith("["):
        end = value.find("]")
        return value[1:end] if end > 0 else ""
    if value.count(":") == 1:
        return value.split(":", 1)[0]
    return value


def _origin_of(scheme: str, netloc: str) -> Optional[tuple[str, str, Optional[int]]]:
    """(scheme, host, port) with the scheme's default port filled in; None for malformed values."""
    try:
        parts = urlsplit(f"{scheme}://{netloc}")
        host, port = (parts.hostname or "").lower(), parts.port
    except ValueError:
        return None
    if not scheme or not host:
        return None
    return scheme, host, port if port is not None else DEFAULT_PORTS.get(scheme)


def same_origin(origin: str, scope: Scope) -> bool:
    """Whether an Origin header names this request's own scheme://host[:port]."""
    try:
        parts = urlsplit(origin.strip())
    except ValueError:
        return False
    theirs = _origin_of(parts.scheme.lower(), parts.netloc)
    ours = _origin_of(str(scope.get("scheme", "http")).lower(), Headers(scope=scope).get("host", ""))
    return theirs is not None and theirs == ours


def unsafe_path(scope: Scope) -> bool:
    """True if the path has a '.' or '..' segment (also once or twice percent-decoded) or a NUL byte."""
    candidates = [scope.get("path", "")]
    raw = scope.get("raw_path")
    if raw:
        text = raw.decode("latin-1")
        once = unquote(text)
        candidates += [text, once, unquote(once)]
    for path in candidates:
        if "\x00" in path:
            return True
        if any(segment in (".", "..") for segment in _SEGMENT_SPLIT.split(path)):
            return True
    return False


# ------------------------------------------------------------------------------------ middlewares
class SecurityHeadersMiddleware:
    """Adds nosniff, the referrer and framing policies and the Content-Security-Policy to every response."""

    def __init__(self, app: ASGIApp, docs_paths: Iterable[str] = ()) -> None:
        self.app = app
        self.docs_paths = frozenset(docs_paths)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        policy = DOCS_CONTENT_SECURITY_POLICY if route_path(scope) in self.docs_paths else CONTENT_SECURITY_POLICY

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in SECURITY_HEADERS:
                    headers.setdefault(name, value)
                headers.setdefault("content-security-policy", policy)
            await send(message)

        await self.app(scope, receive, send_with_headers)


class ErrorShieldMiddleware:
    """Turns an unhandled exception into a 500 that names an error id and logs the traceback under that
    id: clients never see a traceback, operators find the details in the server log."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception as exc:                 # the last line of defence: log it, answer plainly
            error_id = log_internal_error(exc, scope)
            if not started:
                await error_response(scope, 500, internal_error_message(error_id))(scope, receive, send)


class TrustedHostMiddleware:
    """Answers only requests whose Host header names an allowed host (blocks DNS rebinding).

    ``allowed_hosts`` holds names or addresses, ``*.example.com`` wildcards, or ``*`` (no check).
    """

    def __init__(self, app: ASGIApp, allowed_hosts: Iterable[str]) -> None:
        self.app = app
        hosts = [h.strip().lower() for h in allowed_hosts if h and h.strip()]
        self.allow_any = "*" in hosts
        self.exact = frozenset(h.strip("[]") for h in hosts if not h.startswith("*."))
        self.suffixes = tuple(h[1:] for h in hosts if h.startswith("*."))

    def allowed(self, host_header: str) -> bool:
        host = _hostname(host_header)
        return bool(host) and (host in self.exact or (bool(self.suffixes) and host.endswith(self.suffixes)))

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket") or self.allow_any:
            await self.app(scope, receive, send)
            return
        if not self.allowed(Headers(scope=scope).get("host", "")):
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            await error_response(scope, 400, "invalid Host header")(scope, receive, send)
            return
        await self.app(scope, receive, send)


class BasicAuthMiddleware:
    """HTTP Basic authentication on every route except the health check."""

    def __init__(self, app: ASGIApp, username: str, password: str, realm: str = "VeloArch",
                 exempt: Iterable[tuple[str, str]] = (("GET", "/api/health"), ("HEAD", "/api/health"))) -> None:
        self.app = app
        self.username = username.encode("utf-8")
        self.password = password.encode("utf-8")
        self.challenge = f'Basic realm="{realm}", charset="UTF-8"'
        self.exempt = frozenset(exempt)

    def authorized(self, header: Optional[str]) -> bool:
        if not header:
            return False
        scheme, _, token = header.partition(" ")
        if scheme.lower() != "basic":
            return False
        try:
            decoded = base64.b64decode(token.strip(), validate=True)
        except (binascii.Error, ValueError):
            return False
        username, separator, password = decoded.partition(b":")
        # compare both parts every time, in constant time
        user_ok = secrets.compare_digest(username, self.username)
        password_ok = secrets.compare_digest(password, self.password)
        return bool(separator) and user_ok and password_ok

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        if (scope.get("method"), route_path(scope)) in self.exempt or \
                self.authorized(Headers(scope=scope).get("authorization")):
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await error_response(scope, 401, "authentication required",
                             headers={"WWW-Authenticate": self.challenge})(scope, receive, send)


class PathGuardMiddleware:
    """Refuses paths with '.' or '..' segments, also when percent-encoded (once or twice), with 400."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and unsafe_path(scope):
            await error_response(scope, 400, "invalid path: '.' and '..' segments are not allowed")(
                scope, receive, send)
            return
        await self.app(scope, receive, send)


class CSRFMiddleware:
    """Cross-site request forgery guard for POST, PUT, PATCH and DELETE.

    The request must carry the header ``X-VeloArch: 1`` (a cross-site page cannot add a custom header
    without a CORS preflight, which this server never grants) and, when it has an Origin header, that
    origin must be the request's own scheme://host[:port].
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") not in UNSAFE_METHODS:
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if headers.get(CSRF_HEADER) != "1":
            message = ("cross-site request refused: send the header 'X-VeloArch: 1' with POST, PUT, PATCH "
                       "and DELETE requests")
        elif "origin" in headers and not same_origin(headers["origin"], scope):
            message = "cross-site request refused: the Origin header does not match this server"
        else:
            await self.app(scope, receive, send)
            return
        await error_response(scope, 403, message)(scope, receive, send)


class RequestTooLarge(HTTPException):
    """The request body went over the upload limit while it was being read."""

    def __init__(self, limit_bytes: int) -> None:
        super().__init__(413, body_limit_message(limit_bytes))


def body_limit_message(limit_bytes: int) -> str:
    return f"the request is larger than the upload limit of {limit_bytes / 2 ** 20:g} MB"


class BodyLimitMiddleware:
    """Refuses request bodies over ``max_bytes`` with 413: at once when Content-Length says so, and while
    reading for streamed bodies (the read then raises RequestTooLarge, an HTTPException with status 413)."""

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = int(max_bytes)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = Headers(scope=scope).get("content-length")
        if declared is not None:
            try:
                too_large = int(declared) > self.max_bytes
            except ValueError:
                await error_response(scope, 400, "invalid Content-Length header")(scope, receive, send)
                return
            if too_large:
                await error_response(scope, 413, body_limit_message(self.max_bytes))(scope, receive, send)
                return
        received = 0
        started = False

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise RequestTooLarge(self.max_bytes)
            return message

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracking_send)
        except RequestTooLarge:
            if not started:
                await error_response(scope, 413, body_limit_message(self.max_bytes))(scope, receive, send)
