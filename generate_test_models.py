"""Regenerate the sample weight files in test_models/ (random weights from a fixed seed).

    python generate_test_models.py                      # write the missing files only
    python generate_test_models.py --force simple_clf   # rewrite the named samples
    python generate_test_models.py --yolo-source PATH   # also copy a YOLO checkpoint as the yolov8n sample

The state-dict samples are built from their own class files (test_models/*/*.py), so every .pth loads strictly
into its class. resnet18_full.pt is a whole pickled torchvision model and needs no class file. The YOLO checkpoint
(Ultralytics, AGPL-3.0) is not generated: give a file to copy, or leave it out.
"""
from __future__ import annotations

import argparse
import importlib.util
import shutil
import sys
from pathlib import Path

import torch
import torch.nn as nn

from veloarch.samples import SAMPLES, Sample

REPO = Path(__file__).resolve().parent
SEED = 0
GENERATED = ("resnet18", "simple_clf", "simple_unet", "simple_det")


def _init(module: nn.Module) -> None:
    if isinstance(module, (nn.Conv2d, nn.ConvTranspose2d)):
        nn.init.kaiming_normal_(module.weight, mode="fan_out")
        if module.bias is not None:
            nn.init.zeros_(module.bias)
    elif isinstance(module, nn.Linear):
        nn.init.xavier_uniform_(module.weight)
        nn.init.zeros_(module.bias)
    elif isinstance(module, nn.BatchNorm2d):
        nn.init.ones_(module.weight)
        nn.init.zeros_(module.bias)


def _class_file_model(sample: Sample) -> nn.Module:
    """The ``model`` object the sample's class file creates."""
    path = REPO / sample.code
    spec = importlib.util.spec_from_file_location(f"sample_{sample.id}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.model


def _build(sample: Sample) -> nn.Module:
    torch.manual_seed(SEED)
    if sample.id == "resnet18":
        from torchvision.models import resnet18

        model = resnet18(weights=None)          # no download
    else:
        model = _class_file_model(sample)
    model.apply(_init)
    return model.eval()


def generate(sample: Sample) -> None:
    model = _build(sample)
    with torch.no_grad():
        model(torch.zeros(sample.input_shape))  # the sample runs with its default input shape
    target = REPO / sample.weights
    target.parent.mkdir(parents=True, exist_ok=True)
    if sample.code is None:
        torch.save(model, target)
    else:
        torch.save(model.state_dict(), target)
        fresh = _class_file_model(sample)
        fresh.load_state_dict(torch.load(target, map_location="cpu", weights_only=True), strict=True)
    print(f"{sample.weights}: {target.stat().st_size / 1e6:.1f} MB")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("samples", nargs="*", metavar="SAMPLE",
                        help=f"samples to write: {', '.join(GENERATED)} (default: all missing ones)")
    parser.add_argument("--force", action="store_true", help="rewrite files that exist")
    parser.add_argument("--yolo-source", type=Path, help="YOLO checkpoint to copy as the yolov8n sample")
    args = parser.parse_args(argv)
    unknown = sorted(set(args.samples) - set(GENERATED))
    if unknown:
        parser.error(f"unknown sample(s) {', '.join(unknown)}; choose from {', '.join(GENERATED)}")

    for sample in SAMPLES:
        if sample.id not in GENERATED or (args.samples and sample.id not in args.samples):
            continue
        if (REPO / sample.weights).exists() and not args.force:
            print(f"{sample.weights}: exists (use --force to rewrite)")
            continue
        generate(sample)
    if args.yolo_source:
        yolo = next(s for s in SAMPLES if s.id == "yolov8n")
        target = REPO / yolo.weights
        if target.exists() and not args.force:
            print(f"{yolo.weights}: exists (use --force to replace)")
        else:
            shutil.copy2(args.yolo_source, target)
            print(f"{yolo.weights}: copied from {args.yolo_source}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
