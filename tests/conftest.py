"""Shared fixtures of VeloArch's test suite (the server tests keep theirs in server_fixtures.py)."""
from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any, Callable

import pytest

from veloarch.config import REPO_ROOT, Settings
from veloarch.samples import find_sample

AIRCHITEC_INSTALLED = importlib.util.find_spec("airchitec") is not None


@pytest.fixture(scope="session")
def repo_root() -> Path:
    return REPO_ROOT


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    """Default settings (the environment is not read) with a fresh data folder."""
    return Settings(data_dir=tmp_path / "var")


@pytest.fixture(scope="session")
def import_handoff() -> Callable[..., Any]:
    """AIrchitec's hand-over importer; the test is skipped when AIrchitec is not installed."""
    if not AIRCHITEC_INSTALLED:
        pytest.skip("AIrchitec is not installed (git submodule update --init; pip install -e external/airchitec)")
    from airchitec.veloarch_import import import_handoff as importer

    return importer


@pytest.fixture(scope="session")
def sample_model() -> Callable[[str], tuple[Any, dict]]:
    """``get(sample_id) -> (model, analysis)``, loaded and analysed once per session; skips unavailable samples.

    Sharing is safe: neither the analysis nor the export changes the model.
    """
    cache: dict[str, tuple[Any, dict]] = {}

    def get(sample_id: str) -> tuple[Any, dict]:
        if sample_id not in cache:
            sample = find_sample(sample_id)
            assert sample is not None, f"no sample {sample_id!r}"
            available, reason = sample.status()
            if not available:
                pytest.skip(reason)
            from veloarch.analysis import analyze_model, load_model

            weights, code = sample.paths()
            model, _, _ = load_model(weights, code)
            cache[sample_id] = (model, analyze_model(model, sample.input_shape))
        return cache[sample_id]

    return get
