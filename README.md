# VeloArch

VeloArch takes a PyTorch model from analysis to an architecture recommendation. It measures the model (FLOPs and
memory traffic, layer by layer), estimates how it runs on accelerator hardware with the roofline model, and then
hands it to an architecture exploration engine that recommends a chip architecture for a use case.

EU RIGOLETTO project · Harokopio University of Athens · MIT licence

## The flow

Everything happens in a **study**: one model, taken step by step to a recommendation for one use case.

| Step | What you do | What you get |
| --- | --- | --- |
| 1. Model | Upload a `.pt`/`.pth` file (plus its class file when needed) or pick a sample | FLOPs, memory traffic, arithmetic intensity, a layer table |
| 2. Hardware | Choose preset or custom hardware | Roofline chart, latency (ideal and layer by layer), energy, power, bottleneck |
| 3. Use case | Pick the use case the model serves, give its rate and deadline, attach the model | The model as the use case's AI workload, with a FLOPs cross-check |
| 4. Exploration | Run the design-space exploration | Live progress while many candidate designs are evaluated |
| 5. Results | Read the recommendation, the alternatives and the details | The recommended architecture, why, the runner-up, sensitivity, trust |
| 6. Report | Open the study report | One document to print, save as PDF or download as Markdown |

Each screen shows only what you need to go on: one main action, a few numbers, and "Continue" in the same place at
the bottom right. Explanations sit behind small ⓘ icons and closed sections; the report writes everything out in full.

The **library** (one collapsed row in the sidebar) holds what studies are made of: models, hardware, roofline comparisons, use cases, workloads, IP
cards, explorations, across-use-case fits, the design space, calibration and reports.

Steps 1, 2 and 6 are VeloArch's own and always work. Steps 3 to 5 need the exploration engine, **AIrchitec**, a
separate private project included as an optional git submodule (see below).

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

Then open <http://127.0.0.1:5001>. Your data (models, studies, explorations) is kept in `var/` next to the code;
`veloarch serve --data-dir PATH` or `VELOARCH_DATA_DIR` puts it elsewhere. On the Studies page, upload a model or
try a sample to start your first study.

### The exploration engine (optional)

AIrchitec lives in `external/airchitec` as a private git submodule. With access to its repository:

```bash
git submodule update --init
pip install -e external/airchitec
```

Restart VeloArch afterwards. Without it, VeloArch works fully for model analysis, hardware comparison and reports;
the exploration steps show how to install it.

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
- [Architecture](docs/ARCHITECTURE.md): how the server, the worker processes and the exploration engine fit
  together; the security model.
- [Deployment](docs/DEPLOYMENT.md): Docker, settings, authentication, reverse proxies, backups, upgrades.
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
