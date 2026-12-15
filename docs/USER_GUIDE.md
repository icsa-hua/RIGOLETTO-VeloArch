# VeloArch user guide

VeloArch takes a PyTorch model all the way to an architecture recommendation. It first measures the model and
estimates how it runs on hardware you choose. It then hands the model to the exploration engine, which searches
many candidate chip designs for one use case and recommends the one that fits best.

The same guide is in the app under **Guide** (with search), and every page explains itself in a line under its
title. For installation see the [README](../README.md); for the formulas see [MODEL.md](MODEL.md).

```
 VeloArch                                                    Exploration engine (in the study's own data)
 ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────────┐   ┌────────┐
 │ PyTorch  │──▶│ Analysis │──▶│ Roofline │──▶│ Model    │──▶│ Use case │──▶│ Exploration  │──▶│ Recom- │
 │ model    │   │ FLOPs,   │   │ latency, │   │ package  │   │ your     │   │ many         │   │ menda- │
 │ .pt/.pth │   │ memory   │   │ energy   │   │ ONNX +   │   │ model as │   │ candidate    │   │ tion   │
 └──────────┘   └──────────┘   └──────────┘   │ handoff  │   │ its AI   │   │ designs      │   └────────┘
   step 1         step 1         step 2       └──────────┘   │ workload │   └──────────────┘    step 5
                                                 step 3      └──────────┘       step 4
                                                                step 3          step 6: the report of it all
```

## 1. Studies

A **study** takes one model from its analysis to a recommendation for one use case, in six steps: **Model**,
**Hardware**, **Use case**, **Exploration**, **Results** and **Report**.

- The home page (**Studies**) lists your studies with a six-step progress strip, the use case, the last
  recommendation and when they changed. Open, rename or delete a study from its row.
- On the first visit the home page offers to **start with a PyTorch model**: **Upload** one or **Try a sample**.
  A study is created and opens at step 1 while the model is analysed.
- The **study switcher** in the top bar shows the open study; its menu lists your studies, **New study…** and
  **All studies**. On a step page the top bar also shows where you are, e.g. "3/6 Use case".
- The sidebar shows the six steps of the open study: a check mark on finished steps, a ring on the current step, and
  blocked steps greyed out with the reason in a tooltip. The **Library** is one collapsed row below them.
- Every step ends with the same bar: **Back** on the left, **Continue to** the next step on the right. When the next
  step is blocked, a short note says why.
- The screens are kept short on purpose. Explanations sit behind the small ⓘ icons; secondary information is in
  closed sections (click a row to open it) and, in full, in the **Report** (step 6).
- Each study keeps its own copy of the exploration data, the **study data**. The shared **base data** is never
  changed, so studies never affect each other. Deleting a study deletes its study data.

Steps 1, 2 and 6 are VeloArch's own and always work. Steps 3 to 5 need the exploration engine (AIrchitec); when it is
not installed they say so and show how to install it.

**Your workspace.** Everything you do is in a private, temporary workspace of your own: other visitors cannot see
it, and it is not kept. It is deleted after 30 minutes without use, when you choose **Start over** in the top bar
(which deletes everything at once and gives you a fresh, empty workspace), and when the server restarts. Every new
visit starts with an empty workspace; a reload keeps your work, and tabs open at the same time share it. Download
what you need (the study package, the report) before you leave. A server run with `VELOARCH_SESSIONS=0` has one
shared workspace instead, kept on the server.

**Locked parts.** The library's **More** pages (IP cards, design space, calibration and other engine internals),
uploading your own model files (loading a PyTorch file runs its code on the server) and the server settings need the
project password: choose **Unlock** and give it once; it holds for your session. Everything in a study, including
**Add your IP**, is open. Everything else is open: the sample models, models given by their totals, hardware, the roofline, studies,
use cases, your own IP cards, explorations, results and reports.

## 2. The six steps

### Step 1 · Model

Add the model and let VeloArch measure it.

- **Upload** the model file (`.pt` or `.pth`). Shared servers may not offer it: loading a PyTorch file runs its
  code on the server. Open **Class file (.py)** and add the class file when the file holds
  only weights (a state dict) or a model class of your own; the script must create the model with `model = …`, a
  `get_model()` function, or a class that takes no arguments.
- Give a **name**, the **task** (classification, segmentation, object detection, other) and the **input shape**,
  batch first, such as `1,3,224,224`. The task fills in a common shape.
- Or **Try a sample** (ResNet-18, a small classifier, a U-Net, a detector, YOLOv8n when Ultralytics is installed) and
  press **Analyse** next to it. Inside a study, **Change model** also offers a model you analysed before.

VeloArch loads the model in a separate worker process and runs one forward pass with an all-zero input. The page shows
four numbers (operations, memory traffic, intensity, parameters) and a chart of operations by layer type. The closed
**Layers** and **Source** sections hold the layer table, the precision and where the file came from; a single line
warns when part of the model could not be measured (the details are under **Notes** and in the report). Choosing
another model later resets steps 3 to 5 (you are asked first).

### Step 2 · Hardware

Estimate how the model runs on the hardware you choose.

- The **Targets** are all ticked at first: the presets (VPU, NPU and VPU+DVFS are generic illustrative embedded
  accelerators; GTX 1060 uses public specifications) and your own. **New architecture** asks for the MAC units, the
  clock, the memory bandwidth, the energy per FLOP and per byte, and shows the resulting peak, ridge point and power
  at peak.
- The **Results** table shows both latencies, energy, power and what bounds each target; **Columns** adds more.
  The chart below switches between the **Roofline** and one number at a time (latency, energy, power, throughput,
  utilisation). **Export** gives CSV or JSON.

The selection is saved with the study and used in the report.

### Step 3 · Use case

Tell the exploration engine which application your model serves.

1. **Choose a use case.** Each card shows its name and one line: power budget, AI compute and number of workloads.
   The panel on the right shows its budgets; **Use-case details** lists what it requires and the workloads it assumes.
2. **Use my model:** **Replace** (the default) makes your model the use case's AI workload and sets the AI
   workloads it assumed aside for this study; **Add** explores your model next to them. The ⓘ explains the choice.
3. **Rate** (inferences per second) and, if there is one, **Deadline** (ms). When your model replaces a workload that
   has them, they are filled in; the ⓘ says where they came from. The precision is under **Advanced**.
4. Press **Attach model**. A progress bar shows exporting the model to ONNX, checking it, adding it to the study data
   and assigning it to the use case.

The panel then says **Attached** (and how many workloads your model replaces). **Attach details** holds the
operation-count cross-check (VeloArch's count against the exploration engine's), any operator the engine could not
read, and **Download package** (`model.onnx` + `handoff.json`). If you change the rate, deadline, precision or mode
afterwards, a line asks you to **Attach again**. Choosing another use case later detaches the model and resets the
exploration (you are asked first).

### Step 4 · Exploration

Let the exploration engine search the design space.

- One card names the use case, your model and how many other workloads run with it, and the design-space profile
  (Quick or Full, chosen in **Settings**). **Workloads explored together** lists them.
- **Advanced** holds the **Sensitivity samples** (Monte Carlo samples; 0 skips the robustness check) and the
  **seed** (the same seed repeats the same random draws).
- Press **Run exploration**. One progress bar shows the stage, the counts and the elapsed time; **Cancel** stops it.

The exploration runs on the server: you may leave the page or reload it; it picks the running exploration up again.
When it finishes, the app opens the results. Quick takes seconds; Full searches the complete space and can take
minutes the first time. Earlier runs of the study are under **Previous runs**.

#### Your IP (optional)

Explore with an IP block of your own. Before you run the exploration, press **Add your IP** under **Your IP**: the
IP card wizard opens in the study's own data and asks for the block's values step by step. The exploration then
uses your card next to the generic ones. **Results** and the **Report** show **With your IP**: the best designs
that use your card. Your card stays in your workspace and is deleted with it.

### Step 5 · Results

Three tabs: **Recommendation**, **Alternatives** and **Details**. See section 3. When you added your own IP card,
**With your IP** shows the best designs that use it.

### Step 6 · Report

One document for the study, and the place where everything the steps keep short is written out in full: the model
analysis with every layer and warning, the roofline table with both latencies, the use case's requirements and the
workloads it assumed, the attach cross-check, the exploration settings, the recommendation with its reasons,
robustness and trust, **With your IP** when you added a card, the top alternatives, and the exploration engine's own
report parts. Untick parts
under **Contents** to leave them out, then **Save as PDF** (a print view; choose "Save as PDF" as the printer) or
**Download Markdown**. Without the exploration engine the report holds the VeloArch part only.

## 3. Reading the results

### The hardware comparison (step 2)

- **Roofline chart.** Both axes are logarithmic: arithmetic intensity (FLOP/B) across, performance (FLOP/s) up.
  Each hardware target is a line that rises (the memory limit; its slope is the bandwidth) and then runs flat (the
  compute limit, the peak). Your model is a mark on each line at its arithmetic intensity: on the rising part it is
  memory-bound, on the flat part compute-bound.
- **Compare chart.** One number at a time — latency, energy, average power, throughput or utilisation — for every
  model and target. Switch on the log scale when the values differ a lot.
- **Table.** Every number for every pair, with the best value per model marked. Two latencies are shown: the
  **ideal** one (the whole model with compute and memory overlapping perfectly, an optimistic bound) and the
  **layer-by-layer** one (each layer bounded on its own, no fusion, the cautious bound). Quote both.

### The recommendation (step 5)

The **Recommendation** tab starts with a headline card: the **recommended architecture** by its short name, whether
it **meets every requirement** (or how many it violates), a **Block diagram** button, and four numbers: latency
against the deadline, power, area and the capacity used on the busiest engine. A single warning line appears above it
only when no design meets every requirement.

Below the card, closed rows open on a click:

- **Your model on this architecture**: its latency against the deadline and the load it puts on the engines, next to
  the roofline estimate of step 2. The two differ because they model different things: step 2 is one accelerator,
  the exploration engine a whole system (host core, several engines, memories, interconnect, offload costs).
- **Why this design** (what decided against the runner-up), **What would change it**, **Close alternatives**,
  **Robustness** and **Trust**.
- On a server with partner IPs (`VELOARCH_PARTNER_IPS=1`) only: **Partner IP**, **Portfolio gaps** and
  **Reference design** (the best design without the project's own IP). The same holds for these parts of the
  report.

The **Alternatives** tab has the **Pareto front** (every mark a candidate design; pick the two numbers on the axes;
filled marks are feasible, hollow ones are not; the marker shape shows how the accelerator is integrated; click up
to three marks to select them), **All designs** (every evaluated design; **Filters**, and column views from **Key** to
**All metrics**) and **Compare** (two or three selected designs side by side).

The **Details** tab has the **Diagram** of the selected design, the **Sensitivity** (how often the ranking holds
when uncertain inputs vary, and which inputs could swap the top two) and the **Trust** (where the numbers behind
the result come from, and the weakest source among them).

| Number | What it means | Good when |
| --- | --- | --- |
| Feasible | The design meets every requirement and budget | Yes |
| Latency vs deadline | Latency divided by the deadline (or by the time between two runs) | At most 100 % |
| Capacity used | How much of the busiest engine's throughput the workloads need | At most 100 % |
| Power | Leakage, work and clock power of the whole design | Low, within the budget |
| Area | Chip area of the host core, accelerators, memories and other blocks | Low, within the budget |
| Interconnect load | The share of the system interconnect the traffic uses | Below the use case's limit |
| Score | Weighted distance from the best value of every objective | Low |
| Stable | Rank 1 stays first when uncertain inputs vary | Yes |

Both VeloArch and the exploration engine use analytical models: use them to compare options early and to see what
limits a design, and confirm the chosen design with measurements.

## 4. The library

The library holds what studies are made of. In the sidebar it is one collapsed **Library** row: open it for
Models, Hardware, Use cases and Explorations, and open **More** for the other pages. Pages that show exploration data have a **Data** control in the top
bar: a study's data, or the **base data** (read-only). To change a use case, a workload or an IP card, open or create
a study first; the change belongs to that study alone. Items made in a study are marked **New**, base items changed
in it **Adjusted**.

| Page | What it is for |
| --- | --- |
| Models | Every analysed model: its analysis, rename, delete, start a study from it. |
| Hardware | Preset hardware and your own architectures: create, duplicate, edit, delete. |
| Roofline | Compare several models on several targets at once, outside a study. |
| Use cases | Every use case: profile, requirements, workloads. Create, duplicate or edit one in a study. |
| Workloads | DNN and non-AI workloads, layer by layer; import an ONNX model directly. |
| IP cards | The hardware building blocks and the source of every value: the generic templates and your own cards. Create or adjust a card in a study. |
| Explorations | Every exploration run, with the same result views as a study. |
| Across use cases | How each design fits every use case, the minimal change, platform families and a design builder. |
| Design space | The dimensions and values the exploration searches. |
| Calibration | Fit correction factors from measurements and apply them to a study. |
| Reports | Reports over one or more use cases, to print or download. |

Pages from Use cases onwards need the exploration engine.

## 5. Concepts

### Analysis (VeloArch)

| Term | Meaning |
| --- | --- |
| FLOPs | Floating-point operations of one inference. One multiply-accumulate (MAC) counts as 2 FLOPs. |
| Memory traffic | Bytes moved: the network input, and the weights and outputs of every convolution and linear layer. |
| Arithmetic intensity | FLOPs per byte moved. High: compute-heavy; low: memory-hungry. |
| Precision | The number format of the parameters (fp32, fp16, bf16, int8); it sets the bytes per value. |
| Partial analysis | The forward pass failed or nothing was counted: the numbers are incomplete. |
| Coverage | The share of FLOPs inside the layers measured one by one; attention products and recurrent layers are only in the total. |
| MAC units | Multiply-accumulate units working in parallel, one MAC per cycle each. For a GPU: its FP32 cores. |
| Peak compute | `2 × MAC units × clock`: the most the hardware can compute per second. |
| Ridge point | Peak compute / memory bandwidth: above it a model is compute-bound, below it memory-bound. |
| Latency (ideal) | `max(FLOPs / peak, bytes / bandwidth)`: the optimistic bound. |
| Latency (layer by layer) | Each layer bounded on its own and added up: the cautious bound. |
| Energy | `FLOPs × energy per FLOP + bytes × energy per byte`. |
| Average power | Energy / latency. |
| Utilisation | Attainable performance / peak. It shows how well compute is used, not how good the hardware is: compare latency and energy first. |
| Bottleneck, bound ratio | Compute or memory; how far the model sits from the ridge point. |
| DVFS | Lower clock and voltage together; energy per operation falls with the square of the voltage. VPU+DVFS is the VPU at 0.7 × clock. |

The formulas, the presets and what changed in 2.0 are in [MODEL.md](MODEL.md).

### Exploration (the exploration engine)

| Term | Meaning |
| --- | --- |
| Use case | An application the chip must serve: what matters most, its limits, its platform, its workloads. |
| Criteria and importance | What the use case rates (performance, timing, AI support, power, area, safety, security, …); importance weights the ranking. |
| Requirements and filters | Statements a design must meet; hard filters remove a candidate before it is evaluated. |
| Budgets | Limits on power, area, interconnect load and host-core load. |
| Workload | A DNN (layers at a rate) or non-AI work (cryptography, networking, monitoring, safety, control loops). |
| Primary / optional | A primary workload must be served; an optional one is reported only. |
| Rate and deadline | How often a workload runs, and the longest one run may take; both carry a basis (who stated it). |
| IP card | One hardware building block with its clock, compute, memories, energy, area and integration options; every value has a source. |
| Host core | The use case's main processor: runs software, controls accelerators, takes layers no accelerator takes. |
| Integration pattern | In-core (an ISA extension), tightly coupled (in the core's cluster), decoupled (own domain, over the interconnect), hybrid. |
| Platform | The chip skeleton: domains, memories, bandwidths, optional DRAM. |
| Design point | One complete candidate design, evaluated with analytical formulas. |
| Design space, profile | Every design the engine considers; Full searches all of it, Quick a reduced part. |
| Feasible, violation | Feasible means no violation (missed deadline or rate, overload, exceeded budget, missing function). |
| Objectives | Latency vs deadline, capacity used, power, area, interconnect load; all minimised. |
| Pareto front | The feasible designs no other feasible design beats on every objective. |
| Score and rank | Feasible first, then fewer violations, then the weighted, budget-relative score; lower is better. |
| Recommendation, runner-up | Rank 1 and its closest rival, with what decided between them. |
| Reference design | The best design without the project's own IP blocks, shown next to rank 1 for comparison. |
| Sensitivity, stable | Re-ranking with uncertain inputs varied at random; stable when rank 1 nearly always stays first. |
| Provenance, trust | Each value's source: A assumption, E estimate, D document, P partner statement, C calibrated, M measured; a result's trust is its weakest important source. |
| Calibration | Correction factors fitted from measurements. |
| Fit, minimal change, family | How a fixed design serves another use case; the smallest edit to make it fit; the fewest designs that serve a group of use cases. |
| Study data, base data | Your changes, kept per study; the engine's reference data, never changed. |

## 6. Settings

**Settings** holds the theme (light, dark or the system's), the exploration **profile** (Full or Quick; changing it
may need **Unlock**, because it applies to the whole server) and, under **About**, the versions (VeloArch and the
exploration engine), the limits (largest upload, analysis time limit, largest input), whether sign-in is on, the
session (private, and after how many idle minutes it is cleared, or shared), and links to the API documentation. The
data folder shown there is your workspace's temporary folder on the server.

## 7. FAQ and troubleshooting

**The model file does not load.** A weights-only file needs its class file (`.py`). A model saved from a script run
directly needs that script as the class file. YOLO checkpoints need `pip install ultralytics` on the server.

**The analysis is partial.** The forward pass failed or nothing was counted. Check that the input shape matches the
model (channels, size); the warning gives the reason.

**The analysis was stopped.** Each analysis has a time limit (300 s by default, `VELOARCH_ANALYSIS_TIMEOUT`). Try a
smaller input or ask the operator to raise it.

**Class files are refused.** The server runs with `VELOARCH_ALLOW_CODE_UPLOAD=0`. Upload a whole model or a
TorchScript file.

**The model cannot be attached.** The page names the reason: models given by their totals have no layers to export,
3-D convolutions are not supported by the exploration engine, and a model in which nothing was counted cannot be
cross-checked.

**The exploration engine is not installed.** With access to its repository, in the VeloArch folder:
`git submodule update --init`, then `pip install -e external/airchitec`, then restart VeloArch.

**The FLOPs cross-check is not 1.00×.** VeloArch measures the PyTorch model; the engine reads the exported ONNX
graph. Small differences are normal; a large one means some operators were not imported (they are listed).

**The exploration takes long.** Choose Quick in Settings and 0 Sensitivity samples (step 4, Advanced) for a fast check; the first Full
exploration of a use case does the most work. You may leave the page while it runs.

**No design is feasible.** Read the violations of rank 1. A rate or deadline the platform cannot meet, or a tight
budget, are the usual causes; check the values in step 3, or add your model alongside instead of replacing.

**VPU and NPU latencies are half of 1.x.** Version 2.0 counts every MAC unit as 2 FLOPs per cycle on every target;
1.x did so only for the GPU. See [MODEL.md](MODEL.md), section 7.

**Why do the recommendation and step 2 show different latencies?** Step 2 is the roofline of one accelerator; the
exploration engine models a whole system.

**Where is my data?** Nowhere permanent. It lives in your temporary workspace and is deleted when the workspace
ends. Download what you need (the study package, the report) before you leave; **Start over** deletes everything at
once. On a server run with `VELOARCH_SESSIONS=0` it is in the data folder: stop VeloArch and copy it to back it up.

**My work is gone.** The workspace ended: 30 minutes without use, **Start over** (also from another tab), or a
server restart. The app then starts again with an empty workspace.

**Something is locked.** Choose **Unlock** and give the password. After 5 wrong tries, choose **Start over** to try
again. A server without a password keeps the locked parts locked, unless only your own computer can reach it.

**“VeloArch is busy right now.”** All workspaces of the server are in use. Try again in a few minutes.

**“invalid Host header”, “cross-site request refused”, upload too large.** These are server settings
(`VELOARCH_ALLOWED_HOSTS`, the reverse proxy's headers, `VELOARCH_MAX_UPLOAD_MB`); see
[DEPLOYMENT.md](DEPLOYMENT.md).

## 8. Keyboard and tips

- **Tab** / **Shift Tab** move between controls; **Enter** or **Space** presses the focused one; **Esc** closes a
  dialog, menu or drawer and clears a search box; **←** / **→** switch tabs (**Home** / **End** jump to the ends).
- Every chart has a **Table** button with the same numbers.
- Addresses of guide entries and of the base data are shareable. Your studies are in your private workspace, so a
  colleague cannot open them (only on a server with one shared workspace).
- Long jobs run on the server; the jobs indicator in the top bar lists them.
- Tables sort when you click a column title.
- Reports open in a print view: use the browser's Print to save them as PDF.
