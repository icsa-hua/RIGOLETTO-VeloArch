# VeloArch architecture

VeloArch is one Python process that serves one web application. Inside it, VeloArch's own API analyses models and
evaluates the roofline; the exploration engine (AIrchitec, an optional private submodule) is mounted as a second
API. Model code never runs in the server process: it runs in short-lived worker processes.

## 1. Overview

```
                          Browser (single-page UI: Preact + htm, ES modules, no build step)
                                    │  HTTP: /  /assets/*  /api/*  /airchitec/api/*
                                    ▼
┌───────────────────────────────── uvicorn, ONE process, ONE worker ──────────────────────────────────┐
│  Security middlewares (pure ASGI, outermost first):                                                 │
│  security headers › error shield › Host check › Basic auth › path guard › CSRF › body size limit    │
│                                                                                                     │
│  FastAPI root app (veloarch.server.app.create_app)                                                  │
│   ├── /  and /assets/*      static UI (veloarch/web), Cache-Control: no-cache                       │
│   ├── /api/*                VeloArch API (routes_velo.py, routes_studies.py)                        │
│   │     ├── roofline        veloarch.roofline: pure Python, evaluated in-process (fast)             │
│   │     ├── jobs            JobManager: thread pool, in-memory job list  ─────────┐                 │
│   │     └── studies         studies.py: steps, attach, explore                    │                 │
│   └── /airchitec/*          exploration engine (AIrchitec's FastAPI app, mounted) │                 │
│         ├── guarded import route and revert/restore guard (airchitec_bridge.py)   │                 │
│         └── its own job runner (explorations, families) in threads                │                 │
└───────────────────────────────────────────────────────────────────────────────────┼─────────────────┘
                                    │ reads/writes                                  │ spawns, with a timeout
                                    ▼                                               ▼
         Data folder (VELOARCH_DATA_DIR, default ./var)         Worker processes: python -m veloarch.worker
          models/  handoffs/  studies/  architectures.json      load the model (torch), analyse it, or export
          settings.json  tmp/                                   ONNX + handoff.json; one per task, own process
          airchitec/scenarios/<study id>/  airchitec/runs/      group, killed on timeout or cancel
                                    ▲
                                    │ reads (never writes)
         external/airchitec/  config/  data/  (the engine's code, configuration and base data)
```

## 2. Components

| Part | Where | What it does |
| --- | --- | --- |
| Roofline model | `veloarch/roofline.py` | Hardware (`Architecture`, presets), workloads and `evaluate()`. Pure Python, no torch: the server imports it. |
| Model analysis | `veloarch/analysis.py` | Loads a PyTorch file and measures FLOPs and memory traffic (hooks + FLOP counter). Runs only in a worker. |
| Model package | `veloarch/handoff.py` | Exports ONNX and writes `handoff.json` (AIrchitec's import contract v1.0). Runs only in a worker. |
| Worker | `veloarch/worker.py` | `python -m veloarch.worker TASK RESULT`: one task in a child process; `run_task()` is the parent side. |
| Settings | `veloarch/config.py` | `Settings.from_env()`: environment variables with safe defaults (see DEPLOYMENT.md). |
| Server | `veloarch/server/` | `app.py` (assembly), `security.py`, `jobs.py`, `store.py` (persistence), `routes_velo.py`, `routes_studies.py`, `studies.py`, `tasks.py`, `airchitec_bridge.py`. |
| Web UI | `veloarch/web/` | `index.html`, `assets/js/app.js` (shell and route table), `assets/js/lib/*` (components, API client, charts, jobs, study context), `assets/js/pages/**` (one module per page, loaded on demand), `assets/css/`, vendored Preact/htm and ECharts, Lucide icon sprite. |
| CLI | `veloarch/cli.py` | `veloarch serve | analyze | handoff | version`; `app.py` at the root runs `serve --open`. |
| Exploration engine | `external/airchitec` | AIrchitec, a private git submodule; optional. |

## 3. Process model

- **One process, one uvicorn worker.** Jobs of both VeloArch and the exploration engine live in memory, so the
  server must run as a single process (`veloarch serve` always uses `workers=1`). Scale up, not out.
- **Requests** are handled by FastAPI. Quick work (the roofline, reading records) runs in the request. Long work is
  a **job**: `POST` returns `202` with a job, and the UI polls `GET /api/jobs/{id}` (VeloArch) or
  `GET /airchitec/api/jobs/{id}` (explorations).
- **VeloArch jobs** (analyse a model, attach a model to a use case, the 1.x hand-over) run in a thread pool. Each one
  that touches the model starts a **worker process** (`python -m veloarch.worker`): the task and the result are JSON
  files under `<data>/tmp/`. At most `VELOARCH_MAX_WORKERS` workers run at once; each has a time limit
  (`VELOARCH_ANALYSIS_TIMEOUT`) and runs in its own process group, which is killed on timeout or cancel. The worker
  does not receive the server's credentials (`VELOARCH_AUTH_*` are removed from its environment).
- **Exploration jobs** run in AIrchitec's own job runner (threads inside the server process). They are started
  through `POST /api/studies/{id}/explore`, which forwards to the engine in-process.
- **Restarts** lose the job list, never results: every result is written to the data folder by the job itself. An
  exploration that was running when the server stopped is reported as interrupted and can be run again.

## 4. Studies and the exploration engine

A **study** (`<data>/studies/<id>.json`) takes one model to a recommendation for one use case. It is backed one to
one by an AIrchitec **scenario** whose name is the study id (`st-<slug>-<4 hex>`), stored in
`<data>/airchitec/scenarios/<study id>/`. A scenario is AIrchitec's copy-on-write overlay over its base data:

- everything done for the study (the model as a workload, its assignment to the use case, edited use cases or IP
  cards, explorations and their results) lives in the study's scenario;
- AIrchitec's base data (`external/airchitec/data/`) is never written; studies never see each other's changes;
- deleting a study deletes its scenario and its package.

**Attaching** the model (`POST /api/studies/{id}/attach`, a job) goes through these stages:
`exporting` (worker: ONNX + `handoff.json` into a staging folder) → `validating` (AIrchitec's own reader checks the
package) → `importing` (the workload is written into the study scenario) → `assigning` (the workload is assigned to
the use case as primary, with the study's rate and deadline; in *replace* mode the use case's other AI workloads are
unassigned and remembered, so the previous state can be restored) → `done`. The package is kept in
`<data>/studies/<id>/package/`. Changing the model or the use case undoes the attachment first.

**Exploring** (`POST /api/studies/{id}/explore`) starts AIrchitec's explore job for the study's use case in the study
scenario. The study records the job id and refreshes its status from the engine on every read.

The **library** shows the same AIrchitec API with a scope: a study's scenario or the base data (read-only).

### 4.1 The mount and its guards

`airchitec_bridge.py` detects AIrchitec (`importlib.util.find_spec("airchitec")`), builds its app with
`create_app(scenarios_dir=<data>/airchitec/scenarios, runs_dir=<data>/airchitec/runs)`, removes AIrchitec's own
front-end routes (`/`, `/static`) and mounts the rest at `/airchitec`. Its API is then `/airchitec/api/...`, behind
VeloArch's middlewares. Three guards wrap it without changing it:

- `POST /airchitec/api/workloads/import` is answered by VeloArch's own route with the same contract: the upload is
  stored under a generated name with a whitelisted suffix, the scenario and workload id are checked first, base data
  is refused, and the work runs in a thread.
- `POST /airchitec/api/scenarios/{name}/revert` and `/restore` pass only when the body's `kind` is an AIrchitec
  document kind and its `id` a plain document id (no `/` or `..`).
- Failed AIrchitec jobs show the first line of the error and an error id; the traceback goes to the server log.

When AIrchitec is missing, `/airchitec/*` answers with a plain "not installed" message and the UI shows the
exploration steps as not installed, with the install commands. Everything else works.

## 5. The web UI

- A single page (`/`) with hash routing (`#/study/<id>/<step>`, `#/library/...`, `#/guide/...`, `#/settings`). The
  route table is in `assets/js/app.js`; each page is an ES module loaded on demand with `import()`. A page that fails
  to load shows an error panel with a retry, never a blank screen.
- No build step and no CDN: Preact + htm and ECharts are vendored under `assets/vendor/` (licences in `VENDOR.md`);
  icons are a Lucide subset sprite built by `scripts/build_icons.py`.
- The component library (`assets/js/lib/components.js`), charts (`lib/charts.js`, monochrome, every chart with a
  table twin), the API client (`lib/api.js`, adds `X-VeloArch: 1` to writes, turns errors into plain sentences), jobs
  (`lib/jobs.js`) and the study context (`lib/study.js`) are shared by every page. The gallery at `#/dev/ui` shows
  every component.
- The UI reads every exploration-engine text and number at runtime through its API; nothing of AIrchitec is copied
  into VeloArch's files.

## 6. Data folder

```
<data>/models/<model id>/model.json          model record with its layers (id m_<10 hex>)
<data>/models/<model id>/weights.pt|.pth     uploaded weights (samples point at test_models/)
<data>/models/<model id>/model_code.py       uploaded class file (optional)
<data>/studies/<study id>.json               a study
<data>/studies/<study id>/package/           the study model's package: model.onnx, handoff.json
<data>/handoffs/<workload id>/               packages made with the 1.x-style hand-over API
<data>/architectures.json                    custom hardware
<data>/settings.json                         {"dse_profile": "full" | "test"}
<data>/airchitec/scenarios/<study id>/       the study's exploration data (AIrchitec scenario) and its results
<data>/airchitec/runs/                       AIrchitec's other runs
<data>/tmp/                                  worker task/result files and staging (cleaned after use)
```

Every write is atomic (temporary file, then `os.replace`). Ids are checked against strict patterns before they
become paths. The whole folder is the backup unit (see DEPLOYMENT.md).

## 7. Security model

VeloArch is built for a trusted user on their own computer, and can be exposed to a small trusted team behind
authentication. It is **not** a multi-tenant service: anyone who can use it can make the server run code.

| Threat | Protection |
| --- | --- |
| Uploaded models run code (pickles execute on load; class files are Python) | Models are loaded only in worker processes with a time limit, a separate process group and no server credentials. `VELOARCH_ALLOW_CODE_UPLOAD=0` refuses class files. This limits accidents and hangs; it is **not** a sandbox: a malicious file can still act with the server's user rights. Run the server as an unprivileged user or in a container (the Docker image runs as a non-root user). |
| Other users on the network | Binds to `127.0.0.1` by default. When it listens beyond the computer it warns; set `VELOARCH_AUTH_USER`/`VELOARCH_AUTH_PASSWORD` (HTTP Basic, constant-time comparison, every route except `GET /api/health`) and put TLS in front. |
| DNS rebinding | The Host header must be one of `VELOARCH_ALLOWED_HOSTS` (default `localhost,127.0.0.1,::1`); otherwise 400. |
| Cross-site request forgery | Every `POST`/`PUT`/`PATCH`/`DELETE` needs the header `X-VeloArch: 1` (a cross-site page cannot send it without a CORS preflight, which is never granted), and an `Origin` header, when present, must match the server's own scheme, host and port. |
| Path traversal | Paths with `.` or `..` segments (also percent-encoded once or twice) or NUL bytes are refused; ids are validated before use; AIrchitec's upload and revert/restore routes are guarded (section 4.1). |
| Large requests | Bodies over `VELOARCH_MAX_UPLOAD_MB` are refused (413), also when streamed; input shapes are limited by `VELOARCH_MAX_INPUT_ELEMENTS`. |
| Information leaks | Unexpected errors answer `internal error (id XXXXXX); see the server log`; tracebacks go only to the log. |
| Content injection in the UI | Strict Content-Security-Policy (`script-src 'self'`, no inline scripts), `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin`. Server texts are rendered as text; AIrchitec's HTML reports pass an allow-list sanitiser; its SVG diagrams are shown as images, never injected. |
| Confidential exploration data | AIrchitec stays a private submodule; VeloArch's public repository contains none of its code or data. Protect a server that has it installed with authentication. |

## 8. Tests

`python -m pytest -q` runs the unit tests (roofline, analysis golden values, hand-over export), the API contract and
security tests (FastAPI TestClient), the worker tests (timeouts, crashes) and the bridge tests (mount, guards, a full
attach and exploration with the quick profile when AIrchitec is installed). `VELOARCH_E2E=1 python -m pytest
tests/test_e2e.py` starts a real server and drives the UI in Chromium (Playwright): every route without console
errors, and the full study from a sample model to the report.
