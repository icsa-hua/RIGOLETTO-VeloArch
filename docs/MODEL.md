# The VeloArch analytical model

VeloArch estimates how a neural network runs on a hardware target without running it there. It measures the model
once (FLOPs and memory traffic, layer by layer) and applies the roofline model to each target. Every number comes
from the formulas below. This page is the reference; the in-app **Guide › Analysis concepts** explains the same
terms in plain words.

The code is in `veloarch/analysis.py` (measuring a model) and `veloarch/roofline.py` (the hardware model and the
evaluation; pure Python).

## 1. Conventions

| Quantity | Unit | Convention |
| --- | --- | --- |
| Operations | FLOP | One multiply-accumulate (MAC) = **2 FLOPs**. This is a counting convention (multiply + add), not a standard. |
| Memory traffic | byte | Bytes moved between memory and the compute units; decimal prefixes (1 MB = 10⁶ B). |
| Hardware compute | MAC units | `parallel_units` counts MAC units, each finishing one MAC per clock cycle. For a GPU enter its FP32 (CUDA) cores: each does one fused multiply-add per cycle. |
| Energy | J | `energy_per_op` is joules per FLOP; `energy_per_byte` joules per byte of memory traffic. |
| Input shape | elements | Batch first (`B × C × H × W`). Every count covers the whole input, batch included. |

## 2. Measuring a model

VeloArch loads the model in a separate worker process and runs **one forward pass** with an all-zero float32 input of
the given shape, under `torch.no_grad()`. Models stored in fp16 or bf16 are analysed on an fp32 copy; the caller's
model is never changed. Two counters run during that pass:

1. **Forward hooks** on `Conv1d/2d/3d`, `ConvTranspose1d/2d/3d` and `Linear` record every call: input and output
   shapes, FLOPs, weight bytes, input bytes and output bytes. They give the layer table and the per-layer roofline.
2. **PyTorch's FLOP counter** (`torch.utils.flop_counter.FlopCounterMode`) counts every operator it knows, including
   matrix products the hooks cannot attribute to a layer (attention, functional calls, recurrent layers). The
   fused fast path of `nn.MultiheadAttention` is switched off for the pass, otherwise its FLOPs would be missed.

### 2.1 FLOPs per layer (hooks)

```
Conv (1-D, 2-D, 3-D):   FLOPs = 2 × B × out_spatial × (C_in / groups) × C_out × kernel_size
ConvTranspose:          FLOPs = 2 × B × in_spatial  × C_in × (C_out / groups) × kernel_size
Linear:                 FLOPs = 2 × rows × in_features × out_features,   rows = input elements / in_features
```

`out_spatial` / `in_spatial` are the products of the output / input spatial dimensions; `kernel_size` is the product
of the kernel dimensions. Convolutions are counted from their output size, transposed convolutions from their
input size. A Linear layer on a `B × tokens × features` input counts `B × tokens` rows.

### 2.2 The totals

| Field | Meaning |
| --- | --- |
| `operations` | FLOPs used by the roofline: the FLOP counter's total when it is above 0, otherwise the hooks' total. |
| `operations_hooks` | Σ FLOPs of the hooked layers. |
| `counted.ops` | Σ FLOPs of `Conv1d`, `Conv2d` and `Linear` only: the value the exploration engine cross-checks after attaching. |
| `coverage` | `operations_hooks / operations`. Below 0.95 a warning names the layer types whose FLOPs are only in the total. |
| `memory_bytes` | input tensor bytes + Σ over hooked layer calls of (weight bytes + output bytes). |
| `params`, `precision` | parameter count, and the dtype of the parameters (fp32, fp16, bf16, int8, …). |
| `partial_analysis` | true when the forward pass failed or no FLOPs were counted; the totals are then incomplete. |

Bytes per element follow the dtype of the model's parameters (fp32 4, fp16 and bf16 2, int8 1). Weight bytes count
the weight tensor of each layer call (a layer called twice counts twice); bias, normalisation, pooling, activation
and element-wise layers are not counted. The memory traffic is therefore an estimate of the main traffic: the
weights read once per call and every hooked layer's output written once, plus the network input.

### 2.3 Golden values

These are exact and covered by the test suite (`tests/test_analysis.py`):

| Model | Input | FLOPs | Memory traffic | Arithmetic intensity |
| --- | --- | ---: | ---: | ---: |
| torchvision ResNet-18 | 1×3×224×224 | 3,628,146,688 | 57,256,608 B | 63.4 FLOP/B |
| SimpleUNet (sample) | 1×3×256×256 | 18,522,046,464 (of which 805,306,368 in ConvTranspose) | – | – |

## 3. Describing hardware

```
peak compute  P = 2 × parallel_units × frequency          FLOP/s
ridge point   R = P / memory_bandwidth                    FLOP/B
```

The presets (`veloarch/roofline.py`, `GET /api/architectures`):

| Preset | MAC units | Clock | Peak | Bandwidth | Ridge | Energy/FLOP | Energy/byte | Values |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| VPU | 256 | 1.0 GHz | 512 GFLOP/s | 50 GB/s | 10.2 | 2.0 pJ | 5 pJ | illustrative |
| NPU | 1024 | 1.0 GHz | 2.05 TFLOP/s | 100 GB/s | 20.5 | 1.0 pJ | 3 pJ | illustrative |
| VPU+DVFS | 256 | 0.7 GHz | 358 GFLOP/s | 50 GB/s | 7.17 | 0.98 pJ | 5 pJ | illustrative |
| GTX 1060 | 1280 | 1.708 GHz | 4.37 TFLOP/s | 192 GB/s | 22.8 | 25.9 pJ | 35 pJ | public specifications |

The VPU, NPU and VPU+DVFS presets are generic embedded accelerators with illustrative 28 nm-class values. They are
meant for comparison, not as data sheets. VPU+DVFS is the VPU at 0.7 × its clock with the voltage scaled in
proportion (section 5).

**GTX 1060 energy per FLOP.** The board's 120 W TDP includes memory power, so it cannot all be charged to arithmetic
when memory energy is added separately. VeloArch takes the power left after the memory streams at full bandwidth and
spreads it over the peak FLOP rate:

```
energy_per_op = (TDP − bandwidth × energy_per_byte) / P
              = (120 W − 192 GB/s × 35 pJ/B) / (2 × 1280 × 1.708 GHz) = 25.9 pJ/FLOP
```

With this value the average power of any workload stays at or below the TDP: compute and memory each reach their
share only at full rate, and a workload cannot run both above their peaks.

## 4. Evaluating a model on hardware

For a model with `F` FLOPs and `M` bytes of memory traffic on hardware with peak `P` and bandwidth `BW`:

```
compute time        t_c = F / P
memory time         t_m = M / BW
latency (ideal)     L   = max(t_c, t_m)
bottleneck              = compute if t_c ≥ t_m (equivalently AI ≥ R), memory otherwise
arithmetic intensity AI = F / M
attainable              = min(P, AI × BW)
utilisation             = attainable / P
bound ratio             = AI / R
throughput              = F / L
energy              E   = F × energy_per_op + M × energy_per_byte
average power           = E / L
```

Edge cases: when `M = 0` and `F > 0` the model is compute-bound (AI is infinite); when both are 0 the latency is 0
and the bottleneck "unknown". Every non-finite value is reported as `null`.

**Latency layer by layer.** The ideal latency assumes compute and memory traffic overlap perfectly over the whole
model, so a memory-bound layer hides inside a compute-bound total. When the model has a layer table, VeloArch also
bounds each hooked layer on its own and adds them up, without fusion:

```
L_layers = Σ_l max(F_l / P, (in_l + w_l + out_l) / BW) + max(0, F − Σ_l F_l) / P
```

`in_l`, `w_l`, `out_l` are the layer's input, weight and output bytes; FLOPs outside the hooked layers run at the
peak. The two latencies bracket a good implementation: the ideal one is optimistic, the layer-by-layer one is the
cautious, unfused estimate. Neither includes launch overheads, synchronisation or imperfect memory access.

### 4.1 Worked example: ResNet-18 at 1×3×224×224

| Preset | Latency (ideal) | Latency (layer by layer) | Energy | Average power | Bottleneck |
| --- | ---: | ---: | ---: | ---: | --- |
| VPU | 7.09 ms | 7.13 ms | 7.54 mJ | 1.06 W | compute |
| NPU | 1.77 ms | 1.80 ms | 3.80 mJ | 2.14 W | compute |
| VPU+DVFS | 10.1 ms | 10.2 ms | 3.84 mJ | 0.38 W | compute |
| GTX 1060 | 0.830 ms | 0.846 ms | 96.0 mJ | 116 W | compute |

On the VPU: `t_c = 3.628 GFLOP / 512 GFLOP/s = 7.09 ms`, `t_m = 57.3 MB / 50 GB/s = 1.15 ms`, so the model is
compute-bound and `L = 7.09 ms`; `E = 3.628e9 × 2 pJ + 57.3e6 × 5 pJ = 7.26 + 0.29 = 7.54 mJ`.

## 5. DVFS

Dynamic power is `P_dyn = α × C × V² × f`, so the dynamic energy of one operation is `P_dyn / f ∝ V²`. If the voltage
scales in proportion to the clock, energy per operation scales with `f²`:

```
VPU+DVFS: energy_per_op = 2.0 pJ × 0.7² = 0.98 pJ,   clock = 0.7 × 1 GHz
```

This is the ideal rule: real voltages stop falling near the threshold voltage, and leakage energy per operation grows
as the clock falls, so the rule flatters DVFS. `PowerModel.apply_dvfs(arch, scale)` applies it to any architecture.

## 6. Limits of the model

- The roofline assumes ideal conditions: every unit busy, perfect overlap (ideal latency), no kernel-launch overhead,
  no cache effects beyond the counted traffic. Real latency can be several times higher, especially on GPUs at
  batch 1; dedicated accelerators with fixed pipelines come closer.
- Memory traffic counts weights and outputs of convolution and linear layers plus the input, not every tensor.
- Utilisation is 100 % for any compute-bound model on the whole-model roofline; compare the layer-by-layer latency to
  see the memory-bound layers.
- Energy values of the illustrative presets are for comparison. Replace them with measured or data-sheet values for
  decisions.
- The exploration engine (AIrchitec) uses its own, more detailed models of complete systems; its latency for the same
  model differs from VeloArch's roofline because it models other things (host core, several engines, memories,
  interconnect, offload costs, operating points).

## 7. Changes in 2.0 (results differ from 1.x)

| Change | Effect on results |
| --- | --- |
| **MAC units.** `parallel_units` now counts MAC units and the peak is `2 × units × clock` for every target. 1.x used `units × clock` for the VPU and NPU but `cores × 2 × clock` for the GPU. | VPU, NPU and VPU+DVFS peaks double and ridge points double; **compute-bound latencies on them halve** (ResNet-18 on the VPU: 14.2 ms → 7.09 ms). The GTX 1060's latency does not change. Custom architectures from 1.x that followed the old README (`cores × 2` for GPUs) must be re-entered with the plain core count. |
| **GTX 1060 energy per FLOP** from the TDP minus memory power (section 3) instead of TDP / peak. | Energy falls from 27.4 to 25.9 pJ/FLOP; ResNet-18 from 101.4 mJ (122 W average, above the 120 W TDP) to 96.0 mJ (116 W). |
| **ConvTranspose layers** are counted (FLOPs from the input size, weights and outputs in the traffic). | Segmentation and generative decoders gain their upsampling FLOPs (SimpleUNet: +805 MFLOP). |
| **FLOP counter cross-check.** The total comes from PyTorch's FLOP counter, which also sees attention, functional matrix products and recurrent layers; the hooks give the layer table. Coverage below 95 % is reported. | Transformers and other models with uncounted operators get realistic totals instead of zero or partial counts. |
| **Memory traffic** includes the network input and uses the parameters' element size (fp16 2 bytes) instead of always 4 bytes. | ResNet-18 traffic grows by 0.6 MB (the input); fp16 models move half the bytes. |
| **Partial flag.** `partial_analysis` is true only when the forward pass failed or nothing was counted; errors are reported in plain words instead of being swallowed. | No silent zeros. |
| **Layer-by-layer latency** is reported next to the ideal latency (section 4). | A cautious bound that shows memory-bound layers. |
| **Average power** is reported (`avg_power_w = energy / latency`). | — |
| **Bottleneck with no memory traffic** is "compute" (was "unknown"); every non-finite value is `null`. | — |

## References

- S. Williams, A. Waterman, D. Patterson. “Roofline: an insightful visual performance model for multicore
  architectures”. Communications of the ACM 52(4), 65–76, 2009.
- PyTorch documentation: `torch.utils.flop_counter.FlopCounterMode`.
- NVIDIA GeForce GTX 1060 6 GB specifications (1280 CUDA cores, 1708 MHz boost clock, 192 GB/s GDDR5, 120 W).
- M. Horowitz. “Computing's energy problem (and what we can do about it)”. ISSCC 2014: orders of magnitude of
  arithmetic and memory-access energy, useful to judge the illustrative presets.
