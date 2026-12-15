"""VeloArch roofline model: hardware descriptions, workloads and their evaluation.

Pure Python (no torch), so the web server imports it directly. Conventions:

* operations are FLOPs; one multiply-accumulate (MAC) is 2 FLOPs;
* ``parallel_units`` counts MAC units, each finishing one MAC per cycle, so the peak compute is
  ``2 x parallel_units x frequency`` FLOP/s (for a GPU: its FP32 cores, each doing one FMA per cycle);
* ``energy_per_op`` is joules per FLOP and ``energy_per_byte`` joules per byte of DRAM traffic.

A workload is evaluated with the classic roofline (Williams et al., 2009) on its whole-model totals:
latency = max(FLOPs / peak, bytes / bandwidth), which assumes perfect overlap of compute and memory traffic. When
per-layer data is available, a layer-by-layer latency (each layer bounded on its own, no fusion) is given too.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, replace
from typing import Any, Iterable, Mapping, Sequence

OPS_PER_MAC = 2
TASK_TYPES = ("classification", "segmentation", "object_detection", "other")
NAME_MAX = 64

# GTX 1060 6 GB (Pascal GP106), public specifications.
GTX1060_CUDA_CORES = 1280               # 10 SMs x 128 FP32 cores, each one FMA (2 FLOPs) per cycle
GTX1060_BOOST_CLOCK_HZ = 1.708e9
GTX1060_MEMORY_BANDWIDTH = 192e9        # 8 Gbit/s GDDR5 on a 192-bit bus
GTX1060_ENERGY_PER_BYTE = 35.0e-12      # GDDR5 interface estimate
GTX1060_TDP_W = 120.0
# The board power left once memory streams at full bandwidth, spread over the peak FLOP rate: the average power
# of any workload then stays at or below the TDP (compute and memory power each reach their share only at the peak).
GTX1060_ENERGY_PER_OP = ((GTX1060_TDP_W - GTX1060_MEMORY_BANDWIDTH * GTX1060_ENERGY_PER_BYTE)
                         / (OPS_PER_MAC * GTX1060_CUDA_CORES * GTX1060_BOOST_CLOCK_HZ))

PRESETS: dict[str, dict[str, Any]] = {
    "VPU": {
        "name": "VPU",
        "parallel_units": 256,
        "frequency": 1.0e9,
        "memory_bandwidth": 50e9,
        "energy_per_op": 2.0e-12,
        "energy_per_byte": 5.0e-12,
        "description": "Generic embedded vector unit, 28 nm class, LPDDR4x (illustrative values)",
        "notes": "Illustrative 28 nm-class figures: 2 pJ per FLOP for the datapath, 5 pJ per byte and 50 GB/s for a "
                 "dual-channel LPDDR4x interface.",
        "source": "illustrative",
    },
    "NPU": {
        "name": "NPU",
        "parallel_units": 1024,
        "frequency": 1.0e9,
        "memory_bandwidth": 100e9,
        "energy_per_op": 1.0e-12,
        "energy_per_byte": 3.0e-12,
        "description": "Generic systolic-array NPU, LPDDR5 (illustrative values)",
        "notes": "Illustrative figures for a systolic array: 1 pJ per FLOP, 3 pJ per byte and 100 GB/s for a "
                 "dual-channel LPDDR5 interface.",
        "source": "illustrative",
    },
    "VPU_DVFS": {
        "name": "VPU+DVFS",
        "parallel_units": 256,
        "frequency": 0.7e9,
        "memory_bandwidth": 50e9,
        "energy_per_op": 0.98e-12,
        "energy_per_byte": 5.0e-12,
        "description": "The VPU at 0.7x clock; energy/op scaled by f^2 (V proportional to f, idealised)",
        "notes": "The VPU preset at 0.7x its clock with the voltage scaled in proportion: energy per FLOP x 0.7^2 "
                 "(2 pJ -> 0.98 pJ); memory bandwidth and energy per byte unchanged.",
        "source": "illustrative",
    },
    "GTX1060": {
        "name": "GTX 1060",
        "parallel_units": GTX1060_CUDA_CORES,
        "frequency": GTX1060_BOOST_CLOCK_HZ,
        "memory_bandwidth": GTX1060_MEMORY_BANDWIDTH,
        "energy_per_op": GTX1060_ENERGY_PER_OP,
        "energy_per_byte": GTX1060_ENERGY_PER_BYTE,
        "description": "NVIDIA GTX 1060 6 GB (Pascal GP106): 1280 CUDA cores, 1708 MHz boost, 192 GB/s GDDR5, "
                       "120 W TDP",
        "notes": "Cores, clock, bandwidth and TDP from NVIDIA's public specifications; 35 pJ per byte is a GDDR5 "
                 "estimate; energy per FLOP is the TDP left after memory power at full bandwidth, divided by the "
                 "peak, so the average power never exceeds the TDP.",
        "source": "public specifications",
    },
}

_FIELD_LABELS = {
    "parallel_units": "the number of MAC units (parallel_units)",
    "frequency": "the clock frequency (frequency, Hz)",
    "memory_bandwidth": "the memory bandwidth (memory_bandwidth, B/s)",
    "energy_per_op": "the energy per FLOP (energy_per_op, J)",
    "energy_per_byte": "the energy per byte (energy_per_byte, J)",
}
_POSITIVE = ("parallel_units", "frequency", "memory_bandwidth")
_NON_NEGATIVE = ("energy_per_op", "energy_per_byte")


def _safe(value: Any) -> Any:
    """None for a non-finite float (JSON has no NaN or infinity); anything else unchanged."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _number(value: Any, label: str) -> float:
    """A finite float from a number or a numeric string; booleans and None are refused."""
    if isinstance(value, bool) or value is None:
        raise ValueError(f"{label} must be a number, got {value!r}")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{label} must be a number, got {value!r}") from None
    if not math.isfinite(number):
        raise ValueError(f"{label} must be a finite number, got {value!r}")
    return number


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "architecture"


def normalize_task_type(value: Any) -> str:
    """A task type of the hand-over contract: detection becomes object_detection, unknown values become other."""
    text = str(value or "").strip().lower()
    if text in ("detection", "object_detection"):
        return "object_detection"
    return text if text in TASK_TYPES else "other"


# ----------------------------------------------------------------------------------------------------- hardware
@dataclass(frozen=True)
class Architecture:
    """An accelerator as the roofline sees it; every instance is validated on construction."""

    id: str
    name: str
    parallel_units: float                 # MAC units, one MAC (2 FLOPs) per unit and cycle
    frequency: float                      # Hz
    energy_per_op: float                  # J per FLOP
    energy_per_byte: float                # J per byte of DRAM traffic
    memory_bandwidth: float               # B/s
    kind: str = "custom"                  # "preset" | "custom"
    description: str = ""
    notes: str = ""
    source: str = "user"                  # "illustrative" | "public specifications" | "user"

    def __post_init__(self) -> None:
        name = self.name.strip() if isinstance(self.name, str) else ""
        if not 1 <= len(name) <= NAME_MAX:
            raise ValueError(f"the architecture name must be 1 to {NAME_MAX} characters long")
        object.__setattr__(self, "name", name)
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("the architecture id must be a non-empty text")
        for key in _POSITIVE + _NON_NEGATIVE:
            number = _number(getattr(self, key), _FIELD_LABELS[key])
            if key in _POSITIVE and number <= 0:
                raise ValueError(f"{_FIELD_LABELS[key]} must be greater than 0, got {getattr(self, key)!r}")
            if number < 0:
                raise ValueError(f"{_FIELD_LABELS[key]} must not be negative, got {getattr(self, key)!r}")
            object.__setattr__(self, key, number)
        for key in ("kind", "description", "notes", "source"):
            object.__setattr__(self, key, str(getattr(self, key) or "").strip())

    @property
    def peak_compute(self) -> float:
        """Peak FLOP/s: 2 FLOPs per MAC unit and cycle."""
        return OPS_PER_MAC * self.parallel_units * self.frequency

    @property
    def ridge_point(self) -> float:
        """Arithmetic intensity (FLOP/B) where the memory roof meets the compute roof."""
        return self.peak_compute / self.memory_bandwidth

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "parallel_units": self.parallel_units,
            "frequency": self.frequency,
            "memory_bandwidth": self.memory_bandwidth,
            "energy_per_op": self.energy_per_op,
            "energy_per_byte": self.energy_per_byte,
            "peak_compute": _safe(self.peak_compute),
            "ridge_point": _safe(self.ridge_point),
            "description": self.description,
            "notes": self.notes,
            "source": self.source,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Architecture:
        """An architecture from a dict in SI units (derived keys such as peak_compute are ignored).

        Raises ValueError with a readable message for a missing or invalid value.
        """
        if not isinstance(data, Mapping):
            raise ValueError("an architecture must be an object with name, parallel_units, frequency, "
                             "memory_bandwidth, energy_per_op and energy_per_byte")
        missing = [key for key in ("name", *_POSITIVE, *_NON_NEGATIVE) if data.get(key) in (None, "")]
        if missing:
            raise ValueError(f"the architecture is missing {', '.join(missing)}")
        name = data["name"] if isinstance(data["name"], str) else str(data["name"])
        values = {key: _number(data[key], _FIELD_LABELS[key]) for key in _POSITIVE + _NON_NEGATIVE}
        return cls(
            id=str(data.get("id") or _slug(name)),
            name=name,
            kind=str(data.get("kind") or "custom"),
            description=str(data.get("description") or ""),
            notes=str(data.get("notes") or ""),
            source=str(data.get("source") or "user"),
            **values,
        )

    @classmethod
    def from_preset(cls, key: str) -> Architecture:
        if key not in PRESETS:
            raise ValueError(f"unknown hardware preset {key!r}; the presets are {', '.join(PRESETS)}")
        return cls(id=key, kind="preset", **PRESETS[key])


def preset_architectures() -> list[Architecture]:
    """The built-in presets, in their catalogue order."""
    return [Architecture.from_preset(key) for key in PRESETS]


# ----------------------------------------------------------------------------------------------------- workloads
@dataclass(frozen=True)
class Workload:
    """A characterised model: FLOPs (whole input shape, batch included) and memory traffic in bytes.

    ``layers`` (optional) holds per-layer dicts with ``ops``, ``input_bytes``, ``weight_bytes`` and
    ``output_bytes`` for the layer-by-layer latency.
    """

    name: str
    operations: float
    memory_bytes: float
    task_type: str = "other"
    layers: Sequence[Mapping[str, Any]] | None = None
    input_bytes: float = 0.0
    model_id: str | None = None
    partial_analysis: bool = False

    def __post_init__(self) -> None:
        for key, label in (("operations", "the FLOP count"), ("memory_bytes", "the memory traffic"),
                           ("input_bytes", "the input size")):
            number = _number(getattr(self, key), label)
            if number < 0:
                raise ValueError(f"{label} must not be negative, got {getattr(self, key)!r}")
            object.__setattr__(self, key, number)
        object.__setattr__(self, "partial_analysis", bool(self.partial_analysis))

    @property
    def arithmetic_intensity(self) -> float | None:
        """FLOP per byte; None when there is no memory traffic."""
        return self.operations / self.memory_bytes if self.memory_bytes > 0 else None

    @property
    def is_zero(self) -> bool:
        return self.operations == 0 and self.memory_bytes == 0

    def to_dict(self) -> dict[str, Any]:
        """The VeloArch 1.x workload shape, plus model_id, input_bytes and partial_analysis."""
        return {
            "name": self.name,
            "task_type": self.task_type,
            "operations": self.operations,
            "memory_bytes": self.memory_bytes,
            "memory_mb": self.memory_bytes / 1e6,
            "arithmetic_intensity": _safe(self.arithmetic_intensity),
            "is_zero": self.is_zero,
            "model_id": self.model_id,
            "input_bytes": self.input_bytes,
            "partial_analysis": self.partial_analysis,
        }

    @classmethod
    def from_model(cls, model: Mapping[str, Any], *, name: str | None = None) -> Workload:
        """A workload from a VeloArch model record or analysis result (with its layers when present)."""
        return cls(
            name=name or str(model.get("name") or "model"),
            operations=model["operations"],
            memory_bytes=model["memory_bytes"],
            task_type=str(model.get("task_type") or "other"),
            layers=model.get("layers") or None,
            input_bytes=model.get("input_bytes") or 0.0,
            model_id=model.get("id"),
            partial_analysis=bool(model.get("partial_analysis", False)),
        )


# ----------------------------------------------------------------------------------------------------- the model
class PowerModel:
    """Energy of a workload on an architecture, and the idealised DVFS transform."""

    @staticmethod
    def energy(workload: Workload, arch: Architecture) -> float:
        """Joules: FLOPs x energy per FLOP + bytes x energy per byte."""
        return workload.operations * arch.energy_per_op + workload.memory_bytes * arch.energy_per_byte

    @staticmethod
    def apply_dvfs(arch: Architecture, scale: float) -> Architecture:
        """The architecture at ``scale`` x its clock, with the supply voltage scaled in proportion (V ~ f).

        Dynamic energy per operation goes with C x V^2, so it scales by ``scale**2``; dynamic power goes with
        C x V^2 x f, so it scales by ``scale**3``. This is idealised: real voltages stop scaling near the threshold
        and leakage energy per operation grows as the clock falls. Memory bandwidth and energy are unchanged.
        """
        return replace(arch, frequency=arch.frequency * scale, energy_per_op=arch.energy_per_op * scale ** 2)


def _layerwise_latency_s(workload: Workload, arch: Architecture, ideal_s: float) -> float | None:
    """Sum over layers of max(FLOPs / peak, (input + weights + output bytes) / bandwidth), plus the FLOPs no layer
    record covers at peak: execution layer by layer without fusion. Never below the whole-model (ideal) latency."""
    if not workload.layers:
        return None
    peak, bandwidth = arch.peak_compute, arch.memory_bandwidth
    total = layer_ops = 0.0
    for layer in workload.layers:
        ops = float(layer.get("ops") or 0.0)
        traffic = sum(float(layer.get(key) or 0.0) for key in ("input_bytes", "weight_bytes", "output_bytes"))
        total += max(ops / peak, traffic / bandwidth)
        layer_ops += ops
    total += max(0.0, workload.operations - layer_ops) / peak
    return max(total, ideal_s)


def _evaluate_pair(workload: Workload, arch: Architecture) -> dict[str, Any]:
    ops, traffic = workload.operations, workload.memory_bytes
    peak, bandwidth = arch.peak_compute, arch.memory_bandwidth
    compute_s, memory_s = ops / peak, traffic / bandwidth
    latency = max(compute_s, memory_s)
    if ops == 0 and traffic == 0:
        bottleneck = "unknown"
    else:
        bottleneck = "compute" if compute_s >= memory_s else "memory"
    if traffic > 0:
        intensity: float | None = ops / traffic
        attainable: float | None = min(peak, intensity * bandwidth)
    elif ops > 0:
        intensity, attainable = math.inf, peak            # no memory traffic: bound by compute alone
    else:
        intensity = attainable = None
    energy = PowerModel.energy(workload, arch)
    layerwise = _layerwise_latency_s(workload, arch, latency)
    return {
        "model_id": workload.model_id,
        "workload": workload.name,
        "task_type": workload.task_type,
        "architecture_id": arch.id,
        "architecture": arch.name,
        "latency_s": _safe(latency),
        "latency_ms": _safe(latency * 1e3),
        "compute_time_ms": _safe(compute_s * 1e3),
        "memory_time_ms": _safe(memory_s * 1e3),
        "latency_layerwise_ms": None if layerwise is None else _safe(layerwise * 1e3),
        "throughput_ops": _safe(ops / latency) if latency > 0 else None,
        "peak_compute_ops": _safe(peak),
        "peak_compute": _safe(peak),
        "attainable_ops": _safe(attainable),
        "hw_utilization": _safe(attainable / peak) if attainable is not None else None,
        "bound_ratio": _safe(intensity / arch.ridge_point) if intensity is not None else None,
        "bottleneck": bottleneck,
        "arithmetic_intensity": _safe(intensity),
        "ridge_point": _safe(arch.ridge_point),
        "energy_j": _safe(energy),
        "energy_mj": _safe(energy * 1e3),
        "avg_power_w": _safe(energy / latency) if latency > 0 else None,
        "ops": _safe(ops),
        "memory_bytes": _safe(traffic),
        "memory_mb": _safe(traffic / 1e6),
        "partial_analysis": workload.partial_analysis or workload.is_zero,
    }


def evaluate(workloads: Iterable[Workload], architectures: Iterable[Architecture]) -> list[dict[str, Any]]:
    """One result row per (workload, architecture), workload-major; every float is finite or None."""
    archs = list(architectures)
    return [_evaluate_pair(workload, arch) for workload in workloads for arch in archs]


# ----------------------------------------------------------------------------------------------------- VeloArch 1.x API
def presets_by_key() -> dict[str, dict[str, Any]]:
    """``GET /api/presets`` of VeloArch 1.x: {preset id: architecture dict}."""
    return {arch.id: arch.to_dict() for arch in preset_architectures()}


def architecture_from_config(config: Mapping[str, Any]) -> Architecture:
    """An architecture entry of the 1.x ``/api/evaluate`` config: ``{"preset": id}`` or a custom one in SI units
    (``parallel_units`` are MAC units)."""
    if not isinstance(config, Mapping):
        raise ValueError("each architecture must be an object")
    if config.get("preset"):
        return Architecture.from_preset(str(config["preset"]))
    return Architecture.from_dict(config)


def legacy_evaluate_response(workloads: Sequence[Workload], architectures: Sequence[Architecture]) -> dict[str, Any]:
    """The 1.x ``/api/evaluate`` response: {"results", "workloads", "architectures"}."""
    return {
        "results": evaluate(workloads, architectures),
        "workloads": [workload.to_dict() for workload in workloads],
        "architectures": [arch.to_dict() for arch in architectures],
    }
