"""VeloArch settings: environment variables with safe defaults.

``Settings.from_env(**overrides)`` reads the ``VELOARCH_*`` variables below; keyword overrides (the CLI flags) win
over the environment, and overrides that are ``None`` are ignored. ``Settings(...)`` without ``from_env`` uses the
defaults only, which keeps tests independent of the caller's environment.

=============================  ==========================  ====================================================
variable                       default                     meaning
=============================  ==========================  ====================================================
VELOARCH_HOST                  127.0.0.1                   address to bind
VELOARCH_PORT                  5001                        port to bind
VELOARCH_DATA_DIR              <repo>/var                  runtime data (models, hand-overs, AIrchitec scenarios)
VELOARCH_AUTH_USER/_PASSWORD   (unset)                     both set: HTTP Basic auth on every route but health
VELOARCH_LOCK_PASSWORD         (unset)                     unlocks the locked parts (partner IPs, own model files)
VELOARCH_PARTNER_IPS           0                           1: partner IP cards take part in explorations again
VELOARCH_SESSIONS              1                           1: every visitor works in a fresh, private, temporary
                                                           workspace; 0: one shared workspace in the data folder
VELOARCH_SESSION_IDLE_MIN      30                          minutes without a request before a workspace is deleted
VELOARCH_MAX_SESSIONS          12                          workspaces at the same time (the oldest idle one goes)
VELOARCH_ALLOWED_HOSTS         localhost,127.0.0.1,::1     accepted Host headers; "*" turns the check off
VELOARCH_MAX_UPLOAD_MB         1024                        request body limit
VELOARCH_ANALYSIS_TIMEOUT      300                         seconds per worker task (load, analysis, export)
VELOARCH_MAX_WORKERS           2                           worker processes running at the same time
VELOARCH_MAX_INPUT_ELEMENTS    50000000                    largest product of an input shape
VELOARCH_ALLOW_CODE_UPLOAD     1                           0: uploaded .py class files are refused
VELOARCH_API_DOCS              1                           0: no interactive API docs
=============================  ==========================  ====================================================
"""
from __future__ import annotations

import math
import os
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any, Iterable

PACKAGE_DIR = Path(__file__).resolve().parent


def _find_repo_root() -> Path:
    """The source checkout that holds the package (a checkout or an editable install); for a package installed
    into site-packages, the working directory."""
    parent = PACKAGE_DIR.parent
    return Path.cwd().resolve() if parent.name in ("site-packages", "dist-packages") else parent


REPO_ROOT = _find_repo_root()
DEFAULT_ALLOWED_HOSTS = ("localhost", "127.0.0.1", "::1")
_WILDCARD_HOSTS = {"0.0.0.0", "::", ""}
_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}
_DATA_SUBDIRS = ("models", "handoffs", "studies", "tmp", "airchitec/scenarios", "airchitec/runs")

ENV_VARS = {
    "host": "VELOARCH_HOST",
    "port": "VELOARCH_PORT",
    "data_dir": "VELOARCH_DATA_DIR",
    "auth_user": "VELOARCH_AUTH_USER",
    "auth_password": "VELOARCH_AUTH_PASSWORD",
    "allowed_hosts": "VELOARCH_ALLOWED_HOSTS",
    "max_upload_mb": "VELOARCH_MAX_UPLOAD_MB",
    "analysis_timeout": "VELOARCH_ANALYSIS_TIMEOUT",
    "max_workers": "VELOARCH_MAX_WORKERS",
    "max_input_elements": "VELOARCH_MAX_INPUT_ELEMENTS",
    "allow_code_upload": "VELOARCH_ALLOW_CODE_UPLOAD",
    "api_docs": "VELOARCH_API_DOCS",
    "work_dir": "VELOARCH_WORK_DIR",
    "lock_password": "VELOARCH_LOCK_PASSWORD",
    "partner_ips": "VELOARCH_PARTNER_IPS",
    "sessions": "VELOARCH_SESSIONS",
    "session_idle_min": "VELOARCH_SESSION_IDLE_MIN",
    "max_sessions": "VELOARCH_MAX_SESSIONS",
}


@dataclass(frozen=True)
class Settings:
    """Validated server settings; paths are absolute and resolved."""

    host: str = "127.0.0.1"
    port: int = 5001
    data_dir: Path = REPO_ROOT / "var"
    auth_user: str | None = None
    auth_password: str | None = field(default=None, repr=False)
    allowed_hosts: tuple[str, ...] = ()            # empty: the defaults plus a specific bind address
    max_upload_mb: int = 1024
    analysis_timeout: float = 300.0
    max_workers: int = 2
    max_input_elements: int = 50_000_000
    allow_code_upload: bool = True
    api_docs: bool = True
    repo_root: Path = REPO_ROOT
    airchitec_dir: Path = REPO_ROOT / "external" / "airchitec"
    work_dir: Path | None = None                   # scratch space for worker tasks and uploads; default <data>/tmp
    lock_password: str | None = field(default=None, repr=False)
    partner_ips: bool = False
    sessions: bool = False                         # Settings() keeps one workspace (tests); from_env turns it on
    session_idle_min: int = 30
    max_sessions: int = 12

    def __post_init__(self) -> None:
        set_ = object.__setattr__
        host = _text(self.host, "host") or "127.0.0.1"
        set_(self, "host", host)
        set_(self, "port", _integer(self.port, "port", 0, 65535))
        set_(self, "data_dir", _path(self.data_dir, "data_dir"))
        set_(self, "auth_user", _text(self.auth_user, "auth_user") or None)
        set_(self, "auth_password", self.auth_password or None)
        if bool(self.auth_user) != bool(self.auth_password):
            raise ValueError("set both VELOARCH_AUTH_USER and VELOARCH_AUTH_PASSWORD to turn on HTTP Basic "
                             "authentication; only one of them is set")
        set_(self, "allowed_hosts", _hosts(self.allowed_hosts, host))
        set_(self, "max_upload_mb", _integer(self.max_upload_mb, "max_upload_mb", 1))
        set_(self, "analysis_timeout", _seconds(self.analysis_timeout, "analysis_timeout"))
        set_(self, "max_workers", _integer(self.max_workers, "max_workers", 1))
        set_(self, "max_input_elements", _integer(self.max_input_elements, "max_input_elements", 1))
        set_(self, "allow_code_upload", _flag(self.allow_code_upload, "allow_code_upload"))
        set_(self, "api_docs", _flag(self.api_docs, "api_docs"))
        set_(self, "repo_root", _path(self.repo_root, "repo_root"))
        set_(self, "airchitec_dir", _path(self.airchitec_dir, "airchitec_dir"))
        set_(self, "work_dir", _path(self.work_dir, "work_dir") if self.work_dir else None)
        set_(self, "lock_password", self.lock_password or None)
        set_(self, "partner_ips", _flag(self.partner_ips, "partner_ips"))
        set_(self, "sessions", _flag(self.sessions, "sessions"))
        set_(self, "session_idle_min", _integer(self.session_idle_min, "session_idle_min", 1))
        set_(self, "max_sessions", _integer(self.max_sessions, "max_sessions", 1))

    @classmethod
    def from_env(cls, **overrides: Any) -> Settings:
        """Settings from the ``VELOARCH_*`` environment variables; non-None keyword overrides win."""
        known = {f.name for f in fields(cls)}
        unknown = sorted(set(overrides) - known)
        if unknown:
            raise TypeError(f"unknown setting(s): {', '.join(unknown)}")
        values: dict[str, Any] = {name: os.environ[var] for name, var in ENV_VARS.items() if var in os.environ}
        values.update({name: value for name, value in overrides.items() if value is not None})
        repo_root = Path(values.get("repo_root", REPO_ROOT))
        values.setdefault("data_dir", repo_root / "var")
        values.setdefault("airchitec_dir", repo_root / "external" / "airchitec")
        values.setdefault("sessions", True)
        return cls(**values)

    @property
    def auth_enabled(self) -> bool:
        """True when HTTP Basic authentication is on (user and password both set)."""
        return bool(self.auth_user and self.auth_password)

    @property
    def local_only(self) -> bool:
        """True when the server answers only loopback host names (a single user on their own machine)."""
        return all(h in DEFAULT_ALLOWED_HOSTS for h in self.allowed_hosts)

    @property
    def lock_enabled(self) -> bool:
        """True when some parts are locked: always on a reachable server, on a local one only with a password."""
        return bool(self.lock_password) or not self.local_only

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def tmp_dir(self) -> Path:
        """Scratch folder for the worker's task files and staged uploads (each task cleans its own sub-folder).
        VELOARCH_WORK_DIR moves it off the data folder, e.g. to fast local disk when /data is a network mount."""
        return self.work_dir or self.data_dir / "tmp"

    def ensure_data_dirs(self) -> Path:
        """Create the data folder and its standard sub-folders (idempotent) and return the data folder."""
        for sub in _DATA_SUBDIRS:
            (self.data_dir / sub).mkdir(parents=True, exist_ok=True)
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        return self.data_dir


def _label(name: str) -> str:
    return f"{name} ({ENV_VARS[name]})" if name in ENV_VARS else name


def _text(value: Any, name: str) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError(f"{_label(name)} must be text, got {value!r}")
    return value.strip()


def _integer(value: Any, name: str, minimum: int, maximum: int | None = None) -> int:
    number: int | None = None
    if isinstance(value, int) and not isinstance(value, bool):
        number = value
    elif isinstance(value, float) and value.is_integer():
        number = int(value)
    elif isinstance(value, str):
        try:
            number = int(value.strip())
        except ValueError:
            number = None
    if number is None or number < minimum or (maximum is not None and number > maximum):
        bound = f"from {minimum} to {maximum}" if maximum is not None else f"of at least {minimum}"
        raise ValueError(f"{_label(name)} must be a whole number {bound}, got {value!r}")
    return number


def _seconds(value: Any, name: str) -> float:
    try:
        if isinstance(value, bool):
            raise ValueError
        number = float(value.strip()) if isinstance(value, str) else float(value)
    except (TypeError, ValueError):
        number = math.nan
    if not math.isfinite(number) or number <= 0:
        raise ValueError(f"{_label(name)} must be a number of seconds greater than 0, got {value!r}")
    return number


def _flag(value: Any, name: str) -> bool:
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in _TRUE:
        return True
    if text in _FALSE:
        return False
    raise ValueError(f"{_label(name)} must be 1 or 0 (true/false, yes/no, on/off), got {value!r}")


def _path(value: Any, name: str) -> Path:
    if not isinstance(value, (str, os.PathLike)) or not str(value).strip():
        raise ValueError(f"{_label(name)} must be a folder path, got {value!r}")
    return Path(str(value).strip()).expanduser().resolve()


def _hosts(value: Any, bind_host: str) -> tuple[str, ...]:
    """Accepted Host header names: a comma list or an iterable; '*' alone disables the check."""
    items: Iterable[Any] = value.split(",") if isinstance(value, str) else (value or ())
    hosts = tuple(dict.fromkeys(str(item).strip().lower() for item in items if str(item).strip()))
    if "*" in hosts:
        return ("*",)
    if hosts:
        return hosts
    bind = bind_host.lower()
    return DEFAULT_ALLOWED_HOSTS + (() if bind in _WILDCARD_HOSTS or bind in DEFAULT_ALLOWED_HOSTS else (bind,))
