"""The AIrchitec hand-over: ONNX export, handoff.json, refusals, and AIrchitec's own reader on every sample."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import onnx
import pytest
import torch
import torch.nn as nn
from onnx.reference import ReferenceEvaluator

from veloarch import __version__
from veloarch.analysis import analyze_model
from veloarch.handoff import (FORMAT, HANDOFF_NAME, ONNX_NAME, HandoffError, default_workload_id, export_handoff,
                              handoff_blockers, sha256_file)
from veloarch.samples import SAMPLES, Sample

REQUIRED = {"format", "format_version", "model_id", "model_name", "task_type", "source_file", "onnx_file",
            "input_shape", "precision", "veloarch", "totals", "partial_analysis"}
SOURCE = {"name": "model.pt", "sha256": "ab" * 32}


class Tiny(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.conv = nn.Conv2d(3, 4, 3, padding=1)
        self.fc = nn.Linear(4 * 8 * 8, 5)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.fc(torch.relu(self.conv(x)).flatten(1))


TINY_SHAPE = [1, 3, 8, 8]


def export(model: nn.Module, analysis: dict, folder: Path, **changes: Any) -> dict:
    options: dict[str, Any] = {"workload_id": "wl_va_tiny_1x3x8x8", "model_name": "Tiny", "task_type": "classification",
                               "input_shape": TINY_SHAPE, "source_file": SOURCE, "precision": analysis["precision"]}
    options.update(changes)
    return export_handoff(model, analysis, folder, **options)


@pytest.fixture(scope="module")
def tiny() -> tuple[nn.Module, dict]:
    model = Tiny().eval()
    return model, analyze_model(model, TINY_SHAPE)


# ----------------------------------------------------------------------------------------------------- workload ids
@pytest.mark.parametrize("name, shape, expected", [
    ("ResNet-18", [1, 3, 224, 224], "wl_va_resnet_18_1x3x224x224"),
    ("My  Model (v2)", [2, 4, 100], "wl_va_my_model_v2_2x4x100"),
    ("μοντέλο", [1, 3, 32, 32], "wl_va_model_1x3x32x32"),
])
def test_default_workload_id(name: str, shape: list[int], expected: str):
    assert default_workload_id(name, shape) == expected


def test_default_workload_id_is_at_most_64_characters():
    wid = default_workload_id("a very long model name " * 10, [1, 3, 1024, 1024])
    assert len(wid) <= 64 and wid.endswith("_1x3x1024x1024")
    assert re.fullmatch(r"wl_va_[a-z0-9_]+_1x3x1024x1024", wid) and "__" not in wid


# ----------------------------------------------------------------------------------------------------- every sample
@pytest.mark.parametrize("sample", SAMPLES, ids=lambda s: s.id)
def test_every_sample_hands_over_and_airchitec_accepts_it(sample: Sample, sample_model, import_handoff,
                                                          tmp_path: Path):
    model, analysis = sample_model(sample.id)
    weights, _ = sample.paths()
    wid = default_workload_id(sample.name, sample.input_shape)
    result = export_handoff(model, analysis, tmp_path / wid, workload_id=wid, model_name=sample.name,
                            task_type=sample.task_type, input_shape=list(sample.input_shape),
                            source_file={"name": weights.name, "sha256": sha256_file(weights)},
                            precision=analysis["precision"])
    folder = Path(result["folder"])
    document = json.loads((folder / HANDOFF_NAME).read_text("utf-8"))
    assert document == result["handoff"] and set(document) == REQUIRED
    assert (document["format"], document["format_version"], document["model_id"]) == (FORMAT, "1.0", wid)
    assert document["task_type"] == sample.task_type
    assert document["onnx_file"] == {"name": ONNX_NAME, "sha256": sha256_file(folder / ONNX_NAME)}
    assert result["files"]["onnx"]["size"] == (folder / ONNX_NAME).stat().st_size
    assert document["veloarch"]["version"] == __version__
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d", document["veloarch"]["run_at"])
    assert document["totals"] == {"ops": analysis["counted"]["ops"], "memory_bytes": analysis["memory_bytes"],
                                  "ops_per_mac": 2, "counted_layers": analysis["counted"]["layer_types"]}
    assert document["partial_analysis"] is False
    assert result["export"]["exporter"] == "torchscript" and result["export"]["opset"] == 17
    assert sorted(p.name for p in folder.iterdir()) == [HANDOFF_NAME, ONNX_NAME]

    workload, report = import_handoff(folder)
    assert workload.id == wid and workload.batch == sample.input_shape[0]
    assert report.check.ratio == pytest.approx(1.0)   # AIrchitec counts the same convolutions and Linear layers
    assert next(model.parameters()).dtype == (torch.float16 if sample.id == "yolov8n" else torch.float32)


def test_optional_fields_and_their_checks(tiny, tmp_path: Path, import_handoff):
    model, analysis = tiny
    result = export(model, analysis, tmp_path / "h", use_case="UC_TEST",
                    rate_per_s={"value": 20, "basis": "use-case owner, requirements sheet"},
                    deadline_ms={"value": 50.0, "basis": "use-case owner, requirements sheet"},
                    precision={"value": "int8", "basis": "deployment precision named by the model owner"})
    document = result["handoff"]
    assert set(document) == REQUIRED | {"rate_per_s", "deadline_ms", "use_case"}
    workload, report = import_handoff(result["folder"])
    assert workload.rate.value == 20 and workload.deadline.value == 50.0
    assert all(layer.precision.value == "int8" for layer in workload.layers)
    assert report.check.ratio == pytest.approx(1.0)


def test_personal_data_and_folders_are_removed_from_copied_texts(tiny, tmp_path: Path, import_handoff):
    model, analysis = tiny
    result = export(model, analysis, tmp_path / "h", model_name="net by someone@example.org",
                    source_file={"name": "C:\\Users\\someone\\models\\net@v1.5.pt", "sha256": "AB" * 32})
    document = result["handoff"]
    assert document["model_name"] == "net by someone at example.org"
    assert document["source_file"] == {"name": "net at v1.5.pt", "sha256": "ab" * 32}
    assert len(result["notes"]) == 2 and "e-mail" in result["notes"][0]
    import_handoff(result["folder"])                  # AIrchitec's personal-data check passes


def test_re_export_replaces_the_package(tiny, tmp_path: Path):
    model, analysis = tiny
    folder = tmp_path / "h"
    folder.mkdir()
    (folder / (ONNX_NAME + ".data")).write_bytes(b"stale weights of an older export")
    first = export(model, analysis, folder)
    second = export(model, analysis, folder, model_name="Tiny 2")
    assert second["handoff"]["model_name"] == "Tiny 2"
    assert sorted(p.name for p in folder.iterdir()) == [HANDOFF_NAME, ONNX_NAME]
    assert first["files"]["onnx"]["sha256"] == second["files"]["onnx"]["sha256"]


def test_shape_arithmetic_is_folded_into_constants(tmp_path: Path, import_handoff):
    class Halves(nn.Module):           # chunk() exports as Shape -> Div -> Slice, which shape inference cannot follow
        def __init__(self) -> None:
            super().__init__()
            self.conv = nn.Conv2d(3, 8, 1)
            self.out = nn.Conv2d(4, 4, 3, padding=1)

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            a, b = self.conv(x).chunk(2, 1)
            return self.out(a) + b

    model = Halves().eval()
    analysis = analyze_model(model, TINY_SHAPE)
    result = export(model, analysis, tmp_path / "h", workload_id="wl_va_halves_1x3x8x8")
    assert any("shape computation" in note for note in result["notes"])
    graph = onnx.load(str(Path(result["folder"]) / ONNX_NAME))
    onnx.checker.check_model(graph)
    assert not any(node.op_type in ("Shape", "Div") for node in graph.graph.node)
    x = torch.randn(TINY_SHAPE)
    (folded_output,) = ReferenceEvaluator(graph).run(None, {"input": x.numpy()})
    with torch.no_grad():
        assert torch.allclose(torch.from_numpy(folded_output), model(x), atol=1e-5)   # same function
    workload, report = import_handoff(result["folder"])
    assert report.check.ratio == pytest.approx(1.0)


# ----------------------------------------------------------------------------------------------------- refusals
def test_three_d_convolutions_are_refused_before_anything_is_written(tmp_path: Path):
    model = nn.Sequential(nn.Conv3d(1, 4, 3), nn.Flatten(), nn.Linear(4 * 4 * 4 * 4, 2)).eval()
    analysis = analyze_model(model, [1, 1, 6, 6, 6])
    assert analysis["has_conv3d"] and analysis["counted"]["layer_types"] == ["Linear"]
    folder = tmp_path / "h"
    with pytest.raises(HandoffError, match="does not import 3-D convolutions"):
        export(model, analysis, folder, input_shape=[1, 1, 6, 6, 6])
    assert not folder.exists()


def test_blockers_for_the_ui():
    assert handoff_blockers({"kind": "manual", "operations": 1e9}) == [
        "A model entered by hand has no network to export: attaching a model to a use case needs an analysed model "
        "file."]
    nothing = handoff_blockers({"counted": {"ops": 0.0, "layer_types": []}, "partial_analysis": False})
    assert len(nothing) == 1 and "nothing VeloArch counts can be cross-checked" in nothing[0]
    partial = handoff_blockers({"counted": {"ops": 0.0, "layer_types": ["Conv2d"]}, "partial_analysis": True})
    assert len(partial) == 1 and "partial" in partial[0]
    assert handoff_blockers({"counted": {"ops": 5.0, "layer_types": ["Conv2d"]}, "partial_analysis": True}) == []


@pytest.mark.parametrize("changes, message", [
    ({"workload_id": "../escape"}, "workload id"),
    ({"workload_id": "wl va"}, "workload id"),
    ({"workload_id": "w" * 129}, "workload id"),
    ({"model_name": "   "}, "needs a name"),
    ({"input_shape": [8]}, "at least two"),
    ({"input_shape": [2, 3, 8, 8]}, "the analysis used the input shape"),
    ({"use_case": "uc-5"}, "not a use-case id"),
    ({"precision": {"value": "fp12", "basis": "x"}}, "precision must be one of"),
    ({"precision": {"value": "fp32", "basis": " "}}, "precision needs a basis"),
    ({"rate_per_s": {"value": 0, "basis": "x"}}, "rate .1/s. must be a number greater than 0"),
    ({"deadline_ms": {"value": 10}}, "deadline .ms. needs a basis"),
    ({"source_file": {"name": "m.pt", "sha256": "xyz"}}, "SHA-256"),
    ({"source_file": {"name": "..", "sha256": "ab" * 32}}, "needs a file name"),
])
def test_invalid_hand_over_requests(tiny, tmp_path: Path, changes: dict, message: str):
    model, analysis = tiny
    folder = tmp_path / "h"
    with pytest.raises(HandoffError, match=message):
        export(model, analysis, folder, **changes)
    assert not folder.exists()


def test_a_model_that_cannot_be_exported(tiny, tmp_path: Path):
    class Unexportable(nn.Module):
        def forward(self, x: torch.Tensor) -> torch.Tensor:
            raise RuntimeError("no export for you")

    _, analysis = tiny
    folder = tmp_path / "h"
    with pytest.raises(HandoffError, match="could not be exported to ONNX.*no export for you"):
        export(Unexportable(), analysis, folder)
    assert list(folder.iterdir()) == []
