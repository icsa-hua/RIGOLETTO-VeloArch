"""The sample models bundled in test_models/ (pure Python: safe to import in the server)."""
from __future__ import annotations

import importlib.util
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .config import REPO_ROOT


@dataclass(frozen=True)
class Sample:
    """A bundled model; ``weights`` and ``code`` are relative to the repository root."""

    id: str
    name: str
    task_type: str
    input_shape: tuple[int, ...]
    weights: str
    code: str | None
    description: str
    requires: str | None = None            # a Python package needed to load the weights

    def paths(self, repo_root: Path = REPO_ROOT) -> tuple[Path, Path | None]:
        """Absolute paths of the weights file and the class file (None when the weights are self-contained)."""
        root = Path(repo_root)
        return root / self.weights, (root / self.code if self.code else None)

    def status(self, repo_root: Path = REPO_ROOT) -> tuple[bool, str | None]:
        """(available, reason): a sample is unavailable when a file or the package it needs is missing."""
        weights, code = self.paths(repo_root)
        for relative, path in ((self.weights, weights), (self.code, code)):
            if path is not None and not path.is_file():
                return False, f"the sample file {relative} is missing"
        if self.requires and importlib.util.find_spec(self.requires) is None:
            return False, f"needs the {self.requires} package (pip install {self.requires})"
        return True, None

    def to_dict(self, repo_root: Path = REPO_ROOT) -> dict[str, Any]:
        available, reason = self.status(repo_root)
        return {
            "id": self.id,
            "name": self.name,
            "task_type": self.task_type,
            "input_shape": list(self.input_shape),
            "description": self.description,
            "available": available,
            "reason": reason,
        }


SAMPLES: tuple[Sample, ...] = (
    Sample("resnet18", "ResNet-18", "classification", (1, 3, 224, 224),
           "test_models/classification/resnet18_full.pt", None,
           "torchvision ResNet-18 saved as a whole model (random weights); no class file needed."),
    Sample("simple_clf", "SimpleCLF", "classification", (1, 3, 224, 224),
           "test_models/classification/simple_clf.pth", "test_models/classification/simple_clf.py",
           "Small CNN classifier: three convolutions and two linear layers; state dict with its class file."),
    Sample("simple_unet", "SimpleUNet", "segmentation", (1, 3, 256, 256),
           "test_models/semantic/simple_unet.pth", "test_models/semantic/simple_unet.py",
           "Small U-Net with a transposed-convolution decoder; state dict with its class file."),
    Sample("simple_det", "SimpleDetector", "object_detection", (1, 3, 320, 320),
           "test_models/object_detection/simple_det.pth", "test_models/object_detection/simple_det.py",
           "Single-shot detector: strided convolution backbone with class and box heads; state dict with its "
           "class file."),
    Sample("yolov8n", "YOLOv8n", "object_detection", (1, 3, 320, 320),
           "test_models/object_detection/yolov8n.pt", None,
           "Ultralytics YOLOv8n checkpoint with fp16 weights (AGPL-3.0); needs the ultralytics package.",
           requires="ultralytics"),
)


def find_sample(sample_id: str) -> Sample | None:
    """The sample with this id, or None."""
    return next((sample for sample in SAMPLES if sample.id == sample_id), None)


def list_samples(repo_root: Path = REPO_ROOT) -> list[dict[str, Any]]:
    """``GET /api/samples``: every sample with its availability."""
    return [sample.to_dict(repo_root) for sample in SAMPLES]
