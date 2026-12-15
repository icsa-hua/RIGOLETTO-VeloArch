"""Persistence of VeloArch's records under the data folder (VELOARCH_DATA_DIR).

Layout::

    <data>/models/<model_id>/model.json         the model record (with its layers)
    <data>/models/<model_id>/weights.<pt|pth>   uploaded weights (samples point at test_models/)
    <data>/models/<model_id>/model_code.py      uploaded class file (optional)
    <data>/handoffs/<workload_id>/              model.onnx, handoff.json, record.json
    <data>/studies/<study_id>.json              a study (one model taken to a recommendation)
    <data>/studies/<study_id>/package/          the study model's package (model.onnx, handoff.json)
    <data>/architectures.json                   custom architectures
    <data>/settings.json                        {"dse_profile": "full" | "test"}
    <data>/airchitec/scenarios/, .../runs/      AIrchitec's writable folders
    <data>/tmp/                                 worker and staging files (removed after use)

Every write is atomic (a temporary file in the same folder, then os.replace), so a crash never
leaves a truncated record. Ids are checked against strict patterns before they become paths.
"""
from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import secrets
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from veloarch.handoff import WORKLOAD_ID_MAX, WORKLOAD_ID_RE

log = logging.getLogger("veloarch.server")

MODEL_ID_RE = re.compile(r"m_[0-9a-f]{10}")
STUDY_ID_RE = re.compile(r"st-[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?-[0-9a-f]{4}")
TMP_MAX_AGE_S = 3600.0


class NotFound(LookupError):
    """A record that does not exist; the message is shown to the user (404)."""

    def __str__(self) -> str:                    # LookupError would quote the message
        return str(self.args[0]) if self.args else "not found"


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def atomic_write_json(path: Path, data: Any) -> None:
    atomic_write_text(path, json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + "\n")


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def install_dir(staging: Path, final: Path) -> Path:
    """Put the folder ``staging`` at ``final``, replacing an older ``final``. Works when the two are on different
    file systems (scratch on local disk, data on a network mount): the folder is first copied next to ``final``
    under a hidden name, then swapped in with renames inside one folder. ``staging`` is removed."""
    final.parent.mkdir(parents=True, exist_ok=True)
    landing = Path(tempfile.mkdtemp(prefix=f".{final.name}-new-", dir=final.parent))
    try:
        shutil.copytree(staging, landing, dirs_exist_ok=True)
        if final.exists():
            old = final.parent / f".{final.name}-old-{secrets.token_hex(4)}"
            os.replace(final, old)
            os.replace(landing, final)
            shutil.rmtree(old, ignore_errors=True)
        else:
            os.replace(landing, final)
    except BaseException:
        shutil.rmtree(landing, ignore_errors=True)
        raise
    shutil.rmtree(staging, ignore_errors=True)
    return final


class Store:
    """VeloArch's records on disk. Thread-safe: read-modify-write sequences hold ``lock``."""

    def __init__(self, data_dir: Path, tmp_dir: Path | None = None) -> None:
        self.root = Path(data_dir)
        self.models_dir = self.root / "models"
        self.handoffs_dir = self.root / "handoffs"
        self.studies_dir = self.root / "studies"
        self.tmp_dir = Path(tmp_dir) if tmp_dir else self.root / "tmp"   # scratch (VELOARCH_WORK_DIR)
        self.uploads_dir = self.tmp_dir / "uploads"                          # staged chunked uploads
        self.airchitec_scenarios_dir = self.root / "airchitec" / "scenarios"
        self.airchitec_runs_dir = self.root / "airchitec" / "runs"
        self.architectures_path = self.root / "architectures.json"
        self.settings_path = self.root / "settings.json"
        self.lock = threading.RLock()

    def ensure_layout(self) -> None:
        for d in (self.models_dir, self.handoffs_dir, self.studies_dir, self.tmp_dir, self.airchitec_scenarios_dir,
                  self.airchitec_runs_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.clean_tmp()

    # ------------------------------------------------------------------------------- models
    @staticmethod
    def new_model_id() -> str:
        return "m_" + secrets.token_hex(5)

    def model_dir(self, model_id: str) -> Path:
        if not isinstance(model_id, str) or not MODEL_ID_RE.fullmatch(model_id):
            raise NotFound(f"no model {model_id!r}")
        return self.models_dir / model_id

    def read_model(self, model_id: str) -> dict:
        path = self.model_dir(model_id) / "model.json"
        if not path.is_file():
            raise NotFound(f"no model {model_id!r}")
        return read_json(path)

    def write_model(self, record: dict) -> None:
        atomic_write_json(self.model_dir(record["id"]) / "model.json", record)

    def list_models(self) -> list[dict]:
        """Every model record, newest first (unreadable records are logged and skipped)."""
        return self._list(self.models_dir, "model.json")

    def delete_model(self, model_id: str) -> None:
        folder = self.model_dir(model_id)
        if not (folder / "model.json").is_file():
            raise NotFound(f"no model {model_id!r}")
        shutil.rmtree(folder)

    # ------------------------------------------------------------------------ architectures
    def read_architectures(self) -> list[dict]:
        if not self.architectures_path.is_file():
            return []
        data = read_json(self.architectures_path)
        return data if isinstance(data, list) else []

    def write_architectures(self, architectures: list[dict]) -> None:
        atomic_write_json(self.architectures_path, architectures)

    # ---------------------------------------------------------------------------- hand-overs
    def handoff_dir(self, workload_id: str) -> Path:
        if not isinstance(workload_id, str) or not WORKLOAD_ID_RE.fullmatch(workload_id) or \
                len(workload_id) > WORKLOAD_ID_MAX:
            raise NotFound(f"no hand-over {workload_id!r}")
        return self.handoffs_dir / workload_id

    def read_handoff(self, workload_id: str) -> dict:
        path = self.handoff_dir(workload_id) / "record.json"
        if not path.is_file():
            raise NotFound(f"no hand-over {workload_id!r}")
        return read_json(path)

    def write_handoff(self, record: dict) -> None:
        atomic_write_json(self.handoff_dir(record["id"]) / "record.json", record)

    def list_handoffs(self) -> list[dict]:
        """Every hand-over record, newest first."""
        return self._list(self.handoffs_dir, "record.json")

    def delete_handoff(self, workload_id: str) -> None:
        folder = self.handoff_dir(workload_id)
        if not folder.is_dir():
            raise NotFound(f"no hand-over {workload_id!r}")
        shutil.rmtree(folder)

    # ------------------------------------------------------------------------------- studies
    @staticmethod
    def new_study_id(name: str) -> str:
        """``st-<slug of the name, at most 24 characters>-<4 hex>``: also a valid AIrchitec scenario name."""
        slug = re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-")[:24].strip("-") or "study"
        return f"st-{slug}-{secrets.token_hex(2)}"

    def study_path(self, study_id: str) -> Path:
        if not isinstance(study_id, str) or not STUDY_ID_RE.fullmatch(study_id):
            raise NotFound(f"no study {study_id!r}")
        return self.studies_dir / f"{study_id}.json"

    def study_dir(self, study_id: str) -> Path:
        """The study's own folder (its model package); the record is next to it."""
        return self.study_path(study_id).with_suffix("")

    def read_study(self, study_id: str) -> dict:
        path = self.study_path(study_id)
        if not path.is_file():
            raise NotFound(f"no study {study_id!r}")
        return read_json(path)

    def write_study(self, record: dict) -> None:
        atomic_write_json(self.study_path(record["id"]), record)

    def list_studies(self) -> list[dict]:
        """Every study record (unreadable records are logged and skipped), in no particular order."""
        out: list[dict] = []
        if not self.studies_dir.is_dir():
            return out
        for path in self.studies_dir.glob("st-*.json"):
            if not STUDY_ID_RE.fullmatch(path.stem):
                continue
            try:
                out.append(read_json(path))
            except (OSError, ValueError) as err:
                log.warning("skipping unreadable study %s: %s", path, err)
        return out

    def delete_study(self, study_id: str) -> None:
        path = self.study_path(study_id)
        if not path.is_file():
            raise NotFound(f"no study {study_id!r}")
        shutil.rmtree(self.study_dir(study_id), ignore_errors=True)
        path.unlink()

    # ------------------------------------------------------------------------------ settings
    def read_settings(self) -> dict:
        if not self.settings_path.is_file():
            return {}
        try:
            data = read_json(self.settings_path)
        except (OSError, ValueError) as err:
            log.warning("ignoring unreadable %s: %s", self.settings_path, err)
            return {}
        return data if isinstance(data, dict) else {}

    def write_settings(self, settings: dict) -> None:
        atomic_write_json(self.settings_path, settings)

    # ------------------------------------------------------------------------- temporary files
    def make_tmp_dir(self, prefix: str) -> Path:
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(prefix=prefix, dir=self.tmp_dir))

    def clean_tmp(self, older_than_s: float = TMP_MAX_AGE_S) -> None:
        """Remove leftovers of interrupted runs (older than an hour: nothing still in use is that old)."""
        if not self.tmp_dir.is_dir():
            return
        cutoff = time.time() - older_than_s
        staged = list(self.uploads_dir.iterdir()) if self.uploads_dir.is_dir() else []
        for entry in [*staged, *(e for e in self.tmp_dir.iterdir() if e != self.uploads_dir)]:
            try:
                if entry.lstat().st_mtime >= cutoff:
                    continue
                if entry.is_dir() and not entry.is_symlink():
                    shutil.rmtree(entry, ignore_errors=True)
                else:
                    entry.unlink()
            except OSError as err:
                log.warning("could not remove %s: %s", entry, err)

    # -------------------------------------------------------------------------------- helpers
    @staticmethod
    def _list(folder: Path, name: str) -> list[dict]:
        out: list[dict] = []
        if not folder.is_dir():
            return out
        for path in folder.glob(f"*/{name}"):
            if path.parent.name.startswith("."):      # a folder being swapped in by install_dir
                continue
            try:
                out.append(read_json(path))
            except (OSError, ValueError) as err:
                log.warning("skipping unreadable record %s: %s", path, err)
        out.sort(key=lambda r: str(r.get("created_at", "")), reverse=True)
        return out
