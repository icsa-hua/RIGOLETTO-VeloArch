# VeloArch

**From an AI model to a recommended chip architecture, in one web app.**

VeloArch answers one question: *which hardware architecture should run this neural network for this use case?*
It joins two tools into one flow:

1. **Model analysis (VeloArch).** It measures a PyTorch model (FLOPs and memory traffic, layer by layer) and shows
   how fast and efficiently it runs on processors and accelerators (the roofline model).
2. **Architecture exploration (AIrchitec).** It places the model in a project use case, tries hundreds of hardware
   designs (vector units, neural accelerators, how they attach to the main core, clocks, memories) and recommends
   the best one, with alternatives, trade-offs and a report.

**Try it:** <https://veloarch-711620281360.europe-west1.run.app> (no login; every visit is private and starts empty).

EU RIGOLETTO project · Harokopio University of Athens · MIT licence

## How to use it

Everything happens in a **study**: one model, taken step by step to a recommendation for one use case. Each screen
has one main action and **Continue** at the bottom right; details sit behind ⓘ icons and in the report.

| Step | What you do | What you get |
| --- | --- | --- |
| 1. Model | Pick a sample model (or upload your own on a private install) | FLOPs, memory traffic, a layer table |
| 2. Hardware | Choose preset or custom hardware | Roofline chart, latency, energy, power, bottleneck |
| 3. Use case | Pick the project use case and the rate (inferences per second) | The model attached as the use case's AI workload |
| 4. Exploration | Optionally **Add your IP** (your own hardware block), then **Run exploration** | Hundreds of designs evaluated, in about a minute |
| 5. Results | Read the recommendation | The recommended architecture, **With your IP** (the best designs that use yours), **Needs an IP for** (functions no block covers), alternatives |
| 6. Report | Open or download the report | One document to print, save as PDF or download |

**For partners: your own IP.** On step 4, **Add your IP** opens a short form for your block (kind, processing
elements, clock, area, power; advanced fields are optional). The exploration then considers it next to the generic
building blocks, and the results show how designs with your IP compare. Your card lives only in your session.

**Nothing is stored.** Each visitor works in a private, temporary session. It is deleted after 30 idle minutes, with
**Start over** in the top bar, or when the server restarts. Download your report before you leave.

**No partner data.** The consortium partners' IP cards are not in the app: explorations use generic building blocks
and the IP you add. Use cases are the project's.

**No login.** The study flow, including **Add your IP**, is open to everyone. The library's **More** pages (IP cards,
design space, calibration and other engine internals), uploads of own model files and server settings open only with
the project password (**Unlock**, once per session).

The **library** (sidebar) holds what studies are made of: models, hardware, use cases, workloads, IP cards,
explorations and reports. Steps 1, 2 and 6 work on their own; steps 3 to 5 need the exploration engine, AIrchitec,
a separate private project included as a git submodule (see below).

## Quick start

You need Python 3.10 or newer (3.11 is tested) and git.

### With conda

```bash
conda create -n veloarch python=3.11
conda activate veloarch
pip install -r requirements.txt
pip install -e .
```

### With a plain virtual environment

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
pip install -e .
```

On Linux machines without an NVIDIA GPU, install the smaller CPU build of PyTorch first:
`pip install torch==2.15.0 torchvision==0.29.2 --index-url https://download.pytorch.org/whl/cpu`.

### Run

```bash
python app.py                      # starts the server and opens the browser
# or
veloarch serve                     # the same, without opening the browser
```

Then open <http://127.0.0.1:5001>. On the Studies page, upload a model or try a sample to start your first study.

**Your workspace is private and temporary.** Every browser gets a workspace of its own: nothing is shared with
other visitors and nothing is kept. A workspace is deleted after 30 minutes without use
(`VELOARCH_SESSION_IDLE_MIN`), when you choose **Start over** in the top bar, and when the server stops or starts.
Every new visit starts with an empty workspace; a reload keeps your work, and tabs open at the same time share it.
Download what you want to keep (the study package, the report) before you leave. To keep your work on your own computer, start the server with `VELOARCH_SESSIONS=0`: there is then one
workspace, kept in `var/` next to the code (`veloarch serve --data-dir PATH` or `VELOARCH_DATA_DIR` puts it
elsewhere).

**Own model files.** Loading a PyTorch file runs its code on the server. A server others can reach therefore offers
no uploads of own model files and no change of server settings, unless it has a password (`VELOARCH_LOCK_PASSWORD`)
that unlocks them once per workspace (**Unlock**); the same password opens the library's **More** pages. Everything
else is open to everyone: sample models, models given by their totals, hardware, studies, your own IP cards,
explorations, results and reports. A server that only your own computer can reach is fully open when it has no
password.

### The exploration engine (optional)

AIrchitec lives in `external/airchitec` as a private git submodule. With access to its repository:

```bash
git submodule update --init
pip install -e external/airchitec
```

Restart VeloArch afterwards. Without it, VeloArch works fully for model analysis, hardware comparison and reports;
the exploration steps show how to install it.

By default the exploration engine runs on a public copy of its data, built at start: the partner IP cards and
everything built on them are removed, and so is every sentence that names them. Explorations use the generic cards
and the IP cards you add yourself (step 4, **Your IP**). `VELOARCH_PARTNER_IPS=1` brings the partner IPs back. The
full version with partner IPs is kept at the git tag `v2.0.0-with-partner-ips`.

### YOLO models (optional)

`pip install ultralytics` (AGPL-3.0) to analyse Ultralytics checkpoints such as the
bundled `yolov8n.pt`.

## Command line

```bash
veloarch serve [--host H] [--port P] [--data-dir DIR] [--open]
veloarch analyze test_models/classification/resnet18_full.pt --shape 1,3,224,224
veloarch handoff MODEL.pt [--code CLASS.py] --shape 1,3,224,224 --out DIR [--rate 30] [--deadline 33]
veloarch version
```

`analyze` prints the FLOPs, memory traffic and the roofline on the preset hardware; `handoff` writes the model
package (`model.onnx` + `handoff.json`) and checks it with AIrchitec when it is installed. Both run the model in
the current process: use them only with files you trust.

## Tests

```bash
pip install -r requirements-dev.txt
python -m playwright install chromium      # only for the browser test
python -m pytest -q                        # unit, API, security and bridge tests
VELOARCH_E2E=1 python -m pytest -q tests/test_e2e.py   # the browser test (starts its own server)
```

## Documentation

- [User guide](docs/USER_GUIDE.md): every step and library page, and how to read the results. The same content is
  in the app under **Guide**.
- [Analytical model](docs/MODEL.md): formulas, conventions and what changed in 2.0.
- [Architecture](docs/ARCHITECTURE.md): how the server, the workspaces, the worker processes and the exploration
  engine fit together; the security model.
- [Deployment](docs/DEPLOYMENT.md): Docker, settings, workspaces and the lock, authentication, reverse proxies,
  backups, upgrades, Google Cloud Run.
- [API](docs/API.md): the HTTP API for scripts.
- [Γρήγορη εκκίνηση](docs/QUICKSTART_EL.md): quick start in Greek.
- [Changelog](CHANGELOG.md)

## Credits

VeloArch is developed at Harokopio University of Athens within the EU RIGOLETTO project. The architecture
exploration engine is AIrchitec, a separate design-space exploration project, used through its API. The roofline
model follows S. Williams, A. Waterman and D. Patterson, “Roofline: an insightful visual performance model for
multicore architectures”, Communications of the ACM 52(4), 65–76, 2009.

VeloArch is released under the [MIT licence](LICENSE). Third-party components bundled with the web UI are listed
in `veloarch/web/assets/vendor/VENDOR.md` and `third_party/`.
