"""VeloArch model analysis (ModelParser v2): load a PyTorch model and measure its FLOPs and memory traffic.

This module imports torch and runs model code; VeloArch uses it only inside the worker process (veloarch.worker).

Trust model: loading a model executes code. A class file (.py) runs as Python, and a pickled checkpoint can run code
while it is unpickled (``torch.load(weights_only=False)``, which whole-model pickles need). VeloArch therefore loads
and analyses every model in a separate worker process with a timeout that is killed with its whole process group,
and the web server never imports torch. Analyse only files you trust, or run VeloArch in a container.

Counting conventions (FLOPs, one multiply-accumulate = 2 FLOPs, for the whole input shape, batch included):

* Conv1d/2d/3d: 2 x output elements x (C_in / groups) x kernel size, from the output shape;
* ConvTranspose1d/2d/3d: 2 x input elements x (C_out / groups) x kernel size, from the input shape;
* Linear: 2 x rows x in_features x out_features, rows = elements / in_features;
* the total also uses PyTorch's FLOP counter (torch.utils.flop_counter), which sees matrix products the per-layer
  hooks cannot attribute (attention, functional calls, recurrent layers).

Memory traffic = the input tensor + for every hooked layer call its weights and its output, with the element size of
the model's parameter dtype (fp32 4 bytes, fp16 2 bytes, ...). Each layer record also gives its own input bytes, for
the layer-by-layer roofline.
"""
from __future__ import annotations

import copy
import importlib.machinery
import importlib.util
import itertools
import math
import pickle
import re
import sys
import traceback
import types
import warnings
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Sequence

import torch
import torch.nn as nn
from torch.utils.flop_counter import FlopCounterMode

CONTRACT_LAYER_TYPES = ("Conv1d", "Conv2d", "Linear")     # the layer types a hand-over can cross-check
COVERAGE_WARNING = 0.95                                    # warn when the hooks see less of the FLOP total

# Hooked module types, the most specific first: (type name in the results, class).
_HOOKED: tuple[tuple[str, type[nn.Module]], ...] = (
    ("ConvTranspose1d", nn.ConvTranspose1d),
    ("ConvTranspose2d", nn.ConvTranspose2d),
    ("ConvTranspose3d", nn.ConvTranspose3d),
    ("Conv1d", nn.Conv1d),
    ("Conv2d", nn.Conv2d),
    ("Conv3d", nn.Conv3d),
    ("Linear", nn.Linear),
)
# 3-D convolutions and pooling: AIrchitec refuses a model that contains them.
_THREE_D = (nn.Conv3d, nn.MaxPool3d, nn.AvgPool3d, nn.AdaptiveAvgPool3d, nn.AdaptiveMaxPool3d)
_THREE_D_NAMES = frozenset(cls.__name__ for cls in _THREE_D)
# Layers with FLOPs that no hook attributes (PyTorch's FLOP counter still sees their matrix products).
_UNCOUNTED = (nn.MultiheadAttention, nn.RNNBase, nn.RNNCellBase, nn.Bilinear)

_PRECISION_BY_DTYPE: dict[torch.dtype, str] = {
    torch.float32: "fp32", torch.float16: "fp16", torch.bfloat16: "bf16", torch.float64: "fp64",
    torch.int8: "int8", torch.uint8: "int8", torch.qint8: "int8", torch.quint8: "int8",
    torch.int16: "int16", torch.int32: "int32", torch.qint32: "int32", torch.quint4x2: "int4",
}
for _name in ("float8_e4m3fn", "float8_e5m2", "float8_e4m3fnuz", "float8_e5m2fnuz"):
    if hasattr(torch, _name):
        _PRECISION_BY_DTYPE[getattr(torch, _name)] = "fp8"

_STATE_DICT_KEYS = ("state_dict", "model_state_dict", "model_state", "net", "net_state_dict", "ema", "model")
_WEIGHT_PREFIXES = ("module.", "model.", "_orig_mod.")      # DataParallel, Lightning, torch.compile
_MISSING_CLASS = re.compile(r"Can't get attribute '([^']+)' on <module '([^']+)'")
_class_file_ids = itertools.count(1)

STATE_DICT_ONLY = ("the file holds only weights (a state dict), not the network. Provide the class file (.py) that "
                   "defines the model too; it should create it with `model = YourModel()`, with "
                   "`def get_model(): ...`, or define a model class whose constructor needs no arguments.")


# ----------------------------------------------------------------------------------------------------- loading
@dataclass
class _Loaded:
    model: nn.Module
    method: str
    notes: list[str] = field(default_factory=list)       # how the file was read
    warnings: list[str] = field(default_factory=list)    # things the user should check


def load_model(weights_path: str | Path, code_path: str | Path | None = None,
               allow_code: bool = True) -> tuple[nn.Module, str, list[str]]:
    """Load a model in eval mode: ``(model, load method, notes)``. Raises ValueError with a readable message.

    Without ``code_path``: a TorchScript archive, a pickled ``nn.Module`` or a checkpoint dict holding one under
    ``'ema'`` or ``'model'`` (Ultralytics). With ``code_path``: the class file builds the model (``get_model()``,
    a ``model`` variable, a module instance, or a model class with a no-argument constructor) and the weights file
    provides its state dict (plain, under a checkpoint key, or from a pickled model).
    """
    loaded = _load(weights_path, code_path, allow_code)
    return loaded.model, loaded.method, loaded.notes + loaded.warnings


def _load(weights_path: str | Path, code_path: str | Path | None, allow_code: bool) -> _Loaded:
    weights = Path(weights_path)
    if not weights.is_file():
        raise ValueError(f"the weights file {weights.name} does not exist")
    if code_path is None:
        loaded = _load_self_contained(weights)
    else:
        code = Path(code_path)
        if not allow_code:
            raise ValueError("this server does not run uploaded model code (VELOARCH_ALLOW_CODE_UPLOAD=0); "
                             "upload a whole-model file instead")
        if not code.is_file():
            raise ValueError(f"the class file {code.name} does not exist")
        loaded = _load_with_class_file(weights, code)
    loaded.model.eval()
    return loaded


def _load_self_contained(weights: Path) -> _Loaded:
    if _is_torchscript_archive(weights):
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                model = torch.jit.load(str(weights), map_location="cpu")
        except Exception as exc:
            raise ValueError(f"the TorchScript archive {weights.name} could not be loaded ({_one_line(exc)})") from None
        return _Loaded(model, "TorchScript archive")
    obj = _torch_load(weights)
    if isinstance(obj, torch.jit.ScriptModule):
        return _Loaded(obj, "TorchScript archive")
    if isinstance(obj, nn.Module):
        return _Loaded(obj, "whole model (torch.save(model))")
    if isinstance(obj, Mapping):
        for key in ("ema", "model"):
            if isinstance(obj.get(key), nn.Module):
                return _Loaded(obj[key], f"checkpoint, model under '{key}'")
        if _extract_state_dict(obj)[0] is not None:
            raise ValueError(STATE_DICT_ONLY)
        keys = ", ".join(str(key) for key in list(obj)[:8])
        raise ValueError(f"the checkpoint is a dictionary without a model in it (keys: {keys}); provide the class "
                         f"file (.py) that defines the model together with it")
    raise ValueError(f"{weights.name} holds a {type(obj).__name__}, not a PyTorch model")


def _load_with_class_file(weights: Path, code: Path) -> _Loaded:
    module = _exec_class_file(code)
    model, origin = _find_model_in_module(module, code.name)
    state, where = _extract_state_dict(_torch_load(weights, class_file=module))
    if state is None:
        raise ValueError(f"{weights.name} holds no weights VeloArch can load into the model of {code.name}")
    notes, load_warnings = _load_state_dict(model, state)
    return _Loaded(model, "class file + weights", [f"model built from {origin} in {code.name}",
                                                   f"weights read from {where}", *notes], load_warnings)


def _is_torchscript_archive(path: Path) -> bool:
    """TorchScript zip archives carry compiled code and constants; torch.save archives do not."""
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
    except (zipfile.BadZipFile, OSError):
        return False
    return any(n.endswith("/constants.pkl") for n in names) and any("/code/" in n for n in names)


def _torch_load(path: Path, class_file: types.ModuleType | None = None) -> Any:
    """``torch.load`` with readable errors; classes missing at unpickling are looked up in the class file."""
    pickle_module = pickle if class_file is None else _class_file_pickle(class_file)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return torch.load(str(path), map_location="cpu", weights_only=False, pickle_module=pickle_module)
    except MemoryError:
        raise
    except ModuleNotFoundError as exc:
        raise ValueError(_missing_module_message(exc.name)) from None
    except AttributeError as exc:
        raise ValueError(_missing_class_message(str(exc))) from None
    except Exception as exc:  # truncated, foreign or corrupt files
        raise ValueError(f"{path.name} is not a PyTorch model file VeloArch can read ({_one_line(exc)})") from None


def _class_file_pickle(class_file: types.ModuleType) -> types.ModuleType:
    """A pickle module whose unpickler falls back to the class file for classes it cannot import, so a whole model
    pickled from a script (module ``__main__``) loads when that script is uploaded as the class file."""

    class Unpickler(pickle.Unpickler):
        def find_class(self, module_name: str, name: str) -> Any:
            try:
                return super().find_class(module_name, name)
            except (ImportError, AttributeError):
                if hasattr(class_file, name):
                    return getattr(class_file, name)
                raise

    module = types.ModuleType("veloarch_class_file_pickle")
    module.Unpickler = Unpickler                                        # type: ignore[attr-defined]
    module.load = lambda file, **kwargs: Unpickler(file, **kwargs).load()  # type: ignore[attr-defined]
    return module


def _missing_module_message(name: str | None) -> str:
    if (name or "").split(".")[0] == "ultralytics":
        return ("this checkpoint was saved by Ultralytics (YOLO): install ultralytics (pip install ultralytics) "
                "to analyse it")
    return (f"the model in this file needs the Python module '{name}', which is not installed here; install it, or "
            f"save the weights only (torch.save(model.state_dict(), path)) and provide them with the class file (.py) "
            f"that defines the model")


def _missing_class_message(text: str) -> str:
    found = _MISSING_CLASS.search(text)
    if found and found.group(2).endswith("__main__"):          # also "pytest.__main__" and the like
        return (f"the file holds a whole model whose class {found.group(1)} was defined in the script that saved it, "
                f"so it cannot be rebuilt from the file alone; provide the class file (.py) that defines "
                f"{found.group(1)} together with this file")
    if found:
        return (f"the class {found.group(1)} that this file needs is not in the module {found.group(2)}; provide the "
                f"class file (.py) that defines it together with this file")
    return (f"the model in this file could not be rebuilt ({_one_line(text)}); provide the class file (.py) that "
            f"defines it together with this file")


def _exec_class_file(path: Path) -> types.ModuleType:
    """Run the class file as a fresh module (its folder importable while it runs; no bytecode cache written)."""
    name = f"veloarch_class_file_{next(_class_file_ids)}"
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)              # type: ignore[arg-type]
    folder = str(path.parent)
    sys.modules[name] = module
    sys.path.insert(0, folder)
    write_bytecode = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            loader.exec_module(module)
    except ModuleNotFoundError as exc:
        sys.modules.pop(name, None)
        raise ValueError(f"the class file {path.name} imports '{exc.name}', which is not installed here") from None
    except (Exception, SystemExit) as exc:
        sys.modules.pop(name, None)
        raise ValueError(f"the class file {path.name} failed to run: {_script_error(exc, path)}") from None
    finally:
        sys.dont_write_bytecode = write_bytecode
        if folder in sys.path:
            sys.path.remove(folder)
    return module


def _script_error(exc: BaseException, path: Path) -> str:
    if isinstance(exc, SyntaxError):
        return f"SyntaxError: {exc.msg} (line {exc.lineno})"
    lines = [frame.lineno for frame in traceback.extract_tb(exc.__traceback__)
             if Path(frame.filename).resolve() == path.resolve()]
    where = f" (line {lines[-1]})" if lines else ""
    return f"{type(exc).__name__}: {_one_line(exc)}{where}"


def _is_loss(obj: Any) -> bool:
    loss = nn.modules.loss._Loss
    return isinstance(obj, loss) or (isinstance(obj, type) and issubclass(obj, loss))


def _param_count(model: nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())


def _find_model_in_module(module: types.ModuleType, file_name: str) -> tuple[nn.Module, str]:
    """The model a class file defines: ``get_model()``, else ``model``, else the largest module instance, else
    the largest model built from a class defined in the file whose constructor needs no arguments.
    Imported classes and loss modules are never picked."""
    factory = getattr(module, "get_model", None)
    if callable(factory):
        try:
            built = factory()
        except Exception as exc:
            raise ValueError(f"get_model() in {file_name} failed: {_script_error(exc, Path(module.__file__))}") from None
        if not isinstance(built, nn.Module):
            raise ValueError(f"get_model() in {file_name} returned a {type(built).__name__}, not a torch.nn.Module")
        return built, "get_model()"
    candidate = getattr(module, "model", None)
    if isinstance(candidate, nn.Module) and not _is_loss(candidate):
        return candidate, "the variable 'model'"
    instances = [(name, obj) for name, obj in vars(module).items()
                 if not name.startswith("_") and isinstance(obj, nn.Module) and not _is_loss(obj)]
    if instances:
        name, obj = max(instances, key=lambda item: _param_count(item[1]))
        return obj, f"the module '{name}'"
    classes = [(name, obj) for name, obj in vars(module).items()
               if not name.startswith("_") and isinstance(obj, type) and issubclass(obj, nn.Module)
               and obj.__module__ == module.__name__ and not _is_loss(obj)]
    built_models: list[tuple[str, nn.Module]] = []
    errors: list[str] = []
    for name, cls in classes:
        try:
            built_models.append((name, cls()))
        except Exception as exc:
            errors.append(f"{name}: {_one_line(exc)}")
    if built_models:
        name, obj = max(built_models, key=lambda item: _param_count(item[1]))
        return obj, f"the class {name}()"
    if classes:
        raise ValueError(f"{file_name} defines {', '.join(n for n, _ in classes)} but none can be built without "
                         f"arguments ({'; '.join(errors)}); add `model = {classes[-1][0]}(...)` with the "
                         f"constructor arguments")
    raise ValueError(f"{file_name} defines no model: add `model = YourModel()` or `def get_model(): ...`")


def _is_tensor_mapping(value: Any) -> bool:
    return isinstance(value, Mapping) and bool(value) and all(isinstance(v, torch.Tensor) for v in value.values())


def _extract_state_dict(obj: Any) -> tuple[dict[str, torch.Tensor] | None, str]:
    """A state dict from a pickled model, a checkpoint dict or a plain state dict, and where it was found."""
    if isinstance(obj, nn.Module):
        return obj.state_dict(), "the pickled model"
    if isinstance(obj, Mapping):
        for key in _STATE_DICT_KEYS:
            value = obj.get(key)
            if isinstance(value, nn.Module):
                return value.state_dict(), f"the model under '{key}'"
            if _is_tensor_mapping(value):
                return dict(value), f"the state dict under '{key}'"
        if _is_tensor_mapping(obj):
            return dict(obj), "the state dict"
    return None, ""


def _align_prefix(state: dict[str, torch.Tensor], expected: Mapping[str, Any]) -> tuple[dict[str, torch.Tensor], str]:
    """Strip wrapper prefixes ('module.', 'model.', '_orig_mod.') when that matches more of the expected names."""
    def hits(candidate: Mapping[str, Any]) -> int:
        return sum(1 for key in candidate if key in expected)

    best, best_hits, removed = state, hits(state), ""
    current, chain = state, ""
    for _ in range(len(_WEIGHT_PREFIXES)):
        prefix = next((p for p in _WEIGHT_PREFIXES if all(key.startswith(p) for key in current)), None)
        if prefix is None:
            break
        current = {key[len(prefix):]: value for key, value in current.items()}
        chain += prefix
        if hits(current) > best_hits:
            best, best_hits, removed = current, hits(current), chain
    return best, removed


def _load_state_dict(model: nn.Module, state: dict[str, torch.Tensor]) -> tuple[list[str], list[str]]:
    """Load strictly when the names and shapes match; else load the matching tensors and say what did not match.
    Raises ValueError when nothing matches."""
    expected = model.state_dict()
    state, removed = _align_prefix(state, expected)
    notes = [f"removed the prefix '{removed}' from the weight names"] if removed else []
    try:
        model.load_state_dict(state, strict=True)
    except RuntimeError:
        pass
    else:
        return notes + [f"all {len(expected)} weight tensors loaded (strict)"], []
    matching = {k: v for k, v in state.items() if k in expected and tuple(v.shape) == tuple(expected[k].shape)}
    if not matching:
        example_class = ", ".join(list(expected)[:3]) or "none"
        example_file = ", ".join(list(state)[:3]) or "none"
        raise ValueError(f"the weights do not match the model class: 0 of {len(expected)} tensors matched (the "
                         f"class expects e.g. {example_class}; the file holds e.g. {example_file}); check that the "
                         f"class file belongs to these weights")
    model.load_state_dict(matching, strict=False)
    unexpected = sum(1 for key in state if key not in expected)
    reshaped = sum(1 for key in state if key in expected and key not in matching)
    notes.append(f"{len(matching)} of {len(expected)} weight tensors loaded; {len(expected) - len(matching)} kept "
                 f"their initial values ({unexpected} unexpected and {reshaped} differently shaped tensors in the file)")
    warning = (f"Only {len(matching)} of {len(expected)} weight tensors of the model class matched the weights file. "
               f"The FLOPs and memory follow the class's architecture, so check that the class file belongs to "
               f"these weights.")
    return notes, [warning]


# ----------------------------------------------------------------------------------------------------- analysis
def _one_line(value: Any, limit: int = 400) -> str:
    text = " ".join(str(value).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _check_shape(input_shape: Sequence[int]) -> tuple[int, ...]:
    try:
        dims = tuple(input_shape)
    except TypeError:
        dims = ()
    if not dims or any(isinstance(d, bool) or not isinstance(d, int) or d < 1 for d in dims):
        raise ValueError(f"the input shape must be a list of whole numbers of at least 1, such as 1,3,224,224; "
                         f"got {input_shape!r}")
    return dims


def _shape_text(shape: Sequence[int]) -> str:
    return "×".join(str(d) for d in shape)


def _precision(model: nn.Module) -> tuple[dict[str, str], int]:
    """The parameter dtype that holds most elements, as a contract precision, and its element size in bytes."""
    tensors = list(model.parameters()) or [t for t in model.state_dict().values() if isinstance(t, torch.Tensor)]
    counts: Counter[torch.dtype] = Counter()
    for tensor in tensors:
        if tensor.dtype in _PRECISION_BY_DTYPE:
            counts[tensor.dtype] += tensor.numel()
    if not counts:
        return {"value": "fp32", "basis": "the model has no parameters; float32 assumed (the probe input's dtype)"}, 4
    dtype, elements = counts.most_common(1)[0]
    basis = "dtype of the model parameters"
    total = sum(counts.values())
    if elements != total:
        basis += f" ({str(dtype).removeprefix('torch.')}: {100 * elements / total:.0f} % of the parameter elements)"
    return {"value": _PRECISION_BY_DTYPE[dtype], "basis": basis}, dtype.itemsize


def _needs_fp32_copy(model: nn.Module) -> bool:
    return any(t.is_floating_point() and t.dtype != torch.float32
               for t in itertools.chain(model.parameters(), model.buffers()))


def _type_name(module: nn.Module) -> str:
    return module.original_name if isinstance(module, torch.jit.ScriptModule) else type(module).__name__


def _uncounted_type(module: nn.Module) -> str | None:
    if isinstance(module, _UNCOUNTED):
        return type(module).__name__
    if type(module).__module__.startswith("torch.ao.nn.quantized") and hasattr(module, "weight"):
        return f"quantized {type(module).__name__}"
    return None


def _set_mha_fastpath(enabled: bool) -> bool:
    """Switch the fused MultiheadAttention/TransformerEncoder fast path and return the previous setting. With the
    fast path on (eval + no_grad), PyTorch's FLOP counter sees no FLOPs for attention."""
    backend = torch.backends.mha
    previous = backend.get_fastpath_enabled()
    backend.set_fastpath_enabled(enabled)
    return previous


class _LayerRecorder:
    """Forward hooks on the convolution and linear layers: one record per call, in call order."""

    def __init__(self, model: nn.Module, bytes_per_element: int) -> None:
        self.bytes_per_element = bytes_per_element
        self.records: list[dict[str, Any]] = []
        self.errors: list[str] = []
        self._names = {module: name for name, module in model.named_modules()}
        self._handles = []
        for module in model.modules():
            kind = next((name for name, cls in _HOOKED if isinstance(module, cls)), None)
            if kind is not None:
                self._handles.append(module.register_forward_hook(self._hook(kind), with_kwargs=True))

    def remove(self) -> None:
        for handle in self._handles:
            handle.remove()

    def _hook(self, kind: str):
        def hook(module: nn.Module, args: tuple, kwargs: dict, output: Any) -> None:
            try:
                self.records.append(self._record(module, kind, args, kwargs, output))
            except Exception as exc:
                self.errors.append(f"{self._names.get(module) or kind} ({kind}): {_one_line(exc, 160)}")
        return hook

    def _record(self, module: nn.Module, kind: str, args: tuple, kwargs: dict, output: Any) -> dict[str, Any]:
        inp = args[0] if args else next((v for v in kwargs.values() if isinstance(v, torch.Tensor)), None)
        out = output if isinstance(output, torch.Tensor) else None
        weight = module.weight
        if kind.startswith("ConvTranspose"):     # weight [C_in, C_out/groups, *k]: MACs per input element
            ops = 2 * inp.numel() * (weight.numel() // weight.shape[0])
        elif kind.startswith("Conv"):            # weight [C_out, C_in/groups, *k]: MACs per output element
            ops = 2 * out.numel() * (weight.numel() // weight.shape[0])
        else:                                    # Linear: in_features MACs per output element
            ops = 2 * out.numel() * module.in_features
        size = self.bytes_per_element
        input_bytes = inp.numel() * size if inp is not None else 0
        weight_bytes = weight.numel() * size
        output_bytes = out.numel() * size if out is not None else 0
        memory = input_bytes + weight_bytes + output_bytes
        return {
            "index": len(self.records),
            "name": self._names.get(module, ""),
            "type": kind,
            "input_shape": list(inp.shape) if inp is not None else None,
            "output_shape": list(out.shape) if out is not None else None,
            "ops": float(ops),
            "weight_bytes": float(weight_bytes),
            "input_bytes": float(input_bytes),
            "output_bytes": float(output_bytes),
            "memory_bytes": float(memory),
            "arithmetic_intensity": ops / memory if memory else None,
        }


def analyze_model(model: nn.Module, input_shape: Sequence[int]) -> dict[str, Any]:
    """Run one forward pass with a float32 zero input and count FLOPs and memory traffic (see the module docstring).

    The caller's model is never changed: a model with non-fp32 floating parameters is analysed on an fp32 copy,
    and train/eval flags and hooks are restored. A failing forward pass is reported, not raised; the counts then
    cover the layers that ran before the failure (``partial_analysis``).
    """
    shape = _check_shape(input_shape)
    precision, bytes_per_element = _precision(model)
    scripted = isinstance(model, torch.jit.ScriptModule)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        probe = copy.deepcopy(model).float() if _needs_fp32_copy(model) else model
    flags = {module: module.training for module in probe.modules()}
    recorder = None if scripted else _LayerRecorder(probe, bytes_per_element)
    fastpath = _set_mha_fastpath(False)
    forward_error: str | None = None
    try:
        probe.eval()
        device = next(itertools.chain(probe.parameters(), probe.buffers()), torch.empty(0)).device
        x = torch.zeros(shape, dtype=torch.float32, device=device)
        with torch.no_grad(), FlopCounterMode(display=False) as counter:
            try:
                probe(x)
            except Exception as exc:  # the user's model: report it, keep the partial counts
                forward_error = f"{type(exc).__name__}: {_one_line(exc)}"
        flop_total = float(counter.get_total_flops())
    finally:
        _set_mha_fastpath(fastpath)
        if recorder is not None:
            recorder.remove()
        for module, training in flags.items():
            module.training = training

    records = recorder.records if recorder is not None else []
    hook_ops = float(sum(r["ops"] for r in records))
    operations = flop_total if flop_total > 0 else hook_ops
    counted_types = [t for t in CONTRACT_LAYER_TYPES if any(r["type"] == t for r in records)]
    input_bytes = float(math.prod(shape) * bytes_per_element)
    memory_bytes = input_bytes + float(sum(r["weight_bytes"] + r["output_bytes"] for r in records))
    coverage = hook_ops / operations if operations > 0 else None
    if scripted:
        uncounted = {"ScriptModule": 1}
    else:
        uncounted = dict(Counter(t for t in map(_uncounted_type, model.modules()) if t is not None))
    has_conv3d = any(isinstance(m, _THREE_D) or (isinstance(m, torch.jit.ScriptModule)
                                                  and _type_name(m) in _THREE_D_NAMES) for m in model.modules())

    breakdown: dict[str, dict[str, Any]] = {}
    for r in records:
        entry = breakdown.setdefault(r["type"], {"type": r["type"], "count": 0, "ops": 0.0, "memory_bytes": 0.0})
        entry["count"] += 1
        entry["ops"] += r["ops"]
        entry["memory_bytes"] += r["memory_bytes"]

    result = {
        "operations": operations,
        "operations_hooks": hook_ops,
        "counted": {"ops": float(sum(r["ops"] for r in records if r["type"] in CONTRACT_LAYER_TYPES)),
                    "layer_types": counted_types},
        "memory_bytes": memory_bytes,
        "input_bytes": input_bytes,
        "input_shape": list(shape),
        "bytes_per_element": bytes_per_element,
        "params": _param_count(model),
        "precision": precision,
        "forward_ok": forward_error is None,
        "forward_error": forward_error,
        "partial_analysis": forward_error is not None or operations == 0,
        "coverage": coverage,
        "layers": records,
        "type_breakdown": sorted(breakdown.values(), key=lambda e: e["ops"], reverse=True),
        "uncounted_layer_types": uncounted,
        "has_conv3d": has_conv3d,
        "warnings": [],
    }
    result["warnings"] = _analysis_warnings(result, shape, scripted, recorder.errors if recorder else [])
    return result


def _analysis_warnings(result: dict[str, Any], shape: Sequence[int], scripted: bool,
                       hook_errors: list[str]) -> list[str]:
    notes: list[str] = []
    if result["forward_error"]:
        notes.append(f"The forward pass with a zero input of shape {_shape_text(shape)} stopped with an error "
                     f"({result['forward_error']}). The counts cover only the layers that ran before it, so the "
                     f"analysis is partial.")
    if scripted:
        total = ("The FLOP total comes from PyTorch's FLOP counter." if result["operations"] > 0
                 else "PyTorch's FLOP counter found no FLOPs either.")
        notes.append("This is a TorchScript model: VeloArch cannot attach its per-layer hooks to it, so there is no "
                     "layer table, the memory traffic covers only the input, and a hand-over has nothing to "
                     f"cross-check. {total}")
    elif result["uncounted_layer_types"]:
        uncounted = result["uncounted_layer_types"]
        listed = ", ".join(f"{n} {t}" for t, n in sorted(uncounted.items()))
        quantized = (" Quantized layers are not counted at all."
                     if any(t.startswith("quantized ") for t in uncounted) else "")
        notes.append(f"The layer table does not cover these layers: {listed}. Their matrix products are in the FLOP "
                     f"total where PyTorch's FLOP counter sees them.{quantized}")
    if result["forward_ok"] and result["operations"] == 0:
        notes.append("No FLOPs were counted: the model ran, but no convolution or matrix product was recognised. "
                     "Check the input shape.")
    coverage = result["coverage"]
    if not scripted and coverage is not None and coverage < COVERAGE_WARNING:
        notes.append(f"The layer table covers {coverage:.0%} of the FLOPs PyTorch counted; the rest comes from "
                     f"operations without a layer record (for example matrix products in attention or functional "
                     f"calls).")
    if hook_errors:
        shown = "; ".join(hook_errors[:3]) + ("; …" if len(hook_errors) > 3 else "")
        notes.append(f"{len(hook_errors)} layer call(s) could not be measured and are missing from the table: "
                     f"{shown}.")
    return notes


def analyze_file(weights_path: str | Path, code_path: str | Path | None = None,
                 input_shape: Sequence[int] = (1, 3, 224, 224), allow_code: bool = True) -> dict[str, Any]:
    """Load a model file and analyse it: ``analyze_model``'s result plus ``load_method`` and ``load_notes``."""
    loaded = _load(weights_path, code_path, allow_code)
    result = analyze_model(loaded.model, input_shape)
    result["load_method"] = loaded.method
    result["load_notes"] = loaded.notes
    result["warnings"] = loaded.warnings + result["warnings"]
    return result
