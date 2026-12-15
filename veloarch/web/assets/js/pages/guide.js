/**
 * Guide (#/guide, #/guide/<section>): how VeloArch takes a model to an architecture recommendation, the six study
 * steps, how to read the results, the library, the concepts behind the numbers (analysis and exploration), FAQ and
 * troubleshooting, keyboard and tips.
 *
 * Addresses
 *   #/guide                              the first section ("How it works")
 *   #/guide/<section>                    one section: how-it-works | steps | results | library | analysis |
 *                                        exploration | faq | tips
 *   #/guide/<section>?term=<id>          scrolls to a term, a group or a question (e.g. #/guide/analysis?term=roofline,
 *                                        #/guide/steps?term=step-3, #/guide/faq?term=not-installed). Other pages may
 *                                        link here to explain a word.
 *
 * Everything on this page is VeloArch's own text. Exploration-engine concepts are explained generically; nothing of
 * the engine's data is shown here, except the preset hardware table, which is read live from GET /api/architectures.
 */
import { html, useEffect, useMemo, useRef, useState } from "../lib/preact.js";
import { navigate, useDocumentTitle } from "../lib/router.js";
import { useApi } from "../lib/api.js";
import { useApp } from "../lib/store.js";
import { Button, Callout, ErrorPanel, Icon, Loading, PageHeader, SearchInput, Select, Table, cx, useMediaQuery } from "../lib/components.js";
import {
  fmtByteRate,
  fmtBytes,
  fmtEnergy,
  fmtFlopRate,
  fmtFlops,
  fmtFreq,
  fmtInt,
  fmtIntensity,
  fmtNum,
  fmtPower,
  fmtTime,
} from "../lib/format.js";

// ------------------------------------------------------------------------------------------------ text helpers
const RICH = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;

/** Inline markup of the guide's own strings: **bold**, `code` and [label](#/address) (internal links only). */
function rich(text) {
  return String(text)
    .split(RICH)
    .map((part, i) => {
      if (!part) return null;
      if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) return html`<strong key=${i}>${part.slice(2, -2)}</strong>`;
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return html`<code key=${i} class="g-code">${part.slice(1, -1)}</code>`;
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
      if (link) return link[2].startsWith("#/") ? html`<a key=${i} href=${link[2]}>${link[1]}</a>` : link[1];
      return part;
    });
}

/** The same strings as plain text (for search). */
function plainText(text) {
  return String(text || "")
    .replace(/\*\*|`/g, "")
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1");
}

const Paras = ({ items }) => (items || []).map((p, i) => html`<p key=${i}>${rich(p)}</p>`);
const List = ({ items, ordered }) =>
  ordered
    ? html`<ol class="g-list">${items.map((t, i) => html`<li key=${i}>${rich(t)}</li>`)}</ol>`
    : html`<ul class="g-list">${items.map((t, i) => html`<li key=${i}>${rich(t)}</li>`)}</ul>`;

function useElementWidth(ref) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver !== "function") return undefined;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return width;
}

// ------------------------------------------------------------------------------------------------ sections
const SECTIONS = [
  { id: "how-it-works", label: "How it works", icon: "compass", lead: "From a PyTorch model to an architecture recommendation, in one study." },
  { id: "steps", label: "The six steps", icon: "list-ordered", lead: "What you do in each step of a study, and what you get back." },
  { id: "results", label: "Reading the results", icon: "chart-scatter", lead: "How to read the hardware comparison of step 2 and the recommendation of step 5." },
  { id: "library", label: "The library", icon: "library", lead: "Reference data and advanced tools, shared by all studies." },
  { id: "analysis", label: "Analysis concepts", icon: "calculator", lead: "The words and formulas behind the model analysis and the roofline estimates." },
  { id: "exploration", label: "Exploration concepts", icon: "telescope", lead: "The words you meet in use cases, explorations and recommendations." },
  { id: "faq", label: "FAQ and troubleshooting", icon: "circle-help", lead: "Answers to common questions, and what to do when something does not work." },
  { id: "tips", label: "Keyboard and tips", icon: "keyboard", lead: "Shortcuts and small habits that make the work faster." },
];
const SECTION_IDS = new Set(SECTIONS.map((s) => s.id));
const guideHref = (section, term) => `#/guide/${section}${term ? `?term=${encodeURIComponent(term)}` : ""}`;

// ------------------------------------------------------------------------------------------------ the six steps
const STEPS = [
  {
    n: 1,
    id: "model",
    title: "Model",
    lead: "Add the model and let VeloArch measure it.",
    youDo: [
      "**Upload** the model file (`.pt` or `.pth`), or **Try a sample** and press **Analyse**. Inside a study, **Change model** also offers a model you analysed before.",
      "Give the input shape, batch first, for example `1,3,224,224`. The task type offers common shapes.",
      "Open **Class file (.py)** and add it when the model file holds only weights, or a model class of your own.",
    ],
    youGet: [
      "Four numbers: operations (FLOPs), memory traffic, arithmetic intensity and parameters.",
      "A chart of the operations by layer type. The layer table, precision and source are in the closed **Layers** and **Source** sections.",
      "One warning line when part of the model could not be measured; the details are in the report.",
    ],
    note: "VeloArch runs one forward pass with an all-zero input in a separate worker process, with a time limit. The model is never trained and nothing is sent elsewhere. Choosing another model later resets steps 3 to 5; you are asked first.",
  },
  {
    n: 2,
    id: "hardware",
    title: "Hardware",
    lead: "Estimate how the model runs on the hardware you choose.",
    youDo: [
      "Choose one or more targets: the presets, or your own hardware with **New architecture** (MAC units, clock, memory bandwidth, energy per FLOP and per byte).",
      "Read the **Results** table (**Columns** adds more) and switch the chart between the **Roofline** and one number at a time.",
    ],
    youGet: [
      "Latency (ideal and layer by layer), energy, average power, throughput, utilisation and the bottleneck, for every target.",
      "CSV and JSON exports of the table.",
    ],
    note: "The selection is saved with the study and appears in the report. This step does not need the exploration engine.",
  },
  {
    n: 3,
    id: "usecase",
    title: "Use case",
    lead: "Tell the exploration engine which application your model serves.",
    youDo: [
      "Pick a use case card. The panel shows its budgets; **Use-case details** lists what it requires and the workloads it assumes today.",
      "**Use my model:** **Replace** (the default) makes your model the use case's AI workload and sets the AI workloads it assumed aside. **Add** explores your model next to them.",
      "Give the **Rate** (inferences per second) and, if there is one, the **Deadline** (ms). When your model replaces a workload, its values are filled in; the ⓘ says where they came from. Precision is under **Advanced**.",
      "Press **Attach model**.",
    ],
    youGet: [
      "Your model as the primary AI workload of the use case, in the study data.",
      "Under **Attach details**: a cross-check of the FLOPs counted by VeloArch and by the exploration engine, and any operator the engine could not read.",
      "**Download package**: the model package (`model.onnx` and `handoff.json`).",
    ],
    note: "Attaching exports the model to ONNX, lets the exploration engine check and import it, and assigns it to the use case. Base data is never changed. Choosing another use case later detaches the model and resets the exploration; you are asked first.",
  },
  {
    n: 4,
    id: "explore",
    title: "Exploration",
    lead: "Let the exploration engine search the design space.",
    youDo: [
      "Check the summary line: the use case, your model and the other workloads, and the design-space profile (Quick or Full, set in [Settings](#/settings)). **Advanced** holds the sensitivity (Monte Carlo) samples and the seed.",
      "Optional: **Add your IP** to describe a block of your own; the exploration then builds designs with it.",
      "Press **Run exploration**.",
    ],
    youGet: [
      "One progress bar with the stage, the counts and the elapsed time. You can cancel.",
      "When it finishes, the app opens the results.",
    ],
    note: "The exploration runs on the server: you may leave the page or reload it, and it picks the running exploration up again. Quick takes seconds. Full searches the complete space and can take minutes the first time.",
  },
  {
    n: 5,
    id: "results",
    title: "Results",
    lead: "See the recommended architecture, the alternatives and the details.",
    youDo: [
      "Read the **Recommendation** first, then look at the **Alternatives** and the **Details**.",
      "Select up to three designs to compare them side by side.",
    ],
    youGet: [
      "The recommended architecture, whether it meets every requirement and four key numbers. Why it ranks first, what would change it, robustness and trust open on a click.",
      "**With your IP**: the best designs that use the IP you added on the Exploration step.",
      "How your model runs on the recommended architecture, next to the roofline estimate of step 2.",
    ],
    note: "[Reading the results](#/guide/results) explains every part of this page.",
  },
  {
    n: 6,
    id: "report",
    title: "Report",
    lead: "One document for the whole study.",
    youDo: ["Untick the parts you do not need under **Contents**, then **Save as PDF** or **Download Markdown**."],
    youGet: [
      "Everything the steps keep short, in full: the model analysis with every layer and warning, the roofline table, the use case, the attach cross-check, the exploration settings, the recommendation with its reasons and the engine's own report parts.",
      "A PDF (through the print view) or a Markdown file.",
    ],
    note: "Without the exploration engine the report holds the VeloArch part only.",
  },
];

// ------------------------------------------------------------------------------------------------ analysis concepts
const RESNET18 = { ops: 3628146688, bytes: 57256608 }; // VeloArch's own golden values (torchvision ResNet-18, 1×3×224×224)

const ANALYSIS_GROUPS = [
  {
    id: "group-model",
    title: "Your model",
    intro: "What VeloArch measures when it analyses a model.",
    terms: [
      {
        id: "flops",
        name: "FLOPs (operations)",
        unit: "floating-point operations · 1 GFLOP = 10⁹ FLOPs",
        body: [
          "Every multiplication or addition on a number is one floating-point operation. A convolution does millions of them, so VeloArch adds them up over the whole network. The total says how much arithmetic one inference needs.",
          "VeloArch counts the FLOPs of every operator with PyTorch's FLOP counter, and the FLOPs of every convolution and linear layer with its own formulas. The two totals are compared as a check.",
        ],
        formula: [
          "Conv:          FLOPs = 2 × B × H_out × W_out × (C_in / groups) × C_out × K_h × K_w",
          "ConvTranspose: FLOPs = 2 × B × H_in × W_in × C_in × (C_out / groups) × K_h × K_w",
          "Linear:        FLOPs = 2 × rows × in_features × out_features",
        ],
        tip: "ResNet-18 on a 224×224 image needs about 3.63 GFLOP. A transformer such as GPT-2 medium needs about 0.7 GFLOP per token.",
      },
      {
        id: "macs",
        name: "MACs",
        unit: "multiply-accumulate operations · 1 MAC = 2 FLOPs",
        body: [
          "A multiply-accumulate multiplies two numbers and adds the result to a running total. It is the basic step of neural-network arithmetic, and hardware is usually built from MAC units.",
          "Counting a MAC as 2 FLOPs is a convention, used throughout VeloArch. Model sizes are often quoted in GMACs: double them to get GFLOPs.",
        ],
        formula: ["1 MAC = 1 multiply + 1 add = 2 FLOPs"],
      },
      {
        id: "memory-traffic",
        name: "Memory traffic",
        unit: "bytes moved between memory and the processor · 1 MB = 10⁶ bytes",
        body: [
          "Data must be loaded before it can be computed on. VeloArch counts the network's input, and for every convolution and linear layer its weights and its output.",
          "Bytes per value follow the precision of the model's parameters: 4 for fp32, 2 for fp16 or bf16, 1 for int8. Normalisation, pooling and activation layers are not counted, so this is an estimate of the main traffic, not of every byte.",
        ],
        formula: ["memory = input + Σ layers (weights + outputs) × bytes per value"],
      },
      {
        id: "input-shape",
        name: "Input shape",
        unit: "batch × channels × height × width",
        body: [
          "The shape of the data for one forward pass. B is the batch size (1 for the latency of a single input), C the number of channels (3 for colour images), H × W the resolution.",
          "Larger inputs mean more FLOPs, more memory traffic and a longer latency.",
        ],
        tip: "Image classifiers commonly use 224×224; object detectors 320×320 or 640×640.",
      },
      {
        id: "arithmetic-intensity",
        name: "Arithmetic intensity",
        unit: "FLOPs per byte (FLOP/B)",
        body: [
          "The work done for every byte moved. A high value means the model is compute-heavy; a low value means it is memory-hungry. Together with the hardware's ridge point it predicts the bottleneck.",
        ],
        formula: ["arithmetic intensity = FLOPs / memory traffic"],
        tip: "ResNet-18 reaches about 63 FLOP/B, which is compute-dense. An embedding lookup is closer to 1 FLOP/B.",
      },
      {
        id: "precision",
        name: "Precision",
        unit: "fp32 · fp16 · bf16 · int8",
        body: [
          "The number format of the model's parameters, read from the file. It sets the bytes per value in the memory traffic. When you attach the model to a use case you can state the precision it will be deployed in, with where that statement comes from.",
        ],
      },
      {
        id: "partial-analysis",
        name: "Partial analysis and coverage",
        unit: "how complete the measurement is",
        body: [
          "An analysis is **partial** when the forward pass failed or no FLOPs were counted. Its numbers are incomplete: check the input shape and the warnings.",
          "**Coverage** is the share of all FLOPs that falls in the layers VeloArch measures one by one (convolutions and linear layers). Attention products, recurrent layers and other operators count in the total but not in the layer table; a warning names them when the coverage is low.",
        ],
      },
    ],
  },
  {
    id: "group-hardware",
    title: "Hardware",
    intro: "What describes a hardware target, and what follows from it.",
    presets: true,
    terms: [
      {
        id: "mac-units",
        name: "MAC units",
        unit: "count · parallel_units in the API",
        body: [
          "The number of multiply-accumulate units that work at the same time, each finishing one MAC (2 FLOPs) per clock cycle. For an embedded accelerator it is the width of its MAC array.",
          "For a GPU, enter its FP32 cores (CUDA cores): each does one fused multiply-add per cycle. Do not double them; VeloArch counts the 2 FLOPs itself.",
        ],
        formula: ["VPU preset: 256 MAC units × 2 × 1 GHz = 512 GFLOP/s", "GTX 1060:   1280 cores × 2 × 1.708 GHz = 4.37 TFLOP/s"],
      },
      {
        id: "clock",
        name: "Clock",
        unit: "Hz · 1 GHz = 10⁹ cycles per second",
        body: ["How many cycles the hardware runs per second. A faster clock means more compute per second, and more power."],
      },
      {
        id: "memory-bandwidth",
        name: "Memory bandwidth",
        unit: "bytes per second (GB/s)",
        body: [
          "The fastest rate at which data can flow between memory and the processor. When the processor waits for data, bandwidth is the bottleneck.",
        ],
        tip: "Embedded LPDDR4x or LPDDR5 interfaces give tens of GB/s; the GTX 1060's GDDR5 gives 192 GB/s.",
      },
      {
        id: "energy-per-flop",
        name: "Energy per FLOP",
        unit: "joules per FLOP (pJ = 10⁻¹² J)",
        body: [
          "The energy of one arithmetic operation. It depends on the process node, the voltage and the design.",
          "For the GTX 1060 it is derived from the board power: the power left after the memory streams at full bandwidth, spread over the peak FLOP rate. This keeps the average power of any model at or below the 120 W TDP.",
        ],
        formula: ["GTX 1060: (120 W − 192 GB/s × 35 pJ/B) / 4.37 TFLOP/s = 25.9 pJ per FLOP"],
      },
      {
        id: "energy-per-byte",
        name: "Energy per byte",
        unit: "joules per byte of memory traffic",
        body: [
          "The energy of moving one byte between memory and the processor. In memory-bound models it can cost more than the arithmetic.",
        ],
        tip: "The preset values (5 pJ/B for the VPU, 3 pJ/B for the NPU, 35 pJ/B for the GTX 1060) are estimates for comparison; replace them with your own figures when you have them.",
      },
      {
        id: "peak-compute",
        name: "Peak compute",
        unit: "FLOP/s",
        body: ["The most the hardware can compute per second, with every unit busy on every cycle. No model can go faster."],
        formula: ["peak compute = 2 × MAC units × clock"],
      },
      {
        id: "ridge-point",
        name: "Ridge point",
        unit: "FLOP/B, like arithmetic intensity",
        body: [
          "The arithmetic intensity at which the hardware switches from memory-bound to compute-bound. A model above the ridge point is limited by compute; below it, by memory bandwidth.",
        ],
        formula: ["ridge point = peak compute / memory bandwidth", "VPU: 512 GFLOP/s / 50 GB/s = 10.2 FLOP/B"],
      },
      {
        id: "presets",
        name: "Preset hardware",
        unit: "ready-made targets",
        body: [
          "The VPU, NPU and VPU+DVFS presets are generic, illustrative embedded accelerators. The GTX 1060 uses NVIDIA's public specifications. Presets cannot be changed; duplicate one to make your own.",
        ],
      },
    ],
  },
  {
    id: "group-results",
    title: "Results",
    intro: "What VeloArch reports for a model on a hardware target.",
    example: true,
    terms: [
      {
        id: "latency",
        name: "Latency (ideal)",
        unit: "seconds per inference",
        body: [
          "The time for one inference on the whole-model roofline: the larger of the compute time and the memory time. It assumes compute and memory traffic overlap perfectly, so it is a lower bound.",
        ],
        formula: ["compute time = FLOPs / peak compute", "memory time  = memory traffic / bandwidth", "latency      = max(compute time, memory time)"],
      },
      {
        id: "latency-layerwise",
        name: "Latency (layer by layer)",
        unit: "seconds per inference",
        body: [
          "Each measured layer is bounded on its own, with its input, weights and output read from memory, and the layer times are added. Nothing is fused, so this is the cautious estimate. FLOPs outside the measured layers are added at the peak rate.",
          "A real implementation usually lands between the two latencies, or above them on hardware with large overheads.",
        ],
        formula: ["latency = Σ layers max(FLOPs / peak, (input + weights + output) / bandwidth) + remaining FLOPs / peak"],
      },
      {
        id: "energy",
        name: "Energy",
        unit: "joules per inference",
        body: ["The arithmetic and the data movement of one inference. In memory-bound models the data movement can dominate."],
        formula: ["energy = FLOPs × energy per FLOP + memory traffic × energy per byte"],
      },
      {
        id: "average-power",
        name: "Average power",
        unit: "watts",
        body: ["The energy of one inference divided by its latency: the power drawn while the model runs back to back."],
        formula: ["average power = energy / latency"],
      },
      {
        id: "throughput",
        name: "Throughput",
        unit: "FLOP/s actually achieved",
        body: ["The FLOP rate the model reaches. It approaches the peak when compute-bound and is limited to arithmetic intensity × bandwidth when memory-bound."],
        formula: ["throughput = FLOPs / latency"],
      },
      {
        id: "bottleneck",
        name: "Bottleneck",
        unit: "compute or memory",
        body: [
          "**Compute-bound**: the arithmetic units are the limit. **Memory-bound**: the units wait for data.",
          "To help a memory-bound model, raise the bandwidth or make the model do more work per byte (larger batches, fused layers, smaller number formats).",
        ],
        formula: ["compute-bound when arithmetic intensity ≥ ridge point, memory-bound otherwise"],
      },
      {
        id: "bound-ratio",
        name: "Bound ratio",
        unit: "× (no unit)",
        body: ["How far the model sits from the ridge point. 12× means its arithmetic intensity is twelve times the ridge point (clearly compute-bound); 0.2× means a fifth of it (memory-bound). Near 1× the model is balanced."],
        formula: ["bound ratio = arithmetic intensity / ridge point"],
      },
      {
        id: "utilisation",
        name: "Utilisation",
        unit: "% of peak compute",
        body: [
          "The share of the peak compute the model can use. Compute-bound models reach 100 % on the whole-model roofline; memory-bound models stay below.",
          "Utilisation shows how well the hardware's compute is used, not how good the hardware is for the model: compare latency, energy and power first. Low utilisation means paying for compute that sits idle.",
        ],
        formula: ["attainable = min(peak compute, arithmetic intensity × bandwidth)", "utilisation = attainable / peak compute"],
      },
    ],
  },
  {
    id: "group-ideas",
    title: "Core ideas",
    intro: "The model behind every number, and its limits.",
    terms: [
      {
        id: "roofline",
        name: "The roofline model",
        unit: "Williams, Waterman and Patterson, 2009",
        figure: "roofline",
        body: [
          "A picture of what limits performance. The x-axis is arithmetic intensity, the y-axis the performance reached; both are logarithmic. The slanted part is the memory limit (its slope is the bandwidth), the flat part the compute limit (the peak). They meet at the ridge point.",
          "VeloArch places your model on the roofline of each hardware target and derives latency, energy and utilisation from it.",
        ],
      },
      {
        id: "dvfs",
        name: "DVFS",
        unit: "dynamic voltage and frequency scaling",
        body: [
          "Lowering the clock and the voltage together when full speed is not needed. Dynamic power grows with the square of the voltage times the clock, so energy per operation grows with the square of the voltage.",
          "If the voltage scales with the clock, energy per operation scales with the square of the clock. The VPU+DVFS preset is the VPU at 0.7 × its clock: slower, with about half the energy per FLOP. This ideal rule ignores leakage, so it flatters DVFS.",
        ],
        formula: ["dynamic power P = α × C × V² × f", "energy per FLOP = P / f ∝ V²   (with V ∝ f: ∝ f²)", "VPU+DVFS: 2.0 pJ × 0.7² = 0.98 pJ per FLOP"],
      },
      {
        id: "conv-layers",
        name: "Convolution layers",
        unit: "Conv1d, Conv2d, ConvTranspose",
        body: [
          "A small kernel slides over the input and computes a dot product at every position. Convolutions hold most of the FLOPs of vision models.",
          "Transposed convolutions (used to upsample, for example in segmentation decoders) are counted from their input size. 3-D convolutions are counted too, but a model that uses them cannot be attached to a use case.",
        ],
      },
      {
        id: "linear-layers",
        name: "Linear layers",
        unit: "matrix multiplication",
        body: [
          "A layer that multiplies its input by a weight matrix: classifier heads, and most of a transformer's feed-forward and projection blocks. With inputs of more than two dimensions, every leading dimension counts as a row (batch × tokens, for example).",
        ],
      },
      {
        id: "analytical",
        name: "Why analytical",
        unit: "formulas, not measurements",
        body: [
          "Formulas let you evaluate hardware you do not own, or that does not exist yet, and compare many options in a moment. The price: ideal conditions are assumed, with no launch overheads, perfect memory access and full use of the units.",
          "Real latency can be several times higher, especially on a GPU at batch 1; dedicated accelerators with fixed pipelines come closer to the estimate. Use the numbers to compare options and to find the bottleneck, and check them with measurements before you commit.",
        ],
      },
    ],
  },
];

// ------------------------------------------------------------------------------------------------ exploration concepts
const EXPLORATION_GROUPS = [
  {
    id: "group-usecases",
    title: "Use cases",
    intro: "What the chip must do, and under which limits.",
    terms: [
      {
        id: "use-case",
        name: "Use case",
        unit: "an application the chip must serve",
        body: [
          "A profile of one application: the criteria that matter most, the limits it must respect, the platform it runs on and the work it must do. A study explores one use case.",
        ],
      },
      {
        id: "criteria",
        name: "Criteria and importance",
        unit: "what matters most",
        body: [
          "Each use case rates a set of criteria, such as performance, timing determinism, AI support, power, area, safety and security. The importance of each criterion weights the objectives when designs are ranked. The use-case page shows them as a heat map.",
        ],
      },
      {
        id: "requirements",
        name: "Requirements and filters",
        unit: "what a design must satisfy",
        body: [
          "Statements a design must meet. Some become **hard filters** that remove a candidate before it is evaluated (for example a required instruction-set extension); others decide which functions must be in hardware, or count as preferences.",
        ],
      },
      {
        id: "budgets",
        name: "Budgets",
        unit: "power, area and load limits",
        body: [
          "Limits derived from the use case: power, chip area, interconnect load and host-core load. A design over a budget is not feasible.",
        ],
      },
      {
        id: "workload",
        name: "Workload",
        unit: "the work a use case runs",
        body: [
          "A **DNN workload** is a list of layers (convolutions, matrix products, attention, pooling, …) that runs at a rate. Other workloads describe non-AI work: cryptography, networking, monitoring, safety functions or control loops. When you attach your model, it becomes a DNN workload of the use case.",
        ],
      },
      {
        id: "role",
        name: "Primary and optional",
        unit: "the role of a workload",
        body: [
          "A **primary** workload must be served for a design to be feasible. An **optional** workload is reported, not required. Your model is attached as primary.",
        ],
      },
      {
        id: "rate-deadline",
        name: "Rate and deadline",
        unit: "inferences per second · milliseconds",
        body: [
          "The **rate** is how often the workload runs. The **deadline** is the longest one run may take; without one, the time between two runs (1 / rate) is used. Both come with a basis: who stated the value, and where.",
        ],
      },
    ],
  },
  {
    id: "group-designs",
    title: "Designs",
    intro: "What the exploration engine builds and evaluates.",
    terms: [
      {
        id: "ip-card",
        name: "IP card",
        unit: "one hardware building block",
        body: [
          "A description of one hardware block: an AI accelerator, a host core, a crypto engine, a safety block and so on. It holds the clock, the compute per cycle, the memories, the energy, the area and the ways the block can be integrated. Every value carries its source.",
        ],
      },
      {
        id: "host-core",
        name: "Host core",
        unit: "the main processor of the design",
        body: ["The processor core of the use case. It runs the software, controls the accelerators and executes any layer no accelerator takes."],
      },
      {
        id: "integration-patterns",
        name: "Integration patterns",
        unit: "how an accelerator joins the host core",
        body: [
          "**In-core**: an instruction-set extension inside the host core's pipeline. **Tightly coupled**: next to the core in its compute cluster, sharing local memory. **Decoupled**: in its own domain, reached over the system interconnect with DMA. **Hybrid**: a combination.",
          "Charts of the alternatives give each pattern its own marker shape.",
        ],
      },
      {
        id: "platform",
        name: "Platform",
        unit: "the chip skeleton",
        body: ["The structure a design sits on: its domains, memories, bandwidths and, when present, external DRAM."],
      },
      {
        id: "design-point",
        name: "Design point",
        unit: "one candidate design",
        body: [
          "A complete candidate: the host core, the chosen accelerators and their number and sizes, the operating point (clock and voltage), and how each non-AI function is realised. Each point is evaluated with analytical formulas, much like VeloArch's roofline but for a whole system.",
        ],
      },
      {
        id: "design-space",
        name: "Design space and profile",
        unit: "every design the engine considers",
        body: [
          "The exploration builds candidates in stages, from plain combinations of building blocks to finer variations of the best ones. The **Full** profile searches the complete space; **Quick** searches a reduced space and gives indicative answers in seconds. Choose the profile in [Settings](#/settings).",
        ],
      },
      {
        id: "operating-point",
        name: "Operating point",
        unit: "clock and voltage level",
        body: ["A design can run its accelerators and its core at lower or higher clock and voltage levels (see DVFS in the analysis concepts). The exploration tries several and keeps the ones that pay off."],
      },
    ],
  },
  {
    id: "group-ranking",
    title: "Ranking",
    intro: "How the best design is chosen.",
    terms: [
      {
        id: "feasible",
        name: "Feasible and violations",
        unit: "does the design meet every requirement",
        body: [
          "A design is **feasible** when it has no violation. Violations are plain statements such as a missed deadline, a rate it cannot keep up with, an engine loaded above 100 %, an exceeded budget or a required function it lacks.",
        ],
      },
      {
        id: "objectives",
        name: "Objectives",
        unit: "the five numbers that are minimised",
        body: [
          "**Latency vs deadline**: latency divided by the deadline (at most 100 % to meet it). **Capacity used**: how much of the busiest engine's throughput the workloads need (at most 100 % to keep up). **Power** and **area** of the design. **Interconnect load**: the share of the system interconnect the traffic uses.",
        ],
      },
      {
        id: "pareto-front",
        name: "Pareto front",
        unit: "the designs nobody beats on everything",
        body: [
          "The feasible designs for which no other feasible design is better on every objective at once. Every design on the front is a reasonable trade-off; designs off the front are beaten by one on it.",
        ],
      },
      {
        id: "score-rank",
        name: "Score and rank",
        unit: "lower is better",
        body: [
          "Feasible designs rank first, then designs with fewer violations. Among those, the **score** adds up how far each objective is from the best one, relative to the use case's limits and weighted by the importance of its criteria.",
        ],
      },
      {
        id: "recommendation",
        name: "Recommendation and runner-up",
        unit: "rank 1 and its closest rival",
        body: [
          "Rank 1 is the recommendation; ranks 2 and 3 are alternatives. The explanation names the objectives that decided between rank 1 and the runner-up, the tightest limit, and what change would swap them.",
        ],
      },
      {
        id: "reference-design",
        name: "Reference design",
        unit: "the comparison line",
        body: [
          "The engine prefers designs built from the project's own IP blocks when they are needed. The best design without them is shown next to rank 1 as a reference, so you can see what that choice costs or gains.",
        ],
      },
    ],
  },
  {
    id: "group-confidence",
    title: "Confidence",
    intro: "How much to trust a result.",
    terms: [
      {
        id: "sensitivity",
        name: "Sensitivity and stability",
        unit: "does the ranking survive uncertainty",
        body: [
          "Many input values are uncertain. The engine re-ranks the best designs many times with each uncertain value varied at random within its uncertainty (the **Monte Carlo samples**) and reports how often rank 1 stays first. **Stable** means it nearly always does. A one-at-a-time test lists the values that would swap rank 1 and rank 2.",
          "The **seed** makes the random draws repeatable. With 0 samples the check is skipped, which is quicker.",
        ],
      },
      {
        id: "provenance",
        name: "Provenance",
        unit: "where each value comes from",
        body: [
          "Every input value carries a letter: **A** assumption, **E** estimate, **D** taken from a document, **P** stated by the IP owner, **C** calibrated against measurements, **M** measured. Assumptions and estimates are the least certain; measurements the most.",
        ],
      },
      {
        id: "trust",
        name: "Trust level",
        unit: "the weakest important source",
        body: ["A result is only as trustworthy as the weakest source among the values that matter for it. The trust chip names that level and counts the values per source."],
      },
      {
        id: "calibration",
        name: "Calibration",
        unit: "correcting the model with measurements",
        body: ["Correction factors fitted from measurements of real hardware. Once a block is calibrated its estimates follow the measurements more closely. Until measurements exist, results are uncalibrated."],
      },
    ],
  },
  {
    id: "group-across",
    title: "Across use cases",
    intro: "One design, many applications.",
    terms: [
      {
        id: "fit",
        name: "Fit and fit score",
        unit: "fits · partly fits · does not fit",
        body: ["How well one fixed design serves another use case, with a score from 0 to 1 built from the margin on each limit."],
      },
      {
        id: "minimal-change",
        name: "Minimal change",
        unit: "the smallest edit that makes it fit",
        body: ["For a design that does not fit a use case, the fewest and smallest changes (a count, a size, a block) that would make it fit."],
      },
      {
        id: "platform-family",
        name: "Platform family",
        unit: "the fewest designs that serve them all",
        body: ["The smallest set of designs that together serve a group of use cases, with its total cost compared with one design per use case."],
      },
    ],
  },
  {
    id: "group-data",
    title: "Your data",
    intro: "Where your changes live.",
    terms: [
      {
        id: "session",
        name: "Session",
        unit: "temporary and private",
        body: [
          "Your studies, models and changes live in a private session on the server. It is deleted after 30 idle minutes, on a new visit, or with **Start over** in the top bar. Download the report to keep the result.",
        ],
      },
      {
        id: "your-ip",
        name: "Your IP",
        unit: "an IP card of your own",
        body: ["Added on the Exploration step: the exploration builds designs with it next to the generic cards, and Results lists the best ones."],
      },
      {
        id: "study-data",
        name: "Study data",
        unit: "your changes, kept per study",
        body: [
          "Everything you change for a study, such as your model as a workload, rates, edited use cases or IP cards, and the explorations, is kept in that study's own data. Studies never affect each other, and deleting a study deletes its data.",
        ],
      },
      {
        id: "base-data",
        name: "Base data",
        unit: "the engine's reference data",
        body: [
          "The use cases, workloads and IP cards that come with the exploration engine. VeloArch never changes them. Library pages show either a study's data or the base data (read-only), chosen with the **Data** control at the top.",
        ],
      },
      {
        id: "origin",
        name: "New and adjusted",
        unit: "badges on library items",
        body: ["**New** marks an item made in the study. **Adjusted** marks a base item changed in the study; the base item itself is untouched."],
      },
    ],
  },
];

// ------------------------------------------------------------------------------------------------ results section
const RESULT_METRICS = [
  { id: "feasible", term: "Feasible", meaning: "The design meets every requirement and budget.", good: "Yes" },
  { id: "latency-ratio", term: "Latency vs deadline", meaning: "Latency divided by the deadline (or by the time between two runs).", good: "At most 100 %" },
  { id: "rate-load", term: "Capacity used", meaning: "How much of the busiest engine's throughput the workloads need.", good: "At most 100 %" },
  { id: "power", term: "Power", meaning: "Leakage, work and clock power of the whole design.", good: "Low, within the budget" },
  { id: "area", term: "Area", meaning: "Chip area of the host core, accelerators, memories and other blocks.", good: "Low, within the budget" },
  { id: "interconnect", term: "Interconnect load", meaning: "The share of the system interconnect the traffic uses.", good: "Below the use case's limit" },
  { id: "score", term: "Score", meaning: "Weighted distance from the best value of every objective.", good: "Low" },
  { id: "stable", term: "Stable", meaning: "Rank 1 stays first when uncertain inputs vary.", good: "Yes" },
];

// ------------------------------------------------------------------------------------------------ library section
const LIBRARY = [
  { id: "models", label: "Models", icon: "boxes", href: "#/library/models", engine: false, text: "Every analysed model: open its analysis, rename it, delete it, or start a study from it." },
  { id: "hardware", label: "Hardware", icon: "cpu", href: "#/library/hardware", engine: false, text: "The preset hardware and your own architectures: create, duplicate, edit and delete." },
  { id: "roofline", label: "Roofline", icon: "chart-spline", href: "#/library/roofline", engine: false, text: "Compare several models on several hardware targets at once, outside a study." },
  { id: "usecases", label: "Use cases", icon: "target", href: "#/library/usecases", engine: true, text: "Read every use case: profile, requirements and workloads. Create, duplicate or edit one in a study." },
  { id: "workloads", label: "Workloads", icon: "layers", href: "#/library/workloads", engine: true, text: "DNN and non-AI workloads, layer by layer; import an ONNX model directly." },
  { id: "cards", label: "IP cards", icon: "package", href: "#/library/cards", engine: true, text: "The hardware building blocks and the source of every value; create or adjust a card." },
  { id: "explorations", label: "Explorations", icon: "chart-scatter", href: "#/library/explorations", engine: true, text: "Every exploration run, with the same result views as a study." },
  { id: "across", label: "Across use cases", icon: "grid-3x3", href: "#/library/across", engine: true, text: "How each design fits every use case, the minimal change, platform families and a design builder." },
  { id: "space", label: "Design space", icon: "sliders-horizontal", href: "#/library/space", engine: true, text: "The dimensions and values the exploration searches." },
  { id: "calibration", label: "Calibration", icon: "gauge", href: "#/library/calibration", engine: true, text: "Fit correction factors from measurements and apply them to a study." },
  { id: "reports", label: "Reports", icon: "file-text", href: "#/library/reports", engine: true, text: "Reports over one or more use cases, to print or download." },
];

// ------------------------------------------------------------------------------------------------ FAQ
const FAQ_GROUPS = [
  {
    id: "faq-models",
    title: "Models",
    items: [
      {
        id: "file-formats",
        q: "Which model files can I use?",
        a: [
          "PyTorch files made with `torch.save`: a whole model, a checkpoint that holds the model, or only the weights (a state dict). TorchScript files work too.",
          "A weights-only file needs the class file (`.py`) that defines the model. The script must create it in one of these ways: a variable `model = …`, a function `get_model()`, or a model class that takes no arguments.",
        ],
      },
      {
        id: "class-not-found",
        q: "The analysis says the model's class could not be found.",
        a: ["The model was saved from a script run directly, so its class lives in that script. Upload the script as the class file, next to the model file."],
      },
      {
        id: "ultralytics",
        q: "The analysis asks for ultralytics.",
        a: ["YOLO models from Ultralytics need its package on the server: `pip install ultralytics` in VeloArch's Python environment, then restart VeloArch."],
      },
      {
        id: "partial",
        q: "What does a partial analysis mean?",
        a: [
          "The forward pass failed, or no FLOPs were counted, so the numbers are incomplete. Check that the input shape matches what the model expects (channels and size), then analyse it again. The warning gives the reason.",
        ],
      },
      {
        id: "time-limit",
        q: "The analysis was stopped after a few minutes.",
        a: ["Each analysis has a time limit (300 s unless the server sets `VELOARCH_ANALYSIS_TIMEOUT`). Try a smaller input shape, or ask the operator to raise the limit."],
      },
      {
        id: "code-refused",
        q: "Class files are refused.",
        a: ["This server runs with `VELOARCH_ALLOW_CODE_UPLOAD=0`, because a class file is code that runs on the server. Upload a whole model or a TorchScript file instead."],
      },
      {
        id: "cannot-attach",
        q: "Why can my model not be attached to a use case?",
        a: [
          "The page names the reason. Models given by their totals (no file) have no layers to export; models with 3-D convolutions are not supported by the exploration engine; and a model in which nothing could be counted cannot be cross-checked.",
        ],
      },
    ],
  },
  {
    id: "faq-exploration",
    title: "Exploration",
    items: [
      {
        id: "not-installed",
        q: "The exploration steps say the exploration engine is not installed.",
        a: [
          "The exploration engine is AIrchitec, an optional private component. With access to its repository, run these commands in the VeloArch folder and restart VeloArch:",
          "`git submodule update --init` then `pip install -e external/airchitec`",
          "Everything else in VeloArch works without it.",
        ],
      },
      {
        id: "crosscheck",
        q: "The FLOPs cross-check is not exactly 1.00×.",
        a: [
          "The two tools count in different ways: VeloArch measures the PyTorch model, the exploration engine reads the exported ONNX graph. Small differences are normal. A large one means some operators were not imported: the attach result lists them.",
        ],
      },
      {
        id: "slow",
        q: "The exploration takes long.",
        a: [
          "The Full profile searches the complete design space, and the first exploration of a use case does the most work. For a quick check, choose Quick in [Settings](#/settings) and set the sensitivity samples (step 4, Advanced) to 0. You may leave the page while it runs.",
        ],
      },
      {
        id: "infeasible",
        q: "No design is feasible.",
        a: [
          "Read the violations of rank 1: they say what is missed. Common causes are a rate or deadline the platform cannot meet, or a tight budget. Check the rate and deadline in step 3, or try **Add alongside** instead of replacing the assumed AI workload. The ranking still shows the designs with the fewest violations.",
        ],
      },
      {
        id: "change-later",
        q: "Can I change the model or the use case after attaching?",
        a: ["Yes. The model is detached from the previous use case and the exploration is reset; the page asks you to confirm first."],
      },
      {
        id: "shared-data",
        q: "Does a study change the data of other studies?",
        a: ["No. Each study keeps its own data, and the base data is never changed."],
      },
    ],
  },
  {
    id: "faq-numbers",
    title: "Numbers",
    items: [
      {
        id: "halved",
        q: "VPU and NPU latencies are half of what VeloArch 1.x showed.",
        a: [
          "VeloArch 2.0 counts MAC units consistently: every unit does one MAC, which is 2 FLOPs, per cycle. Version 1.x took the VPU and NPU units as one FLOP per cycle but the GPU's as two, so the VPU and NPU were twice too slow. Compute-bound latencies on them now halve; the GTX 1060's do not change.",
          "The GTX 1060's energy per FLOP is also lower now, so that its average power stays within its 120 W TDP. See [Energy per FLOP](#/guide/analysis?term=energy-per-flop).",
        ],
      },
      {
        id: "accuracy",
        q: "How accurate are the estimates?",
        a: [
          "They are analytical: they assume ideal conditions. Use them to compare options and to find the bottleneck. Real latency is often higher, especially on a GPU at batch 1. See [Why analytical](#/guide/analysis?term=analytical).",
        ],
      },
      {
        id: "two-latencies",
        q: "Which of the two latencies should I use?",
        a: [
          "The ideal latency is the optimistic bound (perfect overlap of compute and memory). The layer-by-layer latency is the cautious one (every layer on its own, no fusion). Quote both; a good implementation lands between them.",
        ],
      },
      {
        id: "differ",
        q: "Why does the recommendation's latency differ from step 2?",
        a: [
          "Step 2 puts the model on one accelerator with the roofline. The exploration engine models a whole system: the host core, several engines, memories, the interconnect, offload costs and operating points. Both are estimates of different things; the comparison helps to see where time goes.",
        ],
      },
    ],
  },
  {
    id: "faq-server",
    title: "Server and access",
    items: [
      {
        id: "data-folder",
        q: "Where is my data, and how do I back it up?",
        a: ["In the data folder named in [Settings](#/settings) under About. Stop VeloArch and copy that folder; copy it back to restore."],
      },
      {
        id: "invalid-host",
        q: "The browser shows “invalid Host header”.",
        a: ["The server was reached under a name it does not accept. The operator adds that name to `VELOARCH_ALLOWED_HOSTS`."],
      },
      {
        id: "cross-site",
        q: "A request fails with “cross-site request refused”.",
        a: [
          "Changes must come from VeloArch's own pages, or carry the header `X-VeloArch: 1` (for scripts). Behind a reverse proxy, the proxy must pass the original Host and protocol; see the deployment notes.",
        ],
      },
      {
        id: "too-large",
        q: "The upload is too large.",
        a: ["The server accepts uploads up to a limit (1024 MB unless `VELOARCH_MAX_UPLOAD_MB` says otherwise). Settings › About shows the limit."],
      },
      {
        id: "no-answer",
        q: "A banner says the server is not answering.",
        a: ["VeloArch has stopped or the connection dropped. Start it again (`python app.py` or `veloarch serve`) and press **Try again**. A session is temporary: it is cleared after 30 idle minutes, on a new visit, with **Start over**, or when the server restarts, so download your report before you leave."],
      },
    ],
  },
];

// ------------------------------------------------------------------------------------------------ tips
const KEYS = [
  { keys: ["Tab", "Shift Tab"], what: "Move to the next or previous control." },
  { keys: ["Enter", "Space"], what: "Press the focused button, or open the focused row." },
  { keys: ["Esc"], what: "Close a dialog, a menu, a drawer or the navigation on a phone; clear a search box." },
  { keys: ["←", "→"], what: "Switch between tabs; Home and End jump to the first and the last tab." },
];

const TIPS = [
  "Every chart has a **Table** button that shows the same numbers as a table, ready to copy.",
  "Addresses are shareable: the address of a page, a selection or a guide entry opens the same view for a colleague on the same server.",
  "Long jobs run on the server. The jobs indicator in the top bar shows them; you may switch pages or reload while they run.",
  "The theme button in the top bar switches between light, dark and your system's setting.",
  "Hover a value with a dotted underline or an info icon to see where it comes from.",
  "Tables sort when you click a column title; click again to reverse the order.",
  "Reports open in a print view: use your browser's **Print** to save them as PDF.",
];

// ------------------------------------------------------------------------------------------------ search
function buildIndex() {
  const entries = [];
  const add = (section, id, name, group, texts) =>
    entries.push({ section, id, name, group, text: [name, ...texts].map(plainText).join(" ").toLowerCase(), snippet: plainText(texts[0] || "") });
  for (const g of ANALYSIS_GROUPS) for (const t of g.terms) add("analysis", t.id, t.name, g.title, [...t.body, t.unit, ...(t.formula || []), t.tip || ""]);
  for (const g of EXPLORATION_GROUPS) for (const t of g.terms) add("exploration", t.id, t.name, g.title, [...t.body, t.unit]);
  for (const g of FAQ_GROUPS) for (const f of g.items) add("faq", f.id, f.q, g.title, f.a);
  for (const s of STEPS) add("steps", `step-${s.n}`, `Step ${s.n}: ${s.title}`, "The six steps", [s.lead, ...s.youDo, ...s.youGet, s.note]);
  for (const r of RESULT_METRICS) add("results", "key-numbers", r.term, "Reading the results", [r.meaning]);
  for (const l of LIBRARY) add("library", "library-pages", l.label, "The library", [l.text]);
  return entries;
}

function searchIndex(index, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = [];
  for (const e of index) {
    if (!words.every((w) => e.text.includes(w))) continue;
    const name = e.name.toLowerCase();
    const score = words.reduce((s, w) => s + (name.startsWith(w) ? 4 : name.includes(w) ? 2 : 0), 0);
    scored.push({ ...e, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 30);
}

// ------------------------------------------------------------------------------------------------ figures
const FLOW_NODES = [
  { step: 1, title: "PyTorch model", sub: [".pt or .pth file,", "or a sample"], strong: true },
  { step: 1, title: "Analysis", sub: ["FLOPs and memory", "traffic per layer"] },
  { step: 2, title: "Roofline", sub: ["latency and energy", "on each hardware"] },
  { step: 3, title: "Model package", sub: ["model.onnx and", "handoff.json"] },
  { step: 3, title: "Use case", sub: ["your model as its", "AI workload"] },
  { step: 4, title: "Exploration", sub: ["many candidate", "chip designs"] },
  { step: 5, title: "Recommendation", sub: ["best architecture", "and alternatives"], strong: true },
  { step: 6, title: "Report", sub: ["analysis and", "exploration together"] },
];

function flowLayout(narrow) {
  const pad = 16;
  const labelH = 36;
  const bh = 76;
  if (!narrow) {
    const bw = 166;
    const gx = 34;
    const width = pad * 2 + 4 * bw + 3 * gx;
    const bandH = labelH + bh + pad;
    const gap = 44;
    const bands = [
      { y: 0, h: bandH, label: "VeloArch" },
      { y: bandH + gap, h: bandH, label: "Exploration engine" },
    ];
    const boxes = FLOW_NODES.map((n, i) => {
      const row = i < 4 ? 0 : 1;
      const col = i % 4;
      return { ...n, x: pad + col * (bw + gx), y: bands[row].y + labelH, w: bw, h: bh };
    });
    return { width, height: bands[1].y + bandH, bands, boxes, labelAnchor: "end", labelX: width - pad };
  }
  const bw = 288;
  const gy = 28;
  const width = pad * 2 + bw;
  const bandH = labelH + 4 * bh + 3 * gy + pad;
  const gap = 36;
  const bands = [
    { y: 0, h: bandH, label: "VeloArch" },
    { y: bandH + gap, h: bandH, label: "Exploration engine" },
  ];
  const boxes = FLOW_NODES.map((n, i) => {
    const row = i < 4 ? 0 : 1;
    const k = i % 4;
    return { ...n, x: pad, y: bands[row].y + labelH + k * (bh + gy), w: bw, h: bh };
  });
  return { width, height: bands[1].y + bandH, bands, boxes, labelAnchor: "start", labelX: pad };
}

const arrowRight = (x, y) => `${x},${y} ${x - 7},${y - 4} ${x - 7},${y + 4}`;
const arrowDown = (x, y) => `${x},${y} ${x - 4},${y - 7} ${x + 4},${y - 7}`;

function FlowDiagram() {
  const wrap = useRef(null);
  const width = useElementWidth(wrap);
  const narrow = width > 0 && width < 560;
  const L = useMemo(() => flowLayout(narrow), [narrow]);
  const edges = [];
  L.boxes.forEach((b, i) => {
    if (i === L.boxes.length - 1) return;
    const n = L.boxes[i + 1];
    if (!narrow && i === 3) {
      // from the package (end of the first row) down and back to the use case (start of the second row)
      const x1 = b.x + b.w / 2;
      const y1 = b.y + b.h;
      const ym = (L.bands[0].y + L.bands[0].h + L.bands[1].y) / 2;
      const x2 = n.x + n.w / 2;
      edges.push({ d: `M${x1},${y1} V${ym} H${x2} V${n.y - 1}`, head: arrowDown(x2, n.y - 1) });
    } else if (narrow) {
      const x = b.x + b.w / 2;
      edges.push({ d: `M${x},${b.y + b.h} V${n.y - 1}`, head: arrowDown(x, n.y - 1) });
    } else {
      const y = b.y + b.h / 2;
      edges.push({ d: `M${b.x + b.w},${y} H${n.x - 1}`, head: arrowRight(n.x - 1, y) });
    }
  });
  return html`<figure class="g-figure">
    <div class="g-flow-wrap" ref=${wrap}>
      ${width > 0
        ? html`<svg
            class="g-svg g-flow"
            viewBox=${`0 0 ${L.width} ${L.height}`}
            role="img"
            aria-labelledby="g-flow-title g-flow-desc"
          >
            <title id="g-flow-title">How a study works</title>
            <desc id="g-flow-desc">
              VeloArch analyses the PyTorch model and estimates it on hardware with the roofline, then exports it as a model
              package. The exploration engine adds it to the use case, explores candidate chip designs and recommends one.
              The report brings both parts together.
            </desc>
            ${L.bands.map(
              (band, i) => html`<g key=${`band${i}`}>
                <rect class="g-band" x="0.5" y=${band.y + 0.5} width=${L.width - 1} height=${band.h - 1} rx="10" />
                <text class="g-band-label" x=${L.labelX} y=${band.y + 23} text-anchor=${L.labelAnchor}>${band.label}</text>
              </g>`,
            )}
            ${edges.map(
              (e, i) => html`<g key=${`edge${i}`}>
                <path class="g-edge" d=${e.d} />
                <polygon class="g-head" points=${e.head} />
              </g>`,
            )}
            ${L.boxes.map(
              (b, i) => html`<g key=${`box${i}`} class=${cx("g-node", b.strong && "is-strong")}>
                <rect x=${b.x + 0.5} y=${b.y + 0.5} width=${b.w - 1} height=${b.h - 1} rx="8" />
                <circle class="g-step-dot" cx=${b.x + 20} cy=${b.y + 21} r="10" />
                <text class="g-step-num" x=${b.x + 20} y=${b.y + 25} text-anchor="middle">${b.step}</text>
                <text class="g-node-title" x=${b.x + 38} y=${b.y + 26}>${b.title}</text>
                <text class="g-node-sub" x=${b.x + 14} y=${b.y + 48}>${b.sub[0]}</text>
                <text class="g-node-sub" x=${b.x + 14} y=${b.y + 64}>${b.sub[1]}</text>
              </g>`,
            )}
          </svg>`
        : null}
    </div>
    <figcaption>The numbers are the steps of a study. VeloArch works on your model; the exploration engine works in the study's own data.</figcaption>
  </figure>`;
}

function RooflineFigure() {
  // schematic, not data: a log-log roofline with its two limits, the ridge point and two example models
  const x0 = 64;
  const y0 = 226;
  const x1 = 512;
  const yTop = 26;
  const ridge = { x: 280, y: 70 };
  const slopeStart = { x: x0 + 4, y: 206 };
  const onSlope = (x) => slopeStart.y + ((ridge.y - slopeStart.y) * (x - slopeStart.x)) / (ridge.x - slopeStart.x);
  const a = { x: 140, y: onSlope(140) };
  const b = { x: 412, y: ridge.y };
  const angle = (Math.atan2(ridge.y - slopeStart.y, ridge.x - slopeStart.x) * 180) / Math.PI;
  return html`<figure class="g-figure">
    <svg class="g-svg g-roof" viewBox="0 0 532 272" role="img" aria-labelledby="g-roof-title g-roof-desc">
      <title id="g-roof-title">The roofline model (schematic)</title>
      <desc id="g-roof-desc">
        Performance against arithmetic intensity, both on logarithmic axes. A slanted memory limit rises until the ridge
        point, then the flat compute limit continues. A model to the left of the ridge point is memory-bound, a model to the
        right is compute-bound.
      </desc>
      <line class="g-axis" x1=${x0} y1=${y0} x2=${x1} y2=${y0} />
      <line class="g-axis" x1=${x0} y1=${y0} x2=${x0} y2=${yTop} />
      <polygon class="g-axis-head" points=${arrowRight(x1 + 6, y0)} />
      <polygon class="g-axis-head" points=${`${x0},${yTop - 6} ${x0 - 4},${yTop + 1} ${x0 + 4},${yTop + 1}`} />
      <line class="g-guide" x1=${ridge.x} y1=${ridge.y} x2=${ridge.x} y2=${y0} />
      <polyline class="g-roofline" points=${`${slopeStart.x},${slopeStart.y} ${ridge.x},${ridge.y} ${x1 - 8},${ridge.y}`} />
      <text class="g-label" x=${(ridge.x + x1) / 2 + 10} y=${ridge.y - 12} text-anchor="middle">peak compute</text>
      <text class="g-label" transform=${`translate(${(slopeStart.x + ridge.x) / 2 - 12} ${(slopeStart.y + ridge.y) / 2 - 17}) rotate(${angle})`} text-anchor="middle">slope = memory bandwidth</text>
      <circle class="g-ridge" cx=${ridge.x} cy=${ridge.y} r="5" />
      <text class="g-label is-strong" x=${ridge.x} y=${ridge.y - 14} text-anchor="middle">ridge point</text>
      <circle class="g-point" cx=${a.x} cy=${a.y} r="6" />
      <text class="g-label" x=${a.x + 6} y=${a.y + 24}>memory-bound model</text>
      <rect class="g-point" x=${b.x - 6} y=${b.y - 6} width="12" height="12" rx="2" />
      <text class="g-label" x=${b.x} y=${b.y + 28} text-anchor="middle">compute-bound model</text>
      <text class="g-muted" x=${(x0 + ridge.x) / 2} y=${y0 - 8} text-anchor="middle">memory-bound</text>
      <text class="g-muted" x=${(ridge.x + x1) / 2} y=${y0 - 8} text-anchor="middle">compute-bound</text>
      <text class="g-axis-label" x=${(x0 + x1) / 2} y=${y0 + 30} text-anchor="middle">Arithmetic intensity (FLOP/B, log scale)</text>
      <text class="g-axis-label" transform=${`translate(${x0 - 22} ${(y0 + yTop) / 2}) rotate(-90)`} text-anchor="middle">Performance (FLOP/s, log scale)</text>
    </svg>
    <figcaption>${rich("A schematic, not data. The [Roofline](#/library/roofline) page and step 2 of a study draw the real rooflines of your hardware with your models on them.")}</figcaption>
  </figure>`;
}

// ------------------------------------------------------------------------------------------------ live hardware data
function useArchitectures() {
  return useApi("/api/architectures");
}

function PresetTable() {
  const { data, error, loading, reload } = useArchitectures();
  if (error) return html`<${ErrorPanel} title="The preset hardware could not be loaded" error=${error} onRetry=${reload} />`;
  if (!data) return html`<${Loading} loading=${loading} label="Loading the preset hardware…" />`;
  const rows = data.presets || [];
  const pj = (v) => (v === null || v === undefined ? "–" : `${fmtNum(v * 1e12)} pJ`);
  const sourceText = (r) => (r.source === "illustrative" ? "Illustrative values" : r.source === "public specifications" ? "Public specifications" : "");
  const columns = [
    {
      key: "name",
      label: "Hardware",
      render: (r) => html`<span class="strong g-has-tip" data-tip=${[sourceText(r), r.notes].filter(Boolean).join(". ") || undefined}>${r.name}</span>`,
    },
    { key: "parallel_units", label: "MAC units", align: "right", render: (r) => fmtInt(r.parallel_units) },
    { key: "frequency", label: "Clock", align: "right", render: (r) => fmtFreq(r.frequency) },
    { key: "peak_compute", label: "Peak compute", align: "right", render: (r) => fmtFlopRate(r.peak_compute) },
    { key: "memory_bandwidth", label: "Bandwidth", align: "right", render: (r) => fmtByteRate(r.memory_bandwidth) },
    { key: "ridge_point", label: "Ridge point", align: "right", render: (r) => fmtIntensity(r.ridge_point) },
    { key: "energy_per_op", label: "Energy per FLOP", align: "right", render: (r) => pj(r.energy_per_op) },
    { key: "energy_per_byte", label: "Energy per byte", align: "right", render: (r) => pj(r.energy_per_byte) },
  ];
  return html`<div class="g-block">
    <h4 class="g-block-title">The presets on this server</h4>
    <p class="g-block-text">Hover a name to see where its values come from.</p>
    <${Table} columns=${columns} rows=${rows} rowKey="id" dense ariaLabel="Preset hardware" />
  </div>`;
}

function WorkedExample() {
  const { data, error, loading, reload } = useArchitectures();
  if (error) return html`<${ErrorPanel} title="The worked example could not be loaded" error=${error} onRetry=${reload} />`;
  if (!data) return html`<${Loading} loading=${loading} label="Loading the worked example…" />`;
  const vpu = (data.presets || []).find((p) => p.id === "VPU");
  if (!vpu) return null;
  const peak = vpu.peak_compute;
  const compute = RESNET18.ops / peak;
  const memory = RESNET18.bytes / vpu.memory_bandwidth;
  const latency = Math.max(compute, memory);
  const energy = RESNET18.ops * vpu.energy_per_op + RESNET18.bytes * vpu.energy_per_byte;
  const rows = [
    { id: "ops", q: "FLOPs", how: "measured", v: fmtFlops(RESNET18.ops) },
    { id: "mem", q: "Memory traffic", how: "measured", v: fmtBytes(RESNET18.bytes) },
    { id: "ai", q: "Arithmetic intensity", how: "FLOPs / memory traffic", v: fmtIntensity(RESNET18.ops / RESNET18.bytes) },
    { id: "peak", q: "Peak compute", how: `2 × ${fmtInt(vpu.parallel_units)} × ${fmtFreq(vpu.frequency)}`, v: fmtFlopRate(peak) },
    { id: "ridge", q: "Ridge point", how: `peak / ${fmtByteRate(vpu.memory_bandwidth)}`, v: fmtIntensity(vpu.ridge_point) },
    { id: "ct", q: "Compute time", how: "FLOPs / peak", v: fmtTime(compute) },
    { id: "mt", q: "Memory time", how: "memory traffic / bandwidth", v: fmtTime(memory) },
    { id: "lat", q: "Latency (ideal)", how: `the larger: ${compute >= memory ? "compute-bound" : "memory-bound"}`, v: fmtTime(latency), strong: true },
    { id: "en", q: "Energy", how: `FLOPs × ${fmtNum(vpu.energy_per_op * 1e12)} pJ + bytes × ${fmtNum(vpu.energy_per_byte * 1e12)} pJ`, v: fmtEnergy(energy), strong: true },
    { id: "pw", q: "Average power", how: "energy / latency", v: fmtPower(energy / latency) },
  ];
  const columns = [
    { key: "q", label: "Quantity", render: (r) => html`<span class=${r.strong ? "strong" : ""}>${r.q}</span>` },
    { key: "how", label: "How", render: (r) => html`<span class="muted">${r.how}</span>` },
    { key: "v", label: "Value", align: "right", render: (r) => html`<span class=${cx("nowrap", r.strong && "strong")}>${r.v}</span>` },
  ];
  return html`<div class="g-block" id="g-worked-example">
    <h4 class="g-block-title">Worked example: ResNet-18 on the VPU preset</h4>
    <p class="g-block-text">Input 1×3×224×224, fp32. The numbers below are computed from the preset on this server.</p>
    <${Table} columns=${columns} rows=${rows} rowKey="id" dense ariaLabel="Worked example" />
  </div>`;
}

// ------------------------------------------------------------------------------------------------ building blocks
function Term({ term }) {
  return html`<article class="g-term" id=${`g-${term.id}`}>
    <header class="g-term-head">
      <h4 class="g-term-name">${term.name}</h4>
      ${term.unit ? html`<span class="g-term-unit">${term.unit}</span>` : null}
    </header>
    <div class="g-term-body"><${Paras} items=${term.body} /></div>
    ${term.figure === "roofline" ? html`<${RooflineFigure} />` : null}
    ${term.formula && term.formula.length
      ? html`<pre class="g-formula" aria-label="Formula">${term.formula.join("\n")}</pre>`
      : null}
    ${term.tip ? html`<p class="g-tip"><${Icon} name="lightbulb" size=${14} /><span>${rich(term.tip)}</span></p>` : null}
  </article>`;
}

function TermGroups({ groups }) {
  return groups.map(
    (g) => html`<section class="g-group" key=${g.id} id=${`g-${g.id}`} aria-labelledby=${`g-${g.id}-title`}>
      <header class="g-group-head">
        <h3 class="g-group-title" id=${`g-${g.id}-title`}>${g.title}</h3>
        ${g.intro ? html`<p class="g-group-intro">${g.intro}</p>` : null}
      </header>
      <div class="g-terms">${g.terms.map((t) => html`<${Term} key=${t.id} term=${t} />`)}</div>
      ${g.presets ? html`<${PresetTable} />` : null}
      ${g.example ? html`<${WorkedExample} />` : null}
    </section>`,
  );
}

function SubHead({ id, children }) {
  return html`<h3 class="g-h3" id=${id ? `g-${id}` : undefined}>${children}</h3>`;
}

const NARROW = "(max-width: 639px)";

/** A table on wide screens; on phones the same rows as a list of title, text and a small note. */
function TermTable({ columns, rows, rowKey, ariaLabel, title, text, note }) {
  const narrow = useMediaQuery(NARROW);
  if (!narrow) return html`<${Table} columns=${columns} rows=${rows} rowKey=${rowKey} dense ariaLabel=${ariaLabel} />`;
  const keyOf = typeof rowKey === "function" ? rowKey : (r) => r[rowKey];
  return html`<ul class="g-deflist" aria-label=${ariaLabel}>
    ${rows.map(
      (r) => html`<li key=${keyOf(r)}>
        <div class="g-deflist-title">${title(r)}</div>
        <div class="g-deflist-text">${text(r)}</div>
        ${note && note(r) ? html`<div class="g-deflist-note">${note(r)}</div>` : null}
      </li>`,
    )}
  </ul>`;
}

// ------------------------------------------------------------------------------------------------ sections
function HowItWorks() {
  const { info, ready, airAvailable } = useApp();
  const air = info && info.airchitec;
  return html`<div class="g-prose">
      <p>
        VeloArch takes a PyTorch model all the way to an architecture recommendation. It first measures the model and
        estimates how it runs on hardware you choose. It then hands the model to the exploration engine, which searches
        many candidate chip designs for one use case and recommends the one that fits best.
      </p>
    </div>
    <${FlowDiagram} />

    <${SubHead} id="studies">Studies</${SubHead}>
    <div class="g-prose">
      <${Paras} items=${[
        "A **study** takes one model from its analysis to a recommendation for one use case, in six steps: Model, Hardware, Use case, Exploration, Results and Report. The sidebar shows the steps of the open study, with a check mark on the steps that are done. Every step ends with a button that continues to the next one.",
        "Each study keeps its own copy of the exploration data, the **study data**. Your model, the rates you give and the explorations you run are stored there. The shared **base data** is never changed, so studies never affect each other. Start a study from the [Studies](#/) page.",
      ]} />
    </div>

    <${SubHead} id="two-parts">Two parts, one tool</${SubHead}>
    <div class="g-cards">
      <div class="g-card">
        <div class="g-card-head"><${Icon} name="cpu" /><h4>Analysis</h4></div>
        <p>Steps 1 and 2. VeloArch measures the model's FLOPs and memory traffic and applies the roofline model to each hardware target.</p>
        <${List} items=${["Needs only the model file and its input shape.", "Takes seconds; nothing runs on real hardware.", "Always available."]} />
      </div>
      <div class="g-card">
        <div class="g-card-head"><${Icon} name="telescope" /><h4>Exploration engine</h4></div>
        <p>Steps 3 to 5. The engine adds your model to a use case, evaluates many candidate designs and ranks them.</p>
        <${List} items=${[
          "Needs a use case and a rate for your model.",
          "Takes seconds (Quick) to minutes (Full).",
          air && air.available ? `Installed here: AIrchitec ${air.version}.` : "Optional: AIrchitec, a separate private component.",
        ]} />
      </div>
    </div>
    ${ready && !airAvailable
      ? html`<${Callout} kind="info" title="The exploration engine is not installed on this server" class="mt-16">
          ${rich(`Steps 1 and 2 and the report work as usual; steps 3 to 5 explain how to install it. See [how to install the exploration engine](${guideHref("faq", "not-installed")}).`)}
        </${Callout}>`
      : null}

    <${SubHead} id="credits">Credits</${SubHead}>
    <div class="g-prose">
      <${Paras} items=${[
        "VeloArch is developed at Harokopio University of Athens within the EU RIGOLETTO project. The architecture exploration engine is **AIrchitec**, a separate design-space exploration project included as an optional, private component; VeloArch reads its results through its API.",
        "The roofline model follows S. Williams, A. Waterman and D. Patterson, “Roofline: an insightful visual performance model for multicore architectures”, Communications of the ACM 52(4), 65–76, 2009.",
      ]} />
    </div>`;
}

function StepsSection() {
  return html`<div class="g-prose">
      <p>The steps build on each other, but you can go back at any time: the sidebar opens any step that is not blocked, and a blocked step says what it is waiting for. Changes that would invalidate later steps ask for confirmation.</p>
    </div>
    <ol class="g-steps">
      ${STEPS.map(
        (s) => html`<li class="g-step" key=${s.id} id=${`g-step-${s.n}`}>
          <div class="g-step-badge" aria-hidden="true">${s.n}</div>
          <div class="g-step-body">
            <h3 class="g-step-title"><span class="sr-only">Step ${s.n}: </span>${s.title}</h3>
            <p class="g-step-lead">${s.lead}</p>
            <div class="g-step-cols">
              <div>
                <h4 class="g-mini">You do</h4>
                <${List} items=${s.youDo} />
              </div>
              <div>
                <h4 class="g-mini">You get</h4>
                <${List} items=${s.youGet} />
              </div>
            </div>
            ${s.note ? html`<p class="g-step-note">${rich(s.note)}</p>` : null}
          </div>
        </li>`,
      )}
    </ol>`;
}

function ResultsSection() {
  const metricColumns = [
    { key: "term", label: "Number", render: (r) => html`<span class="strong">${r.term}</span>` },
    { key: "meaning", label: "What it means" },
    { key: "good", label: "Good when", render: (r) => html`<span class="nowrap">${r.good}</span>` },
  ];
  return html`<${SubHead} id="hardware-results">Step 2: the hardware comparison</${SubHead}>
    <div class="g-prose">
      <${Paras} items=${[
        `**Roofline chart.** Each hardware target is a line that rises (the memory limit) and then runs flat (the compute limit); both axes are logarithmic. Your model is a mark on each line at its arithmetic intensity. A mark on the rising part is memory-bound, a mark on the flat part is compute-bound. See [the roofline model](${guideHref("analysis", "roofline")}).`,
        "**Chart switch.** Next to Roofline, the chart shows one number at a time (latency, energy, average power, throughput or utilisation) for every hardware target.",
        "**Results table.** Six columns by default (**Columns** adds more), with the best value marked. It shows two latencies: the ideal one (whole model, perfect overlap) and the layer-by-layer one (each layer on its own, no fusion). Quote both.",
      ]} />
    </div>

    <${SubHead} id="recommendation">Step 5: Recommendation</${SubHead}>
    <div class="g-prose">
      <p>The page opens with a headline card; the rest sits in closed rows below it that open on a click:</p>
      <${List} items=${[
        "**The recommended architecture**, by its short name, and whether it **meets every requirement** and budget of the use case (or how many it violates).",
        "**Four numbers**: latency against the deadline, power, area and the capacity used on the busiest engine.",
        "**Why this design** (row): the objectives that decided against the runner-up.",
        "**What would change it** and **Close alternatives** (rows): the closest designs and the changes that would swap them.",
        "**Your model on this architecture** (row): its latency against the deadline and the load it puts on the engines, next to the roofline estimate of step 2 for context. Robustness and Trust are rows too.",
        "**With your IP**: the best designs that use your own IP cards, when you added some.",
      ]} />
    </div>

    <${SubHead} id="alternatives">Step 5: Alternatives</${SubHead}>
    <div class="g-prose">
      <${Paras} items=${[
        "**Pareto front.** Every mark is a candidate design; choose the two numbers on the axes. Filled marks are feasible, hollow marks are not. The marker shape shows how the accelerator is integrated. Click up to three marks to select them.",
        "**All designs.** Every evaluated design in a table with the key columns (other column views and **Filters** above it). **Compare** puts two or three selected designs side by side.",
      ]} />
    </div>

    <${SubHead} id="details">Step 5: Details</${SubHead}>
    <div class="g-prose">
      <${List} items=${[
        "**Diagram**: the blocks of the selected design and how they connect.",
        "**Sensitivity**: how often the ranking holds when uncertain inputs vary, and which inputs could swap the top two.",
        "**Trust**: where the numbers behind the result come from, and the weakest source among them.",
      ]} />
    </div>

    <${SubHead} id="key-numbers">Key numbers</${SubHead}>
    <${TermTable}
      columns=${metricColumns}
      rows=${RESULT_METRICS}
      rowKey="id"
      ariaLabel="Key numbers of a design"
      title=${(r) => r.term}
      text=${(r) => r.meaning}
      note=${(r) => `Good when: ${r.good}`}
    />
    <${Callout} kind="info" title="Estimates, not measurements" class="mt-16">
      Both VeloArch and the exploration engine use analytical models. They are made to compare options early and to show
      what limits a design; confirm the chosen design with measurements before you commit to it.
    </${Callout}>`;
}

function LibrarySection() {
  const { ready, airAvailable } = useApp();
  const columns = [
    {
      key: "label",
      label: "Page",
      render: (r) => html`<a class="g-lib-link" href=${r.href}><${Icon} name=${r.icon} size=${15} /><span>${r.label}</span></a>`,
    },
    { key: "text", label: "What it is for" },
    {
      key: "engine",
      label: "Needs the exploration engine",
      align: "center",
      render: (r) => (r.engine ? html`<${Icon} name="check" size=${15} title="Needs the exploration engine" />` : html`<span class="muted">–</span>`),
    },
  ];
  return html`<div class="g-prose">
      <p>
        The library holds what studies are made of. Use it to look things up, to prepare data before a study, or for work
        across several models and use cases.
      </p>
    </div>
    <div id="g-library-pages">
      <${TermTable}
        columns=${columns}
        rows=${LIBRARY}
        rowKey="id"
        ariaLabel="Library pages"
        title=${(r) => html`<a class="g-lib-link" href=${r.href}><${Icon} name=${r.icon} size=${15} /><span>${r.label}</span></a>`}
        text=${(r) => r.text}
        note=${(r) => (r.engine ? "Needs the exploration engine" : null)}
      />
    </div>
    ${ready && !airAvailable
      ? html`<p class="g-note">The pages that need the exploration engine are shown as not installed on this server.</p>`
      : null}

    <${SubHead} id="data-scope">Study data and base data</${SubHead}>
    <div class="g-prose">
      <${Paras} items=${[
        "Library pages that show exploration data have a **Data** control in the top bar: the data of a study, or the **base data** (read-only). To change a use case, a workload or an IP card, open or create a study first; the change then belongs to that study alone. Items made in a study are marked **New**, base items changed in it **Adjusted**.",
      ]} />
    </div>`;
}

function AnalysisSection() {
  return html`<div class="g-prose">
      <p>
        VeloArch's numbers come from formulas, not from running the model on hardware. One MAC counts as 2 FLOPs
        everywhere, and hardware is described by its MAC units, so the peak compute is 2 × MAC units × clock.
      </p>
    </div>
    <${TermGroups} groups=${ANALYSIS_GROUPS} />`;
}

function ExplorationSection() {
  return html`<div class="g-prose">
      <p>
        The exploration engine builds candidate chip designs for one use case, evaluates each one with analytical
        formulas, keeps the designs that meet every requirement and ranks them. These are the words it uses.
      </p>
    </div>
    <${TermGroups} groups=${EXPLORATION_GROUPS} />`;
}

function FaqSection({ term }) {
  return FAQ_GROUPS.map(
    (g) => html`<section class="g-group" key=${g.id} id=${`g-${g.id}`} aria-labelledby=${`g-${g.id}-title`}>
      <header class="g-group-head"><h3 class="g-group-title" id=${`g-${g.id}-title`}>${g.title}</h3></header>
      <div class="g-faq">
        ${g.items.map(
          (f) => html`<details class="g-qa" key=${f.id} id=${`g-${f.id}`} open=${term === f.id}>
            <summary><span>${f.q}</span><${Icon} name="chevron-down" size=${16} class="g-qa-chevron" /></summary>
            <div class="g-qa-body"><${Paras} items=${f.a} /></div>
          </details>`,
        )}
      </div>
    </section>`,
  );
}

function TipsSection() {
  const columns = [
    {
      key: "keys",
      label: "Keys",
      render: (r) => html`<span class="g-keys">${r.keys.map((k, i) => html`${i ? html`<span class="muted">or</span>` : null}<kbd key=${k}>${k}</kbd>`)}</span>`,
    },
    { key: "what", label: "What they do" },
  ];
  return html`<${SubHead} id="keyboard">Keyboard</${SubHead}>
    <div class="g-prose"><p>Every control can be reached and used with the keyboard; the focused control has a clear outline.</p></div>
    <${TermTable}
      columns=${columns}
      rows=${KEYS}
      rowKey=${(r) => r.keys.join("+")}
      ariaLabel="Keyboard shortcuts"
      title=${(r) => columns[0].render(r)}
      text=${(r) => r.what}
    />
    <${SubHead} id="habits">Tips</${SubHead}>
    <div class="g-prose"><${List} items=${TIPS} /></div>`;
}

// ------------------------------------------------------------------------------------------------ navigation
const SUBNAV = {
  "how-it-works": [
    { id: "studies", label: "Studies" },
    { id: "two-parts", label: "Two parts, one tool" },
    { id: "credits", label: "Credits" },
  ],
  steps: STEPS.map((s) => ({ id: `step-${s.n}`, label: `${s.n}. ${s.title}` })),
  results: [
    { id: "hardware-results", label: "Hardware comparison" },
    { id: "recommendation", label: "Recommendation" },
    { id: "alternatives", label: "Alternatives" },
    { id: "details", label: "Details" },
    { id: "key-numbers", label: "Key numbers" },
  ],
  library: [
    { id: "library-pages", label: "Pages" },
    { id: "data-scope", label: "Study data and base data" },
  ],
  analysis: ANALYSIS_GROUPS.map((g) => ({ id: g.id, label: g.title })),
  exploration: EXPLORATION_GROUPS.map((g) => ({ id: g.id, label: g.title })),
  faq: FAQ_GROUPS.map((g) => ({ id: g.id, label: g.title })),
  tips: [
    { id: "keyboard", label: "Keyboard" },
    { id: "habits", label: "Tips" },
  ],
};

function scrollToTerm(id) {
  const el = id && document.getElementById(`g-${id}`);
  if (!el) return false;
  if (el.tagName === "DETAILS") el.open = true;
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  el.classList.remove("g-target");
  // restart the highlight animation
  void el.offsetWidth;
  el.classList.add("g-target");
  return true;
}

function Toc({ current, search, onSearch }) {
  return html`<nav class="g-toc" aria-label="Guide contents">
    <${SearchInput} value=${search} onChange=${onSearch} placeholder="Search the guide" ariaLabel="Search the guide" />
    <ul class="g-toc-list">
      ${SECTIONS.map(
        (s) => html`<li key=${s.id}>
          <a class="g-toc-item" href=${guideHref(s.id)} aria-current=${s.id === current && !search ? "page" : undefined}>
            <${Icon} name=${s.icon} /><span>${s.label}</span>
          </a>
          ${s.id === current && !search && SUBNAV[s.id]
            ? html`<ul class="g-toc-sub">
                ${SUBNAV[s.id].map(
                  (sub) => html`<li key=${sub.id}>
                    <a
                      class="g-toc-subitem"
                      href=${guideHref(s.id, sub.id)}
                      onClick=${(e) => {
                        e.preventDefault();
                        navigate(guideHref(s.id, sub.id), { replace: true });
                        scrollToTerm(sub.id);
                      }}
                    >${sub.label}</a>
                  </li>`,
                )}
              </ul>`
            : null}
        </li>`,
      )}
    </ul>
  </nav>`;
}

function MobileNav({ current, search, onSearch }) {
  return html`<div class="g-mobile-nav">
    <${Select}
      value=${current}
      aria-label="Guide section"
      options=${SECTIONS.map((s) => ({ value: s.id, label: s.label }))}
      onChange=${(v) => {
        onSearch("");
        navigate(guideHref(v));
      }}
    />
    <${SearchInput} value=${search} onChange=${onSearch} placeholder="Search the guide" ariaLabel="Search the guide" />
  </div>`;
}

function SearchResults({ query, results, onPick }) {
  if (!results.length) {
    return html`<div class="g-search-empty">
      <p class="strong">Nothing in the guide matches “${query}”.</p>
      <p class="muted">Try a shorter word, or browse the sections.</p>
    </div>`;
  }
  const label = (id) => (SECTIONS.find((s) => s.id === id) || {}).label;
  return html`<div>
    <p class="g-search-count">${results.length === 1 ? "1 result" : `${results.length} results`} for “${query}”</p>
    <ul class="g-results">
      ${results.map(
        (r) => html`<li key=${`${r.section}:${r.id}:${r.name}`}>
          <a
            class="g-result"
            href=${guideHref(r.section, r.id)}
            onClick=${() => onPick()}
          >
            <span class="g-result-name">${r.name}</span>
            <span class="g-result-where">${label(r.section)}${r.group && r.group !== label(r.section) ? ` · ${r.group}` : ""}</span>
            ${r.snippet ? html`<span class="g-result-snippet">${r.snippet}</span>` : null}
          </a>
        </li>`,
      )}
    </ul>
  </div>`;
}

const CONTENT = {
  "how-it-works": HowItWorks,
  steps: StepsSection,
  results: ResultsSection,
  library: LibrarySection,
  analysis: AnalysisSection,
  exploration: ExplorationSection,
  faq: FaqSection,
  tips: TipsSection,
};

// ------------------------------------------------------------------------------------------------ page
export default function GuidePage({ params, query }) {
  const requested = params && params.section;
  const known = !requested || SECTION_IDS.has(requested);
  const current = requested && known ? requested : SECTIONS[0].id;
  const section = SECTIONS.find((s) => s.id === current);
  const term = query ? query.get("term") : null;
  const [search, setSearch] = useState("");
  const index = useMemo(buildIndex, []);
  const results = useMemo(() => searchIndex(index, search.trim()), [index, search]);
  const searching = search.trim().length > 0;
  useDocumentTitle(searching ? "Search · Guide" : `${section.label} · Guide`);

  useEffect(() => {
    if (searching) return undefined;
    if (!term) return undefined;
    // wait for the section (and its live tables) to render before scrolling
    let tries = 0;
    let timer = 0;
    const attempt = () => {
      if (scrollToTerm(term) || tries++ > 20) return;
      timer = window.setTimeout(attempt, 60);
    };
    timer = window.setTimeout(attempt, 30);
    return () => window.clearTimeout(timer);
  }, [current, term, searching]);

  const index_ = SECTIONS.findIndex((s) => s.id === current);
  const prev = index_ > 0 ? SECTIONS[index_ - 1] : null;
  const next = index_ < SECTIONS.length - 1 ? SECTIONS[index_ + 1] : null;
  const Content = CONTENT[current];

  return html`<${PageHeader}
      title="Guide"
      documentTitle=${false}
      description="How VeloArch takes a model to an architecture recommendation, the ideas behind the numbers, and answers to common questions."
      actions=${html`<${Button} href="#/" icon="house">Go to studies</${Button}>`}
    />
    <div class="g-layout">
      <aside class="g-aside"><${Toc} current=${current} search=${search} onSearch=${setSearch} /></aside>
      <div class="g-main">
        <${MobileNav} current=${current} search=${search} onSearch=${setSearch} />
        ${searching
          ? html`<${SearchResults} query=${search.trim()} results=${results} onPick=${() => setSearch("")} />`
          : html`<article class="g-article" aria-labelledby="g-section-title">
              ${!known
                ? html`<${Callout} kind="info" class="mb-16">
                    There is no guide section “${requested}”. Here is the first one.
                  </${Callout}>`
                : null}
              <header class="g-article-head">
                <h2 class="g-article-title" id="g-section-title">${section.label}</h2>
                <p class="g-article-lead">${section.lead}</p>
              </header>
              <${Content} term=${term} />
              <nav class="g-pager" aria-label="Guide sections">
                ${prev
                  ? html`<a class="g-pager-link" href=${guideHref(prev.id)}>
                      <span class="g-pager-dir"><${Icon} name="arrow-left" size=${14} />Previous</span>
                      <span class="g-pager-label">${prev.label}</span>
                    </a>`
                  : html`<span></span>`}
                ${next
                  ? html`<a class="g-pager-link is-next" href=${guideHref(next.id)}>
                      <span class="g-pager-dir">Next<${Icon} name="arrow-right" size=${14} /></span>
                      <span class="g-pager-label">${next.label}</span>
                    </a>`
                  : html`<span></span>`}
              </nav>
            </article>`}
      </div>
    </div>`;
}
