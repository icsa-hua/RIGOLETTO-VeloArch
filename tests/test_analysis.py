"""Model loading and analysis (ModelParser v2): golden counts, special layers, side effects and loader errors."""
from __future__ import annotations

import json
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
import torch
import torch.nn as nn

from veloarch.analysis import analyze_file, analyze_model, load_model
from veloarch.handoff import handoff_blockers
from veloarch.samples import SAMPLES, Sample

RESNET18_OPS = 3_628_146_688
UNET_CONV_OPS = 17_716_740_096
UNET_CONV_TRANSPOSE_OPS = 805_306_368
LAYER_FIELDS = {"index", "name", "type", "input_shape", "output_shape", "ops", "weight_bytes", "input_bytes",
                "output_bytes", "memory_bytes", "arithmetic_intensity"}


class SmallNet(nn.Module):
    """Conv -> BN -> ReLU -> Linear on 1x3x8x8."""

    def __init__(self) -> None:
        super().__init__()
        self.conv = nn.Conv2d(3, 8, 3)
        self.bn = nn.BatchNorm2d(8)
        self.fc = nn.Linear(8 * 6 * 6, 10)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.fc(torch.relu(self.bn(self.conv(x))).flatten(1))


SMALL_OPS = 2 * 8 * 6 * 6 * 3 * 3 * 3 + 2 * 288 * 10      # conv + linear FLOPs at 1x3x8x8
SMALL_CLASS_FILE = textwrap.dedent("""
    import torch
    import torch.nn as nn

    class SmallNet(nn.Module):
        def __init__(self):
            super().__init__()
            self.conv = nn.Conv2d(3, 8, 3)
            self.bn = nn.BatchNorm2d(8)
            self.fc = nn.Linear(8 * 6 * 6, 10)

        def forward(self, x):
            return self.fc(torch.relu(self.bn(self.conv(x))).flatten(1))
""")


def write(path: Path, text: str) -> Path:
    path.write_text(textwrap.dedent(text), "utf-8")
    return path


@pytest.fixture
def small_files(tmp_path: Path) -> tuple[Path, Path]:
    """A state dict of SmallNet and the class file that defines it (``model = SmallNet()``)."""
    code = write(tmp_path / "small_net.py", SMALL_CLASS_FILE + "\nmodel = SmallNet()\n")
    weights = tmp_path / "small_net.pth"
    torch.save(SmallNet().state_dict(), weights)
    return weights, code


# ----------------------------------------------------------------------------------------------------- golden values
def test_resnet18_golden_counts(sample_model):
    _, a = sample_model("resnet18")
    assert a["operations"] == a["operations_hooks"] == a["counted"]["ops"] == RESNET18_OPS
    assert a["memory_bytes"] == 56_654_496 + 602_112 == 57_256_608
    assert a["input_bytes"] == 602_112 and a["bytes_per_element"] == 4
    assert a["counted"]["layer_types"] == ["Conv2d", "Linear"]
    assert a["params"] == 11_689_512 and a["precision"] == {"value": "fp32", "basis": "dtype of the model parameters"}
    assert (a["forward_ok"], a["partial_analysis"], a["coverage"], a["has_conv3d"]) == (True, False, 1.0, False)
    assert len(a["layers"]) == 21 and a["warnings"] == [] and a["uncounted_layer_types"] == {}
    first = a["layers"][0]
    assert set(first) == LAYER_FIELDS
    assert (first["name"], first["type"], first["output_shape"]) == ("conv1", "Conv2d", [1, 64, 112, 112])
    assert first["input_bytes"] == 602_112 and first["weight_bytes"] == 64 * 3 * 7 * 7 * 4
    assert first["memory_bytes"] == first["input_bytes"] + first["weight_bytes"] + first["output_bytes"]
    assert [entry["type"] for entry in a["type_breakdown"]] == ["Conv2d", "Linear"]
    assert sum(entry["ops"] for entry in a["type_breakdown"]) == RESNET18_OPS


def test_simple_unet_counts_transposed_convolutions(sample_model):
    _, a = sample_model("simple_unet")
    assert a["operations_hooks"] == UNET_CONV_OPS + UNET_CONV_TRANSPOSE_OPS
    assert a["operations"] == a["operations_hooks"]            # PyTorch's FLOP counter agrees exactly
    transposed = [layer for layer in a["layers"] if layer["type"] == "ConvTranspose2d"]
    assert [layer["ops"] for layer in transposed] == [268_435_456] * 3
    assert transposed[0]["input_shape"] == [1, 256, 32, 32] and transposed[0]["output_shape"] == [1, 128, 64, 64]
    assert a["counted"] == {"ops": UNET_CONV_OPS, "layer_types": ["Conv2d"]}   # the contract types only
    assert a["memory_bytes"] == 89_487_360


@pytest.mark.parametrize("sample_id, ops, memory", [
    ("simple_clf", 1_012_601_856, 14_322_088),
    ("simple_det", 756_940_800, 8_987_520),
])
def test_small_samples_golden_counts(sample_model, sample_id: str, ops: int, memory: int):
    _, a = sample_model(sample_id)
    assert a["operations"] == a["operations_hooks"] == ops
    assert a["memory_bytes"] == memory


@pytest.mark.parametrize("sample", SAMPLES, ids=lambda s: s.id)
def test_every_sample_analyses_completely(sample: Sample):
    available, reason = sample.status()
    if not available:
        pytest.skip(reason)
    weights, code = sample.paths()
    a = analyze_file(weights, code, sample.input_shape, allow_code=True)
    assert a["forward_ok"] and not a["partial_analysis"] and a["operations"] > 0
    assert a["coverage"] == 1.0 and a["warnings"] == []
    assert a["counted"]["layer_types"] and handoff_blockers(a) == []
    assert a["load_method"]
    if code is not None:          # the bundled weights load strictly into their class files
        assert any("loaded (strict)" in note for note in a["load_notes"]), a["load_notes"]
    json.dumps(a, allow_nan=False)


def test_fp16_checkpoint_keeps_its_precision(sample_model):
    model, a = sample_model("yolov8n")
    assert a["precision"]["value"] == "fp16" and a["bytes_per_element"] == 2
    assert a["input_bytes"] == 3 * 320 * 320 * 2
    assert next(model.parameters()).dtype == torch.float16      # analysed on an fp32 copy


# ----------------------------------------------------------------------------------------------------- special layers
class Attention(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.mha = nn.MultiheadAttention(64, 4, batch_first=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.mha(x, x, x)[0]


def test_multihead_attention_is_counted_with_the_fast_path_off():
    fastpath = torch.backends.mha.get_fastpath_enabled()
    a = analyze_model(Attention(), [1, 10, 64])
    assert a["operations"] == 353_280             # projections 2x10x64x(192+64) + QK^T and AV 2x(2x10x10x16x4)
    assert a["operations_hooks"] == 0 and a["coverage"] == 0
    assert a["uncounted_layer_types"] == {"MultiheadAttention": 1}
    assert any("MultiheadAttention" in w for w in a["warnings"]) and any("covers 0%" in w for w in a["warnings"])
    assert torch.backends.mha.get_fastpath_enabled() == fastpath  # the global switch is restored
    assert handoff_blockers(a)                     # nothing the hand-over could cross-check


def test_transformer_encoder_flops_are_not_lost_to_the_fused_path():
    layer = nn.TransformerEncoderLayer(d_model=64, nhead=4, dim_feedforward=128, batch_first=True)
    model = nn.TransformerEncoder(layer, num_layers=2, enable_nested_tensor=False)
    a = analyze_model(model, [1, 10, 64])
    linear = 2 * 2 * 10 * (64 * 128 + 128 * 64)    # the feed-forward Linear layers the hooks see
    assert a["operations_hooks"] == linear
    assert a["operations"] == linear + 2 * 353_280  # plus the attention FLOPs of both layers


def test_one_d_and_three_d_layers():
    conv1d = nn.Sequential(nn.Conv1d(4, 8, 3, padding=1), nn.ConvTranspose1d(8, 2, 2, stride=2))
    a = analyze_model(conv1d, [1, 4, 16])
    assert [layer["type"] for layer in a["layers"]] == ["Conv1d", "ConvTranspose1d"]
    assert a["layers"][0]["ops"] == 2 * 8 * 16 * 4 * 3 and a["layers"][1]["ops"] == 2 * (8 * 16) * 2 * 2
    assert a["operations"] == a["operations_hooks"] and a["counted"]["layer_types"] == ["Conv1d"]
    conv3d = nn.Sequential(nn.Conv3d(1, 4, 3), nn.ReLU())
    b = analyze_model(conv3d, [1, 1, 6, 6, 6])
    assert b["has_conv3d"] and b["operations"] == 2 * 4 * 4 * 4 * 4 * 27
    assert b["counted"]["layer_types"] == []
    assert analyze_model(nn.Sequential(nn.Conv2d(1, 1, 1), nn.Unflatten(1, (1, 1)), nn.MaxPool3d(1)),
                         [1, 1, 4, 4])["has_conv3d"]


def test_recurrent_layers_are_counted_by_pytorch_but_listed_as_uncounted():
    class Recurrent(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.lstm = nn.LSTM(32, 64, batch_first=True)
            self.head = nn.Linear(64, 5)

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            return self.head(self.lstm(x)[0])

    a = analyze_model(Recurrent(), [1, 10, 32])
    assert a["operations"] == 491_520 + 2 * 10 * 64 * 5
    assert a["uncounted_layer_types"] == {"LSTM": 1} and a["counted"]["layer_types"] == ["Linear"]


def test_failing_forward_pass_is_partial(tmp_path: Path):
    class Broken(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.conv = nn.Conv2d(3, 8, 3)
            self.fc = nn.Linear(100, 10)           # expects 100 features, gets 288

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            return self.fc(self.conv(x).flatten(1))

    a = analyze_model(Broken(), [1, 3, 8, 8])
    assert not a["forward_ok"] and a["partial_analysis"]
    assert a["forward_error"].startswith("RuntimeError")
    assert a["operations"] == 2 * 8 * 6 * 6 * 27 and len(a["layers"]) == 1
    assert "partial" in a["warnings"][0]


@pytest.mark.filterwarnings("ignore:`torch.jit:FutureWarning")   # building the fixture uses deprecated jit APIs
def test_torchscript_model(tmp_path: Path):
    path = tmp_path / "scripted.pt"
    torch.jit.save(torch.jit.script(SmallNet().eval()), str(path))
    model, method, notes = load_model(path)
    assert method == "TorchScript archive" and isinstance(model, torch.jit.ScriptModule)
    a = analyze_model(model, [1, 3, 8, 8])
    assert a["operations"] == SMALL_OPS and a["operations_hooks"] == 0 and a["layers"] == []
    assert a["uncounted_layer_types"] == {"ScriptModule": 1}
    assert any("TorchScript" in w for w in a["warnings"])
    assert handoff_blockers(a)


# ----------------------------------------------------------------------------------------------------- side effects
def test_the_callers_model_is_not_changed():
    model = SmallNet().half().train()
    before = {k: v.clone() for k, v in model.state_dict().items()}
    a = analyze_model(model, [1, 3, 8, 8])
    assert a["precision"]["value"] == "fp16" and a["bytes_per_element"] == 2
    assert a["operations"] == SMALL_OPS
    assert model.training and model.bn.training                       # flags as they were
    assert all(not m._forward_hooks for m in model.modules())         # hooks removed
    after = model.state_dict()
    assert all(after[k].dtype == v.dtype and torch.equal(after[k], v) for k, v in before.items())
    fp32 = analyze_model(SmallNet(), [1, 3, 8, 8])
    assert a["memory_bytes"] * 2 == fp32["memory_bytes"]              # 2 bytes per element instead of 4


@pytest.mark.parametrize("shape", [[], [1, 0, 8, 8], [1, 3.0, 8, 8], [True, 3, 8, 8], "1,3,8,8"])
def test_invalid_input_shapes(shape: object):
    with pytest.raises(ValueError, match="input shape"):
        analyze_model(SmallNet(), shape)                              # type: ignore[arg-type]


# ----------------------------------------------------------------------------------------------------- loading
def test_class_file_and_state_dict(small_files: tuple[Path, Path]):
    weights, code = small_files
    model, method, notes = load_model(weights, code)
    assert method == "class file + weights" and not model.training
    assert "model built from the variable 'model' in small_net.py" in notes
    assert any("all 9 weight tensors loaded (strict)" in note for note in notes)


def test_state_dict_without_class_file(small_files: tuple[Path, Path]):
    with pytest.raises(ValueError, match="only weights .a state dict.*class file"):
        load_model(small_files[0])


def test_mismatching_weights_are_refused(tmp_path: Path, small_files: tuple[Path, Path]):
    _, code = small_files
    other = tmp_path / "other.pth"
    torch.save(nn.Sequential(nn.Linear(4, 4)).state_dict(), other)
    with pytest.raises(ValueError, match="do not match the model class: 0 of 9 tensors matched"):
        load_model(other, code)


def test_partly_matching_weights_load_with_a_warning(tmp_path: Path, small_files: tuple[Path, Path]):
    _, code = small_files
    state = SmallNet().state_dict()
    state = {("renamed." + k if k.startswith("bn.") else k): v for k, v in state.items()}
    weights = tmp_path / "partial.pth"
    torch.save(state, weights)
    a = analyze_file(weights, code, [1, 3, 8, 8])
    assert any("4 of 9 weight tensors loaded" in note for note in a["load_notes"])
    assert a["warnings"][0].startswith("Only 4 of 9 weight tensors")
    assert a["operations"] == SMALL_OPS


def test_wrapper_prefixes_and_checkpoint_keys(tmp_path: Path, small_files: tuple[Path, Path]):
    _, code = small_files
    weights = tmp_path / "ddp.pth"
    torch.save({"epoch": 3, "state_dict": {"module." + k: v for k, v in SmallNet().state_dict().items()}}, weights)
    _, _, notes = load_model(weights, code)
    assert "weights read from the state dict under 'state_dict'" in notes
    assert "removed the prefix 'module.' from the weight names" in notes
    assert any("(strict)" in note for note in notes)


def test_checkpoint_with_a_model_needs_no_class_file(tmp_path: Path):
    path = tmp_path / "ckpt.pt"
    torch.save({"model": nn.Sequential(nn.Conv2d(3, 4, 3)), "epoch": 1}, path)
    model, method, _ = load_model(path)
    assert method == "checkpoint, model under 'model'" and isinstance(model, nn.Sequential)


def test_class_pickled_from_a_script(tmp_path: Path):
    script = write(tmp_path / "train.py", SMALL_CLASS_FILE + textwrap.dedent("""
        if __name__ == "__main__":
            import sys
            torch.save(SmallNet(), sys.argv[1])
    """))
    weights = tmp_path / "whole.pt"
    subprocess.run([sys.executable, str(script), str(weights)], check=True, cwd=tmp_path)
    with pytest.raises(ValueError, match="class SmallNet was defined in the script that saved it.*provide the class"):
        load_model(weights)
    model, method, notes = load_model(weights, script)      # the script, uploaded as the class file
    assert method == "class file + weights" and "weights read from the pickled model" in notes
    assert "model built from the class SmallNet() in train.py" in notes


def test_class_file_picks_the_model_class_defined_in_it(tmp_path: Path):
    code = write(tmp_path / "net.py", """
        import torch.nn as nn
        from torch.nn import Sequential, ReLU

        criterion = nn.CrossEntropyLoss()

        class Block(nn.Module):
            def __init__(self, width=8):
                super().__init__()
                self.conv = nn.Conv2d(width, width, 3, padding=1)

            def forward(self, x):
                return self.conv(x)

        class Net(nn.Module):
            def __init__(self):
                super().__init__()
                self.stem = nn.Conv2d(3, 8, 3, padding=1)
                self.blocks = Sequential(Block(), ReLU(), Block())

            def forward(self, x):
                return self.blocks(self.stem(x))
    """)
    weights = tmp_path / "net.pth"
    namespace: dict = {}
    exec(compile(code.read_text(), str(code), "exec"), namespace)
    torch.save(namespace["Net"]().state_dict(), weights)
    model, _, notes = load_model(weights, code)
    assert type(model).__name__ == "Net"
    assert "model built from the class Net() in net.py" in notes


@pytest.mark.parametrize("source, message", [
    ("import torch.nn as nn\nx = (\n", r"failed to run: SyntaxError: .* \(line 2\)"),
    ("import torch.nn as nn\n\nraise RuntimeError('boom')\n", r"failed to run: RuntimeError: boom \(line 3\)"),
    ("import veloarch_missing_package_xyz\n", "imports 'veloarch_missing_package_xyz', which is not installed"),
    ("import torch.nn as nn\nloss = nn.MSELoss()\n", "defines no model"),
    ("import torch.nn as nn\nclass Net(nn.Module):\n    def __init__(self, width):\n        super().__init__()\n",
     "none can be built without arguments"),
    ("def get_model():\n    return 42\n", "returned a int, not a torch.nn.Module"),
    ("import sys\nsys.exit(3)\n", "failed to run: SystemExit"),
])
def test_class_file_errors(tmp_path: Path, small_files: tuple[Path, Path], source: str, message: str):
    code = write(tmp_path / "bad.py", source)
    with pytest.raises(ValueError, match=message):
        load_model(small_files[0], code)


def test_other_loader_errors(tmp_path: Path, small_files: tuple[Path, Path]):
    weights, code = small_files
    with pytest.raises(ValueError, match="does not run uploaded model code"):
        load_model(weights, code, allow_code=False)
    with pytest.raises(ValueError, match="does not exist"):
        load_model(tmp_path / "missing.pt")
    garbage = tmp_path / "garbage.pt"
    garbage.write_bytes(b"this is not a model")
    with pytest.raises(ValueError, match="not a PyTorch model file"):
        load_model(garbage)
    tensor = tmp_path / "tensor.pt"
    torch.save(torch.zeros(3), tensor)
    with pytest.raises(ValueError, match="holds a Tensor, not a PyTorch model"):
        load_model(tensor)
