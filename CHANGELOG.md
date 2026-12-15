# Changelog

All notable changes to VeloArch. Versions follow [semantic versioning](https://semver.org/).

## 2.1.0 — 2026-12

A public link, open to everyone, that stores nothing and keeps the partner IPs out.

### Changed

- **Private, temporary workspaces.** Every visitor works in a workspace of their own (a signed session cookie);
  nothing is shared and nothing is kept. Every new visit starts with an empty workspace; a reload keeps the work.
  A workspace is deleted after 30 idle minutes (`VELOARCH_SESSION_IDLE_MIN`), with **Start over** in the top bar,
  and when the server stops or starts. `VELOARCH_SESSIONS=0` keeps the 2.0 behaviour (one shared workspace in the
  data folder).
- **No login.** The study flow is open to everyone, including your own IP cards. One password
  (`VELOARCH_LOCK_PASSWORD`, **Unlock**, once per workspace) opens the library's **More** pages (IP cards, design
  space, calibration and other engine internals), uploads of own model files (loading a PyTorch file runs code on
  the server) and the server settings.
- **Open needs.** Some required system functions (e.g. a security module or hypervisor support) were offered only
  by partner IPs. They are now listed under the recommendation as **Needs an IP for: …** instead of making every
  design infeasible; a card of your own that offers one makes it an ordinary requirement again.
- **Partner IPs are removed** (`VELOARCH_PARTNER_IPS=0`). The exploration engine runs on a public copy of its data,
  built at start: without the partner IP cards, the project IP inventory and its source extracts, the NPU templates
  built on partner IPs and the IP-level requirements, and without any sentence that names a project IP or its
  partner. Use cases are unchanged. The assumptions register keeps only the entries that name no partner IP, and
  the engine's own CLI results are no longer shown. The version with partner IPs is tagged
  `v2.0.0-with-partner-ips`; `VELOARCH_PARTNER_IPS=1` brings them back.
- Cloud Run: no storage bucket, session affinity, the global login removed (`deploy/gcp-deploy.sh`).

### Added

- **Your IP.** On a study's Exploration step, **Add your IP** opens the IP card wizard in the study's own data. The
  exploration then includes your card next to the generic ones, and Results and the Report show **With your IP**:
  the best designs that use it.
- `GET /api/session`, `POST /api/session/unlock`, `POST /api/session/reset`; the `X-VeloArch-Workspace` response
  header. Tests: `tests/test_sessions.py`.

## 2.0.0 — 2026-12

VeloArch 2 is one tool that takes a PyTorch model from analysis to an architecture recommendation. It is a rewrite:
a new server, a new UI, a corrected analytical model and an optional, integrated architecture exploration engine.
**Several results differ from 1.x**; read "Results that change" before comparing numbers.

### Results that change

- **MAC units and FLOPs are consistent.** One MAC is 2 FLOPs everywhere, and a hardware target's `parallel_units`
  counts MAC units, so its peak is `2 × units × clock`. Version 1.x used `units × clock` for the VPU and NPU presets
  but `cores × 2 × clock` for the GTX 1060. VPU, NPU and VPU+DVFS peaks and ridge points double, and
  **compute-bound latencies on them halve** (ResNet-18 on the VPU: 14.2 ms → 7.09 ms). GTX 1060 latencies do not
  change. Custom architectures entered as `cores × 2` for a GPU must be re-entered with the plain core count.
- **GTX 1060 energy per FLOP** is the TDP left after memory power, divided by the peak: 25.9 pJ instead of 27.4 pJ.
  The old value counted memory energy twice; ResNet-18 averaged 122 W, above the 120 W TDP. It now uses 96.0 mJ at
  116 W.
- **Transposed convolutions** (`ConvTranspose1d/2d/3d`) are counted: FLOPs from their input size, weights and
  outputs in the memory traffic.
- **PyTorch's FLOP counter** (`FlopCounterMode`) gives the total FLOPs and cross-checks the per-layer hooks, so
  attention, functional matrix products and recurrent layers are no longer missing. A warning names the layer types
  outside the layer table when they hold more than 5 % of the FLOPs.
- **Memory traffic** includes the network input and uses the parameters' element size (2 bytes for fp16 and bf16)
  instead of always 4 bytes.
- **Partial analyses** are flagged only when the forward pass failed or nothing was counted, with the reason in plain
  words; errors are no longer swallowed.
- **New metrics:** layer-by-layer latency (each layer bounded on its own, no fusion) next to the ideal latency, and
  average power. A model with no memory traffic is compute-bound (was "unknown"); non-finite values are `null`.
- Inputs are validated: negative or non-finite hardware values and invalid input shapes are refused with a message.

See [docs/MODEL.md](docs/MODEL.md) for the formulas and a worked example.

### Added

- **Studies**: one model taken step by step to a recommendation for one use case — Model, Hardware, Use case,
  Exploration, Results, Report — with a progress strip, a continue button on every step and a study switcher.
- **Architecture exploration** through AIrchitec, an optional private git submodule (`external/airchitec`), mounted
  in the same server at `/airchitec/api`. Attach a model to a use case (replace its AI workload or add alongside,
  with rate, deadline and precision), run the exploration with live progress, and read the recommendation, the
  Pareto alternatives, sensitivity and trust. Each study keeps its own exploration data; the engine's base data is
  never changed. VeloArch works fully without it.
- **Model package**: ONNX export plus `handoff.json` (AIrchitec's import contract 1.0), with a FLOPs cross-check
  between VeloArch and the exploration engine; downloadable as a zip; `veloarch handoff` on the command line.
- **Library**: models, hardware, roofline comparisons, use cases, workloads, IP cards, explorations, across use
  cases, design space, calibration and reports, with study data or base data as scope.
- **Report** per study: the model analysis, the roofline table and the exploration results in one document; print,
  save as PDF or download as Markdown.
- **Guide** in the app: how it works, the six steps, reading the results, analysis and exploration concepts, FAQ and
  troubleshooting, keyboard and tips, with search. It replaces the 1.x textbook page, with its errors corrected.
- **Command line**: `veloarch serve | analyze | handoff | version`; `python app.py` still starts the app and opens
  the browser.
- **Bundled samples**: ResNet-18, a simple classifier, a simple U-Net, a simple detector and YOLOv8n (with
  Ultralytics), analysable in one click.
- **Deployment**: Dockerfile (CPU PyTorch, non-root user, `/data` volume, health check), docker-compose file, pinned
  requirements, `pyproject.toml` package, health and info endpoints, documentation (`docs/`).
- **Tests**: roofline maths and presets, golden analysis values, every sample, loader errors, worker timeouts and
  crashes, package export validated by the exploration engine, API contract, security, the engine mount, and an
  opt-in browser test of the whole study.

### Changed

- **Server**: Flask replaced by FastAPI on uvicorn, one process. Long operations are jobs with progress and cancel.
  The 1.x endpoints remain: `GET /api/presets` and the multipart `POST /api/evaluate` keep their shapes.
- **Isolation**: models are loaded and analysed in separate worker processes with a time limit
  (`VELOARCH_ANALYSIS_TIMEOUT`), killed with their process group on timeout or cancel; the server never imports
  torch.
- **UI**: a new monochrome interface, light by default (dark and system themes in Settings), usable down to phone width and by keyboard, with
  charts that each have a table view. No CDN: every library is vendored, and there is no build step.
  Screens are kept short: each step shows one main action, at most four numbers and one warning line, and
  "Continue" always in the same place; explanations sit behind ⓘ hints and closed sections, tables show six
  columns with a Columns menu, and the study report writes everything out in full. The library is one collapsed
  sidebar row.
- **Model loading**: state dicts load strictly when they match, report missing and unexpected keys otherwise, and
  refuse weights that match nothing; plain messages for missing `ultralytics` and for classes saved from `__main__`.
- **Settings** come from `VELOARCH_*` environment variables (see docs/DEPLOYMENT.md).
- The sample weights `simple_clf.pth`, `simple_unet.pth` and `simple_det.pth` were regenerated so that each loads
  strictly into its class file; `generate_test_models.py` was fixed.

### Security

- Binds to `127.0.0.1` by default (1.x listened on every interface with Flask's debugger on).
- Optional HTTP Basic authentication; Host header check against DNS rebinding; CSRF protection (`X-VeloArch: 1`
  header and Origin check on every write); request size limit; path traversal guard; strict Content-Security-Policy
  and security headers; internal errors answer with an error id instead of a traceback.
- `VELOARCH_ALLOW_CODE_UPLOAD=0` refuses uploaded class files. The trust model (uploaded models execute code) is
  documented.
- The exploration engine's upload and revert/restore routes are guarded against path traversal.

### Removed

- `src/` (the engine moved to the `veloarch` package), `src/veloarch_demo.py` (superseded), and `templates/` (the
  1.x page and textbook; the textbook's content is in the Guide).

## 1.x

The first versions: a Flask app with one page, hook-based FLOP counting for Conv and Linear layers, the roofline on
four preset targets and a textbook page of terms.
