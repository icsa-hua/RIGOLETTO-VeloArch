# VeloArch HTTP API

The web UI uses the same API that scripts can use. Everything is JSON over HTTP, under `/api` for VeloArch and under
`/airchitec/api` for the exploration engine (AIrchitec), when it is installed.

Interactive documentation with every field: **`/api/docs`** (VeloArch) and **`/airchitec/docs`** (the exploration
engine), unless the server runs with `VELOARCH_API_DOCS=0`. The OpenAPI document is at `/api/openapi.json`.

## 1. Rules for every request

**Base URL.** `http://127.0.0.1:5001` by default.

**Keep the cookie.** By default (`VELOARCH_SESSIONS=1`) every client works in a private, temporary workspace. The
first API request creates one and sets the session cookie `veloarch_ws`; send it back with every request
(`curl -b jar -c jar`, a cookie jar in Python), or each request starts a new, empty workspace. A workspace is deleted
after `VELOARCH_SESSION_IDLE_MIN` minutes (default 30) without a request, by `POST /api/session/reset`, and when the
server stops or starts. Every answer from a workspace carries the header `X-VeloArch-Workspace`: a token that
changes when the workspace was replaced. With `VELOARCH_SESSIONS=0` there is one shared workspace and no cookie is
needed. See section 3.

**Writes need the header `X-VeloArch: 1`.** Every `POST`, `PUT`, `PATCH` and `DELETE`, on both APIs, must carry it;
without it the server answers `403 cross-site request refused`. When the request has an `Origin` header, it must be
the server's own scheme, host and port. (This protects against cross-site request forgery: a web page on another
site cannot add a custom header without the server's permission, which VeloArch never gives.) `GET` needs nothing.

**Host header.** It must be one of `VELOARCH_ALLOWED_HOSTS` (default `localhost`, `127.0.0.1`, `::1`); otherwise
`400 invalid Host header`.

**Authentication.** When the server has `VELOARCH_AUTH_USER` and `VELOARCH_AUTH_PASSWORD`, every request except
`GET /api/health` needs HTTP Basic authentication (`curl -u user:password`); otherwise `401`.

**Errors** are JSON with one plain sentence:

```json
{"detail": "the input shape needs 2 to 5 dimensions, the batch first (got 1)"}
```

| Status | When |
| --- | --- |
| 400 | invalid Host header, a path with `.` or `..`, a malformed request |
| 401 | authentication required |
| 403 | missing `X-VeloArch: 1` or a foreign `Origin`; a locked part (unlock first, section 3); a wrong unlock password; presets are read-only; class files refused (`VELOARCH_ALLOW_CODE_UPLOAD=0`) |
| 404 | the id does not exist |
| 409 | a conflict: a name in use, a running job, a workload id in the base data; `POST /api/session/reset` on a shared workspace |
| 413 | the request is larger than `VELOARCH_MAX_UPLOAD_MB` |
| 415 | `POST /api/evaluate` with neither JSON nor the 1.x form |
| 422 | the request is understood but not valid; validation errors read `field: message; other.field: message` |
| 429 | 5 wrong unlock passwords in this workspace: start over to try again |
| 500 | `internal error (id 3FA2C1); see the server log` — the traceback is in the server log under that id |
| 503 | the server has `VELOARCH_MAX_SESSIONS` workspaces in use: try again in a few minutes (`Retry-After`) |

The 1.x multipart form of `POST /api/evaluate` keeps its historical error shape `{"error": "..."}`.

**Jobs.** Long operations answer `202 Accepted` with a job. Poll it until `status` is `done`, `failed` or
`cancelled`:

```json
{"id": "017bc5e6cf42", "kind": "analyze", "title": "Analyse ResNet-18", "status": "running",
 "progress": {"stage": "analysing", "message": "Loading the model and running one forward pass in a separate process"},
 "result": null, "error": null, "params": null, "created_at": "2026-12-10T13:13:07Z",
 "started_at": "2026-12-10T13:13:07Z", "finished_at": null, "elapsed_s": 0.0}
```

`params` says what a job works on when that is not in its title: an `attach` job has
`{"study_id": "st-…", "use_case": "…"}`, other jobs `null`.

VeloArch jobs (`kind` `analyze`, `attach`, `handoff`) are at `/api/jobs/{id}`; explorations are exploration-engine
jobs at `/airchitec/api/jobs/{id}`. Jobs live in memory: a restart forgets them (with a shared workspace, their
results are kept).

**Numbers** are SI: FLOPs, bytes, seconds, hertz, joules, watts. One MAC is 2 FLOPs, `parallel_units` counts MAC
units. Values that cannot be computed are `null`.

## 2. Status and settings

| Method and path | Answer |
| --- | --- |
| `GET /api/health` | `{"status": "ok", "version", "airchitec": {"available"}}` — no authentication, no workspace |
| `GET /api/info` | `version`, `commit`, `python`, `torch`; `airchitec` {`available`, `version`, `schema_version`, `mount`, `profile`, `reason`}; `limits` {`max_upload_mb`, `analysis_timeout_s`, `max_input_elements`, `max_workers`}; `features` {`code_upload`, `auth`, `api_docs`}; `data_dir` (this workspace's folder) |
| `GET /api/settings` | `{"dse_profile": "full" \| "test"}` |
| `PUT /api/settings` | body `{"dse_profile": "full" \| "test"}`: the exploration profile (Full or Quick) for the whole server, saved in the data folder; locked |

## 3. Session and lock

| Method and path | Answer |
| --- | --- |
| `GET /api/session` | `{"workspace": "private" \| "shared", "idle_minutes", "lock", "unlocked", "can_unlock", "partner_ips_in_explorations"}` |
| `POST /api/session/unlock` | body `{"password"}` → `{"unlocked": true}`; `403` for a wrong password (after a 1 s delay) or a server without one; `429` after 5 wrong tries |
| `POST /api/session/reset` | Start over: deletes this workspace and everything in it, sets a new cookie → `{"reset": true}`; `409` with a shared workspace |

**The lock.** With `VELOARCH_LOCK_PASSWORD` set, two things are locked until the workspace is unlocked with
`POST /api/session/unlock` (once per workspace): your own model files (`POST /api/uploads`, `PUT /api/uploads/{id}`,
`POST /api/models` and the 1.x form of `POST /api/evaluate`, because loading a PyTorch file runs code on the server)
and the server settings (`PUT /api/settings`). Everything else is open: sample models, models given by their
totals, hardware, the roofline, studies, use cases, your own IP cards, explorations, results and reports. A locked part answers `403` with a sentence that says so. Without a password, a server whose allowed hosts
are all loopback names is fully open; any other server stays locked and cannot be unlocked.

## 4. Hardware

An architecture: `{id, name, kind ("preset" | "custom"), parallel_units, frequency, memory_bandwidth, energy_per_op,
energy_per_byte, peak_compute, ridge_point, description, notes, source}`.

| Method and path | Answer |
| --- | --- |
| `GET /api/architectures` | `{"presets": [architecture], "custom": [architecture]}` |
| `POST /api/architectures` | body `{name, parallel_units, frequency, memory_bandwidth, energy_per_op, energy_per_byte, description?}` → `201` architecture (id `custom-<slug>-<4 hex>`); `409` when the name is taken |
| `PUT /api/architectures/{id}` | same body → architecture; `403` for presets |
| `DELETE /api/architectures/{id}` | `{"deleted": id}`; `403` for presets |
| `GET /api/presets` | the presets keyed by id (the 1.x shape) |

## 5. Models

| Method and path | Answer |
| --- | --- |
| `GET /api/samples` | `[{id, name, task_type, input_shape, description, available, reason}]` |
| `POST /api/models` | locked (section 3); multipart: `weights` (`.pt`/`.pth`, required), `code` (`.py`, optional), `name`, `task_type` (`classification` \| `segmentation` \| `object_detection` \| `other`), `input_shape` (`"1,3,224,224"` or a JSON list) → `202` job `analyze`; its `result` is `{"model": summary}`. Invalid fields answer `422` at once. |
| `POST /api/models/from-sample` | `{"sample_id", "name"?, "input_shape"?}` → `202` job `analyze` |
| `POST /api/models/manual` | `{"name", "task_type", "operations", "memory_bytes"}` → `201` model (no layers; cannot be attached to a use case) |
| `GET /api/models` | `[summary]`, newest first |
| `GET /api/models/{id}` | the model with `layers` |
| `PATCH /api/models/{id}` | `{"name"?, "task_type"?}` → model |
| `DELETE /api/models/{id}` | `{"deleted": id}` |

A model: `{id ("m_" + 10 hex), name, task_type, kind ("file" | "sample" | "manual"), input_shape, created_at,
source {weights, code, sample_id, load_method, load_notes}, precision {value, basis}, params, operations,
operations_hooks, counted {ops, layer_types}, memory_bytes, input_bytes, arithmetic_intensity, coverage, forward_ok,
forward_error, partial_analysis, warnings, uncounted_layer_types, has_conv3d, layer_count, type_breakdown,
handoff {ready, blockers, default_workload_id}, handoffs, layers (detail only)}`. A layer:
`{index, name, type, input_shape, output_shape, ops, weight_bytes, input_bytes, output_bytes, memory_bytes,
arithmetic_intensity}`. See [MODEL.md](MODEL.md) for what each number means.

## 6. Jobs

| Method and path | Answer |
| --- | --- |
| `GET /api/jobs` | the last 200 VeloArch jobs, newest first |
| `GET /api/jobs/{id}` | one job |
| `POST /api/jobs/{id}/cancel` | stops the job and its worker process → the job |

## 7. Roofline evaluation

`POST /api/evaluate` with JSON `{"model_ids": [...], "architecture_ids": [...]}` (1 to 50 each) answers at once:

```json
{"results": [row, ...], "models": [summary, ...], "architectures": [architecture, ...]}
```

One row per model and architecture: `model_id, workload, task_type, architecture_id, architecture, latency_s,
latency_ms, compute_time_ms, memory_time_ms, latency_layerwise_ms, throughput_ops, peak_compute, attainable_ops,
hw_utilization, bound_ratio, bottleneck ("compute" | "memory" | "unknown"), arithmetic_intensity, ridge_point,
energy_j, energy_mj, avg_power_w, ops, memory_bytes, memory_mb, partial_analysis`.

**The VeloArch 1.x form** is still accepted: `multipart/form-data` with a `config` field (JSON
`{"workloads": [...], "architectures": [...]}`) and `model_file_<i>` / `code_file_<i>` for each file workload. A
workload is `{"name", "task_type", "input_shape"}` (a file) or `{"manual": true, "name", "operations",
"memory_bytes"}`; an architecture is `{"preset": "VPU"}` or a custom one in SI units. It answers synchronously with
`{"results", "workloads", "architectures"}` and errors as `{"error": "..."}` (400, 403, 413, 500). It uploads model
files, so it is locked (section 3). Note that in 2.0
`parallel_units` of a custom architecture are MAC units: enter a GPU's core count, not twice it.

## 8. Studies

A study takes one model to an architecture recommendation for one use case. Its exploration data is a scenario of
the exploration engine whose name is the study id.

| Method and path | Answer |
| --- | --- |
| `GET /api/studies` | `[summary]`, most recently updated first |
| `POST /api/studies` | `{"name", "model_id"?}` → `201` study (id `st-<slug>-<4 hex>`) |
| `GET /api/studies/{id}` | the study |
| `PATCH /api/studies/{id}` | any of `{name, model_id, architecture_ids, use_case, mode ("replace" \| "add"), rate, rate_basis, deadline_ms, deadline_basis, precision {value, basis}}` → study. A new `model_id` or `use_case` undoes the attachment and resets the exploration. |
| `DELETE /api/studies/{id}?confirm=true` | `{"deleted": id}`; also deletes the study's exploration data and package |
| `GET /api/studies/{id}/usecase-preview?uc=<use case id>` | what the use case assumes now (`assumed_workloads`, `would_replace`) and the `suggested` rate and deadline for the model, with their basis |
| `POST /api/studies/{id}/attach` | `202` job `attach`: stages `exporting` → `validating` → `importing` → `assigning` → `done`. Needs a model with a file, a use case and a rate (`422` otherwise). |
| `POST /api/studies/{id}/explore` | `{"samples"?: int (0 = no sensitivity analysis), "seed"?: int}` → `202` `{"job_id"}`: an exploration-engine job (poll `/airchitec/api/jobs/{job_id}`). Needs a finished attachment. |
| `GET /api/studies/{id}/package` | the model package as a zip: `<workload id>/model.onnx` and `handoff.json` |

A study summary: `{id, name, created_at, updated_at, model_id, model_name, use_case, use_case_name, scenario,
steps, blocked_reason, exploration {status}, recommended}`, where `steps` maps `model`, `hardware`, `usecase`,
`explore`, `results`, `report` to `"done"`, `"ready"` or `"blocked"`, and `blocked_reason` says why in a sentence.
The full study adds `architecture_ids`, `mode`, `rate`, `deadline_ms` (with their bases), `precision`,
`workload_id`, `attach {status, job_id, error, crosscheck {veloarch_ops, airchitec_ops, ratio, text}, layers,
skipped, unsupported, warnings, replaced, outdated, at}`, `exploration {job_id, status, started_at, finished_at,
error, progress}`, `exploration_history`, `recommended_point`, `package {available}`, `model_partial`.

## 9. Model packages without a study

`POST /api/handoffs` exports a model package and imports it into a named scenario of the exploration engine, as
VeloArch 2.0's first API did; studies do the same and more. Body: `{"model_id", "workload_id"?, "precision"?
{value, basis}, "rate_per_s"? {value, basis}, "deadline_ms"? {value, basis}, "use_case"?, "scenario"? (default
"veloarch"; never "base"), "assign"? {"uc", "role", "rate"?, "deadline_ms"?}, "replace"? (default true)}` → `202`
job `handoff`. `GET /api/handoffs`, `GET /api/handoffs/{id}`, `GET /api/handoffs/{id}/download` (zip) and
`DELETE /api/handoffs/{id}` manage the packages. Without the exploration engine the package is still exported and
checked by VeloArch's own rules.

The package (`model.onnx` + `handoff.json`, format `airchitec.veloarch_handoff` 1.0) can also be written from the
command line: `veloarch handoff MODEL --shape 1,3,224,224 --out DIR`.

## 10. The exploration engine's API

When AIrchitec is installed its API is mounted at `/airchitec/api/...` with its own documentation at
`/airchitec/docs`. Reads take `?scenario=<name>` (a study id for a study's data, `base` for the base data); writes go
to `/airchitec/api/scenarios/<name>/...` and are refused for `base`. VeloArch's rules (section 1) apply to it too.
When AIrchitec is missing, every `/airchitec/...` request answers `503` with the reason.

Unless the server runs with `VELOARCH_PARTNER_IPS=1`, the engine runs on a public copy of its data, built at start:
without the partner IP cards, the project IP inventory and its source extracts, the NPU templates built on partner
IPs and the IP-level requirements, and without any sentence of the other cards, platforms and templates that names
a project IP or its partner. Use cases are unchanged. Explorations, results, reports and the card library use the
generic cards and the cards added in a study's data. `GET /airchitec/api/assumptions` keeps only the entries that
name no partner IP.

## 11. Examples

```bash
B=http://127.0.0.1:5001
H='X-VeloArch: 1'
J=veloarch-cookies.txt                  # keeps the workspace between requests

# analyse a bundled sample and wait for the job
JOB=$(curl -s -b $J -c $J -X POST -H "$H" -H 'Content-Type: application/json' \
      -d '{"sample_id": "resnet18"}' $B/api/models/from-sample | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
curl -s -b $J -c $J $B/api/jobs/$JOB

# unlock (when the server has a lock password), then upload your own model (weights + class file)
curl -s -b $J -c $J -X POST -H "$H" -H 'Content-Type: application/json' \
     -d '{"password": "..."}' $B/api/session/unlock
curl -s -b $J -c $J -X POST -H "$H" -F weights=@model.pth -F code=@model.py -F name=MyNet \
     -F task_type=classification -F input_shape=1,3,224,224 $B/api/models

# roofline of a model on two presets
curl -s -b $J -c $J -X POST -H "$H" -H 'Content-Type: application/json' \
     -d '{"model_ids": ["m_0123456789"], "architecture_ids": ["VPU", "GTX1060"]}' $B/api/evaluate
```

A whole study in Python (standard library only):

```python
import http.cookiejar, json, time, urllib.request

BASE = "http://127.0.0.1:5001"
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))  # the workspace

def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"X-VeloArch": "1", "Content-Type": "application/json"})
    with opener.open(req) as r:
        return json.load(r)

def wait(path):
    while True:
        job = call("GET", path)
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(1)

model = wait("/api/jobs/" + call("POST", "/api/models/from-sample", {"sample_id": "resnet18"})["id"])["result"]["model"]
study = call("POST", "/api/studies", {"name": "ResNet-18 study", "model_id": model["id"]})
uc = call("GET", f"/airchitec/api/ucs?scenario={study['id']}")[0]["id"]          # pick a use case
preview = call("GET", f"/api/studies/{study['id']}/usecase-preview?uc={uc}")
rate = preview["suggested"]["rate"] or 10.0
call("PATCH", f"/api/studies/{study['id']}", {"use_case": uc, "rate": rate})
wait("/api/jobs/" + call("POST", f"/api/studies/{study['id']}/attach")["id"])
job_id = call("POST", f"/api/studies/{study['id']}/explore", {"samples": 0})["job_id"]
wait(f"/airchitec/api/jobs/{job_id}")
print(call("GET", f"/api/studies/{study['id']}")["recommended"])
```
