"""The roofline model (pure Python): units, presets, result rows, edge cases and the VeloArch 1.x helpers."""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys

import pytest

from veloarch.config import PACKAGE_DIR
from veloarch.roofline import (GTX1060_ENERGY_PER_OP, GTX1060_TDP_W, PRESETS, Architecture, PowerModel, Workload,
                               architecture_from_config, evaluate, legacy_evaluate_response, normalize_task_type,
                               preset_architectures, presets_by_key)

RESNET18_OPS = 3_628_146_688           # torchvision ResNet-18 at 1x3x224x224 (test_analysis.py checks the count)
RESNET18_BYTES = 57_256_608
ROW_FIELDS = {
    "model_id", "workload", "task_type", "architecture_id", "architecture", "latency_s", "latency_ms",
    "compute_time_ms", "memory_time_ms", "latency_layerwise_ms", "throughput_ops", "peak_compute_ops", "peak_compute",
    "attainable_ops", "hw_utilization", "bound_ratio", "bottleneck", "arithmetic_intensity", "ridge_point",
    "energy_j", "energy_mj", "avg_power_w", "ops", "memory_bytes", "memory_mb", "partial_analysis",
}
VPU = Architecture.from_preset("VPU")


def row(ops: float, traffic: float, arch: Architecture = VPU, **workload: object) -> dict:
    return evaluate([Workload("w", ops, traffic, **workload)], [arch])[0]


def test_pure_modules_do_not_import_torch():
    code = ("import sys, veloarch.roofline, veloarch.config, veloarch.samples, veloarch.handoff, veloarch.worker, "
            "veloarch.cli; print('torch' in sys.modules)")
    env = {**os.environ, "PYTHONPATH": str(PACKAGE_DIR.parent)}
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, check=True)
    assert done.stdout.strip() == "False"


# ----------------------------------------------------------------------------------------------------- units, presets
@pytest.mark.parametrize("arch", preset_architectures(), ids=lambda a: a.id)
def test_peak_is_two_flops_per_mac_unit_and_cycle(arch: Architecture):
    assert arch.peak_compute == 2 * arch.parallel_units * arch.frequency
    assert arch.ridge_point == pytest.approx(arch.peak_compute / arch.memory_bandwidth, rel=1e-15)
    assert arch.kind == "preset" and arch.description and arch.notes
    assert arch.source in ("illustrative", "public specifications")


def test_preset_catalogue():
    assert list(PRESETS) == ["VPU", "NPU", "VPU_DVFS", "GTX1060"]
    vpu, npu, dvfs, gtx = preset_architectures()
    assert (vpu.parallel_units, vpu.frequency, vpu.memory_bandwidth) == (256, 1e9, 50e9)
    assert (vpu.energy_per_op, vpu.energy_per_byte) == (2.0e-12, 5.0e-12)
    assert (npu.parallel_units, npu.memory_bandwidth, npu.energy_per_op) == (1024, 100e9, 1.0e-12)
    assert (dvfs.name, dvfs.frequency, dvfs.energy_per_op) == ("VPU+DVFS", 0.7e9, 0.98e-12)
    assert (gtx.name, gtx.parallel_units, gtx.frequency, gtx.memory_bandwidth) == ("GTX 1060", 1280, 1.708e9, 192e9)
    assert gtx.peak_compute == pytest.approx(4.37248e12)
    assert vpu.peak_compute == 512e9 and vpu.ridge_point == pytest.approx(10.24)


def test_gtx1060_energy_per_flop_leaves_the_memory_power_inside_the_tdp():
    expected = (120 - 192e9 * 35e-12) / (2 * 1280 * 1.708e9)
    assert GTX1060_ENERGY_PER_OP == pytest.approx(expected, rel=1e-15)
    assert GTX1060_ENERGY_PER_OP == pytest.approx(2.5907e-11, rel=1e-4)
    assert Architecture.from_preset("GTX1060").energy_per_op == GTX1060_ENERGY_PER_OP


def test_gtx1060_average_power_stays_within_the_tdp_at_every_intensity():
    gtx = Architecture.from_preset("GTX1060")
    traffic = 1e8
    powers = []
    for step in range(601):                       # arithmetic intensity 0.01 ... 1e4 FLOP/B
        intensity = 10 ** (-2 + step / 100)
        powers.append(row(intensity * traffic, traffic, gtx)["avg_power_w"])
    assert max(powers) <= GTX1060_TDP_W * (1 + 1e-12)
    at_ridge = row(gtx.ridge_point * traffic, traffic, gtx)["avg_power_w"]
    assert at_ridge == pytest.approx(GTX1060_TDP_W, rel=1e-9)   # the bound is reached exactly at the ridge


def test_dvfs_scales_clock_and_energy_per_flop_quadratically():
    scaled = PowerModel.apply_dvfs(VPU, 0.7)
    preset = Architecture.from_preset("VPU_DVFS")
    assert scaled.frequency == pytest.approx(preset.frequency)
    assert scaled.energy_per_op == pytest.approx(preset.energy_per_op)
    assert (scaled.memory_bandwidth, scaled.energy_per_byte) == (VPU.memory_bandwidth, VPU.energy_per_byte)
    with pytest.raises(ValueError):
        PowerModel.apply_dvfs(VPU, 0)


# ----------------------------------------------------------------------------------------------------- rows
def test_resnet18_on_the_presets():
    rows = {r["architecture_id"]: r for r in evaluate([Workload("ResNet-18", RESNET18_OPS, RESNET18_BYTES)],
                                                      preset_architectures())}
    vpu = rows["VPU"]
    assert vpu["latency_ms"] == pytest.approx(RESNET18_OPS / 512e9 * 1e3)
    assert vpu["latency_ms"] == pytest.approx(7.0862, rel=1e-4)
    assert vpu["bottleneck"] == "compute" and vpu["hw_utilization"] == 1.0
    assert vpu["energy_mj"] == pytest.approx((RESNET18_OPS * 2e-12 + RESNET18_BYTES * 5e-12) * 1e3)
    assert rows["NPU"]["latency_ms"] == pytest.approx(RESNET18_OPS / 2.048e12 * 1e3)
    gtx = rows["GTX1060"]
    assert gtx["latency_ms"] == pytest.approx(0.82977, rel=1e-4)
    assert gtx["avg_power_w"] < GTX1060_TDP_W
    assert gtx["throughput_ops"] == pytest.approx(gtx["attainable_ops"])


def test_rows_have_every_field_and_are_json_safe():
    workloads = [Workload("a", RESNET18_OPS, RESNET18_BYTES, model_id="m_1"), Workload("b", 0, 0),
                 Workload("c", 1e9, 0), Workload("d", 0, 1e6)]
    rows = evaluate(workloads, preset_architectures())
    assert len(rows) == 16
    assert [r["workload"] for r in rows[:4]] == ["a"] * 4                       # workload-major order
    for r in rows:
        assert set(r) == ROW_FIELDS
    json.dumps(rows, allow_nan=False)
    assert rows[0]["model_id"] == "m_1" and rows[0]["architecture"] == "VPU"


def test_zero_work_has_zero_latency_and_an_unknown_bottleneck():
    r = row(0, 0)
    assert (r["latency_s"], r["bottleneck"], r["partial_analysis"]) == (0.0, "unknown", True)
    for key in ("throughput_ops", "avg_power_w", "arithmetic_intensity", "attainable_ops", "hw_utilization",
                "bound_ratio"):
        assert r[key] is None, key


def test_no_memory_traffic_is_compute_bound():
    r = row(1e9, 0)
    assert r["bottleneck"] == "compute" and r["hw_utilization"] == 1.0
    assert r["attainable_ops"] == VPU.peak_compute
    assert r["arithmetic_intensity"] is None and r["bound_ratio"] is None   # infinite: not representable in JSON
    assert r["latency_s"] == pytest.approx(1e9 / VPU.peak_compute)


def test_no_flops_is_memory_bound():
    r = row(0, 1e6)
    assert r["bottleneck"] == "memory"
    assert r["arithmetic_intensity"] == 0 and r["hw_utilization"] == 0 and r["throughput_ops"] == 0
    assert r["latency_s"] == pytest.approx(1e6 / VPU.memory_bandwidth)


def test_bottleneck_around_the_ridge_point():
    traffic = 1e8
    at_ridge = row(VPU.ridge_point * traffic, traffic)
    assert at_ridge["bottleneck"] == "compute" and at_ridge["hw_utilization"] == pytest.approx(1.0)
    assert at_ridge["compute_time_ms"] == pytest.approx(at_ridge["memory_time_ms"])
    below = row(VPU.ridge_point / 4 * traffic, traffic)
    assert below["bottleneck"] == "memory"
    assert below["hw_utilization"] == pytest.approx(0.25) and below["bound_ratio"] == pytest.approx(0.25)
    assert below["latency_ms"] == below["memory_time_ms"]
    above = row(VPU.ridge_point * 4 * traffic, traffic)
    assert above["bottleneck"] == "compute" and above["bound_ratio"] == pytest.approx(4.0)


def test_layer_by_layer_latency():
    assert row(1e9, 1e6)["latency_layerwise_ms"] is None                    # no layers: not computed
    layers = [{"ops": 512e6, "input_bytes": 1e6, "weight_bytes": 2e6, "output_bytes": 1e6},   # 1 ms compute
              {"ops": 5.12e6, "input_bytes": 10e6, "weight_bytes": 30e6, "output_bytes": 10e6}]  # 1 ms memory
    r = row(512e6 + 5.12e6 + 51.2e6, 14e6, layers=layers)                    # 0.1 ms of FLOPs without a layer
    assert r["latency_layerwise_ms"] == pytest.approx(1.0 + 1.0 + 0.1)
    assert r["latency_ms"] == pytest.approx((512e6 + 5.12e6 + 51.2e6) / 512e9 * 1e3)
    # the per-layer sum never undercuts the whole-model (ideal) latency
    light = [{"ops": 1.0, "input_bytes": 0, "weight_bytes": 0, "output_bytes": 0}]
    r = row(1.0, 50e6, layers=light)
    assert r["latency_layerwise_ms"] == pytest.approx(r["latency_ms"])


def test_partial_flag_of_a_workload_reaches_its_rows():
    assert row(1e9, 1e6, partial_analysis=True)["partial_analysis"] is True
    assert row(1e9, 1e6)["partial_analysis"] is False


# ----------------------------------------------------------------------------------------------------- validation
def test_architecture_round_trip():
    custom = Architecture.from_dict({"name": "  My NPU ", "parallel_units": "4096", "frequency": 8e8,
                                     "memory_bandwidth": 68e9, "energy_per_op": 0.5e-12, "energy_per_byte": 4e-12,
                                     "peak_compute": 123, "ridge_point": 1})              # derived keys ignored
    assert (custom.id, custom.name, custom.kind, custom.source) == ("my-npu", "My NPU", "custom", "user")
    data = custom.to_dict()
    assert data["peak_compute"] == 2 * 4096 * 8e8
    assert Architecture.from_dict(data) == custom
    assert set(data) == {"id", "name", "kind", "parallel_units", "frequency", "memory_bandwidth", "energy_per_op",
                         "energy_per_byte", "peak_compute", "ridge_point", "description", "notes", "source"}


BASE = {"name": "X", "parallel_units": 64, "frequency": 1e9, "memory_bandwidth": 1e9, "energy_per_op": 1e-12,
        "energy_per_byte": 1e-12}


@pytest.mark.parametrize("change, message", [
    ({"parallel_units": 0}, "MAC units"),
    ({"frequency": -1}, "clock frequency"),
    ({"memory_bandwidth": float("inf")}, "memory bandwidth"),
    ({"energy_per_op": -1e-12}, "energy per FLOP"),
    ({"energy_per_byte": float("nan")}, "energy per byte"),
    ({"parallel_units": True}, "MAC units"),
    ({"frequency": "fast"}, "clock frequency"),
    ({"name": ""}, "missing name"),
    ({"name": "x" * 65}, "1 to 64 characters"),
    ({"memory_bandwidth": None}, "missing memory_bandwidth"),
])
def test_architecture_validation_messages(change: dict, message: str):
    with pytest.raises(ValueError, match=message):
        Architecture.from_dict({**BASE, **change})


def test_unknown_preset_lists_the_presets():
    with pytest.raises(ValueError, match="VPU, NPU, VPU_DVFS, GTX1060"):
        Architecture.from_preset("RTX9090")


@pytest.mark.parametrize("ops, traffic", [(-1, 0), (float("nan"), 0), (0, float("inf")), ("x", 0), (True, 0)])
def test_workload_validation(ops: object, traffic: object):
    with pytest.raises(ValueError):
        Workload("w", ops, traffic)


@pytest.mark.parametrize("value, expected", [
    ("classification", "classification"), ("Segmentation", "segmentation"), ("detection", "object_detection"),
    ("object_detection", "object_detection"), ("custom", "other"), ("", "other"), (None, "other"),
])
def test_task_types_map_to_the_handoff_contract(value: object, expected: str):
    assert normalize_task_type(value) == expected


def test_workload_from_a_model_record():
    record = {"id": "m_0123456789", "name": "net", "task_type": "classification", "operations": 2e9,
              "memory_bytes": 1e7, "input_bytes": 6e5, "partial_analysis": True,
              "layers": [{"ops": 2e9, "input_bytes": 6e5, "weight_bytes": 1e6, "output_bytes": 1e6}]}
    workload = Workload.from_model(record)
    assert (workload.model_id, workload.name, workload.partial_analysis) == ("m_0123456789", "net", True)
    assert evaluate([workload], [VPU])[0]["latency_layerwise_ms"] is not None


# ----------------------------------------------------------------------------------------------------- VeloArch 1.x
def test_legacy_presets_and_architecture_configs():
    presets = presets_by_key()
    assert list(presets) == list(PRESETS)
    legacy_fields = {"name", "parallel_units", "frequency", "energy_per_op", "energy_per_byte", "memory_bandwidth",
                     "peak_compute", "ridge_point"}
    assert all(legacy_fields <= set(entry) for entry in presets.values())
    assert architecture_from_config({"preset": "GTX1060"}).name == "GTX 1060"
    custom = architecture_from_config({**BASE, "name": "Mine"})
    assert custom.peak_compute == 2 * 64 * 1e9
    with pytest.raises(ValueError):
        architecture_from_config({"preset": "nope"})
    with pytest.raises(ValueError):
        architecture_from_config(["not", "a", "dict"])          # type: ignore[arg-type]


def test_legacy_evaluate_response_shape():
    workloads = [Workload("ResNet-18", RESNET18_OPS, RESNET18_BYTES, task_type="classification"),
                 Workload("empty", 0, 0, task_type="custom")]
    archs = [Architecture.from_preset("NPU"), architecture_from_config({**BASE, "name": "Mine"})]
    response = legacy_evaluate_response(workloads, archs)
    assert set(response) == {"results", "workloads", "architectures"}
    assert len(response["results"]) == 4 and response["results"][1]["architecture"] == "Mine"
    assert {"name", "task_type", "operations", "memory_bytes", "memory_mb", "arithmetic_intensity",
            "is_zero"} <= set(response["workloads"][0])
    assert response["workloads"][1]["is_zero"] is True and response["workloads"][1]["arithmetic_intensity"] is None
    assert response["results"][2]["partial_analysis"] is True                 # the 1.x meaning: zero totals
    assert math.isclose(response["workloads"][0]["memory_mb"], RESNET18_BYTES / 1e6)
    json.dumps(response, allow_nan=False)
