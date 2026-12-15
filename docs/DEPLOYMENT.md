# Deploying VeloArch

VeloArch is one Python process (FastAPI on uvicorn) that serves the web UI and the API and starts worker processes
to load models. By default every visitor works in a private, temporary workspace that is deleted when the visit
ends; with `VELOARCH_SESSIONS=0` there is one shared workspace, kept in the data folder. This page covers running it
for others: Docker, settings, workspaces and the lock, authentication, reverse proxies, backups, upgrades and Google
Cloud Run. For a single user on a laptop, `python app.py` is enough (see the README).

## 1. Before you start: the trust model

**Uploaded models execute code.** A `.pt`/`.pth` file is a Python pickle, which can run code while it is loaded,
and a class file (`.py`) is Python. VeloArch loads every model in a separate worker process with a time limit, its
own process group and without the server's credentials, so a broken or hanging model cannot take the server down.
This is not a sandbox: a malicious file runs with the rights of the user VeloArch runs as.

Therefore:

- give the lock password (`VELOARCH_LOCK_PASSWORD`) only to people you trust with code execution on the machine:
  uploads of own model files are locked until a workspace is unlocked with it (the sample models stay open);
- run VeloArch as an unprivileged user, ideally in a container (the image runs as user `veloarch`, uid 10001);
- use TLS whenever it is reachable by anyone else; turn on authentication too when only your team should see it;
- set `VELOARCH_ALLOW_CODE_UPLOAD=0` to refuse class files (whole-model and TorchScript files still load);
- a server with the exploration engine installed serves its data; that data is confidential. By default
  (`VELOARCH_PARTNER_IPS=0`) the engine serves a public copy of it, built at start, without the partner IPs and
  without any sentence that names them.

## 2. Requirements

- CPU only; no GPU is used. 2 cores and 4 GB of memory are enough for the samples; large models and the Full
  exploration profile want more (each worker holds one model in memory; explorations use one core each).
- Disk: about 2.5 GB for the image or environment (mostly PyTorch), plus the data folder.
- Python 3.10 or newer when not using Docker (3.11 is tested).

## 3. Docker

The image is built from the repository's `Dockerfile`: `python:3.11-slim`, PyTorch from its CPU-only wheel index,
the pinned `requirements.txt`, VeloArch installed with `pip install -e .`, AIrchitec with
`pip install -e external/airchitec` when the submodule is checked out, a non-root user, `VELOARCH_DATA_DIR=/data`
as a volume, port 5001 and a health check on `/api/health`.

```bash
git submodule update --init                       # optional: include the exploration engine (needs access)
docker build -t veloarch:2.1.0 --build-arg VELOARCH_COMMIT=$(git rev-parse --short HEAD) .
docker run -d --name veloarch \
  -p 127.0.0.1:5001:5001 \
  -v veloarch-data:/data \
  veloarch:2.1.0
```

Open <http://127.0.0.1:5001>. `docker logs -f veloarch` shows the log; `docker inspect --format
'{{.State.Health.Status}}' veloarch` the health.

With the default private workspaces the volume holds only the temporary workspaces, wiped at every start. To keep
the data, run with `-e VELOARCH_SESSIONS=0` (one shared workspace in `/data`).

To keep the data in a host folder instead of a named volume, make the folder writable by the container's user
first: `sudo chown 10001:10001 /srv/veloarch-data`, then `-v /srv/veloarch-data:/data`.

Build arguments: `VELOARCH_COMMIT` (shown in Settings › About; the image has no `.git`), `WITH_YOLO=1` (adds
Ultralytics, AGPL-3.0, for YOLO checkpoints).

An image built with the submodule contains AIrchitec's code and data: push it only to a private registry.

**Docker Compose.** `docker compose up -d --build` uses `docker-compose.yml`: the same image, the `veloarch-data`
volume, port 5001 on 127.0.0.1 only, and every setting read from the environment or a `.env` file next to it.

**The command.** The container runs `veloarch serve --host 0.0.0.0 --port 5001`. Inside a container the server
listens on all interfaces, so its Host check matters: keep `VELOARCH_ALLOWED_HOSTS` listing the names clients use
(the default accepts `localhost` and `127.0.0.1`, which is right for `-p 127.0.0.1:5001:5001`).

## 4. Without Docker (systemd)

```bash
sudo useradd --system --create-home --home-dir /opt/veloarch veloarch
sudo -u veloarch git clone --recurse-submodules <repository url> /opt/veloarch/app
cd /opt/veloarch/app
sudo -u veloarch python3 -m venv /opt/veloarch/venv
sudo -u veloarch /opt/veloarch/venv/bin/pip install -r requirements.txt -e .
sudo -u veloarch /opt/veloarch/venv/bin/pip install -e external/airchitec    # when the submodule is present
```

`/etc/systemd/system/veloarch.service`:

```ini
[Unit]
Description=VeloArch
After=network.target

[Service]
User=veloarch
WorkingDirectory=/opt/veloarch/app
EnvironmentFile=/etc/veloarch.env
ExecStart=/opt/veloarch/venv/bin/veloarch serve
Restart=on-failure
KillMode=control-group
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
```

`/etc/veloarch.env` (readable by root and `veloarch` only, it holds the passwords). This one is for a team that
keeps its work: one shared workspace behind a login. Leave out `VELOARCH_SESSIONS` and the two `AUTH` lines for a
public server with private, temporary workspaces.

```ini
VELOARCH_HOST=127.0.0.1
VELOARCH_PORT=5001
VELOARCH_DATA_DIR=/opt/veloarch/data
VELOARCH_ALLOWED_HOSTS=veloarch.example.org
VELOARCH_SESSIONS=0
VELOARCH_LOCK_PASSWORD=change-me-to-a-long-random-password
VELOARCH_AUTH_USER=team
VELOARCH_AUTH_PASSWORD=change-me-to-another-long-random-password
FORWARDED_ALLOW_IPS=127.0.0.1
```

## 5. Settings

Every setting is an environment variable; `veloarch serve --host/--port/--data-dir` override the first three.

| Variable | Default | Meaning |
| --- | --- | --- |
| `VELOARCH_HOST` | `127.0.0.1` | Address to listen on. Anything other than a loopback address prints a warning at start. |
| `VELOARCH_PORT` | `5001` | Port. |
| `VELOARCH_DATA_DIR` | `<repository>/var` (`/data` in the image) | The data folder: models, studies, exploration data, settings. Created at start. With workspaces it holds them under `workspaces/`. |
| `VELOARCH_SESSIONS` | `1` | `1`: every browser gets a private, temporary workspace under `<data>/workspaces/<id>`. `0`: one shared workspace, kept in the data folder. |
| `VELOARCH_SESSION_IDLE_MIN` | `30` | Minutes without a request before a workspace is deleted. |
| `VELOARCH_MAX_SESSIONS` | `12` | Workspaces at the same time. When full, the oldest one idle for over 5 minutes is deleted; otherwise new visitors get `503` (busy). |
| `VELOARCH_LOCK_PASSWORD` | unset | Unlocks the locked parts (uploads of own model files, server settings), once per workspace. Unset: a local server (allowed hosts all loopback) is fully open; a reachable one stays locked. |
| `VELOARCH_PARTNER_IPS` | `0` | `0`: the exploration engine runs on a public copy of its data, built at start in `<data>/shared/airchitec-data`, without the partner IPs. `1`: the full data, with the partner IP cards in explorations, results, reports and the card library. |
| `VELOARCH_AUTH_USER`, `VELOARCH_AUTH_PASSWORD` | unset | Both set: HTTP Basic authentication on every route except `GET /api/health`. Only one set: the server refuses to start. |
| `VELOARCH_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Accepted `Host` header names, comma-separated; `*.example.org` matches subdomains; `*` turns the check off. When it is not set and `VELOARCH_HOST` is a specific address, that address is accepted too. |
| `VELOARCH_MAX_UPLOAD_MB` | `1024` | Largest request body (uploads), in MiB. |
| `VELOARCH_ANALYSIS_TIMEOUT` | `300` | Seconds a worker task (load + analysis, or export) may take before it is stopped. |
| `VELOARCH_MAX_WORKERS` | `2` | Worker processes running at the same time. |
| `VELOARCH_MAX_INPUT_ELEMENTS` | `50000000` | Largest product of an input shape. |
| `VELOARCH_ALLOW_CODE_UPLOAD` | `1` | `0` refuses uploaded class files (`.py`) with a clear message. |
| `VELOARCH_API_DOCS` | `1` | `0` turns off the interactive API docs (`/api/docs`, `/airchitec/docs`). |
| `AIRCHITEC_DSE_PROFILE` | `full` | The exploration engine's design-space profile, `full` or `test` (shown as Full and Quick). A choice made in Settings (locked) applies to the whole server until it stops; with a shared workspace it is saved in the data folder and wins at the next start. |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Addresses whose `X-Forwarded-For`/`X-Forwarded-Proto` headers uvicorn trusts (your reverse proxy). `*` trusts every client: use it only when nothing but the proxy can reach the server. |
| `VELOARCH_COMMIT` | from git | The commit shown in Settings › About (set by the image build). |

Booleans accept `1/0`, `true/false`, `yes/no`, `on/off`. An invalid value stops the server at start with a message
that names the variable.

## 6. Workspaces, the lock, authentication and allowed hosts

- **Private workspaces** (`VELOARCH_SESSIONS=1`, the default). Every browser gets its own workspace, a complete
  VeloArch with its own data under `<data>/workspaces/<id>`. Nothing is shared between visitors and nothing is kept:
  a workspace is deleted after `VELOARCH_SESSION_IDLE_MIN` idle minutes, when its visitor chooses **Start over**,
  and when the server stops or starts (the workspaces folder is wiped at start). Every new visit starts with an
  empty workspace; a reload keeps it, and tabs open at the same time share it (the session cookie `veloarch_ws`,
  signed with a key kept in memory, so old cookies never work after a restart). The workspaces live in the server's memory: run **one** instance, and with a load
  balancer in front keep each visitor on it (session affinity). `VELOARCH_SESSIONS=0` gives one shared workspace
  kept in the data folder, for a private single-user or team install.
- **The lock** (`VELOARCH_LOCK_PASSWORD`). Uploads of own model files (loading a PyTorch file runs code on the
  server) and the server settings need the password once per workspace (**Unlock** in the UI). After 5 wrong tries
  a workspace can be unlocked only after Start over. Everything else is open to everyone: sample models, models
  given by their totals, hardware, studies, your own IP cards, explorations, results and reports. Without a password, a local
  server is fully open and a reachable one stays locked.
- **Basic authentication** (optional) protects the UI and both APIs. Browsers ask once and remember it for the session. Use a
  long random password and always TLS (Basic sends the password with every request). `GET /api/health` stays open
  for load balancers and the container health check.
- For single sign-on, put an authenticating proxy (oauth2-proxy, your identity provider's proxy, …) in front and keep
  VeloArch on `127.0.0.1`.
- **Allowed hosts** protect against DNS rebinding: a page on another site cannot reach your local VeloArch through a
  name that resolves to 127.0.0.1. List exactly the names clients type in the address bar. A wrong name answers
  `400 invalid Host header`.

## 7. Reverse proxy

Serve VeloArch at the root of a host name (for example `https://veloarch.example.org/`); serving it under a
sub-path is not supported, because the UI uses absolute paths (`/api`, `/assets`, `/airchitec`). The proxy must:

- pass the original `Host` header (VeloArch checks it and compares it with the browser's `Origin` on writes);
- send `X-Forwarded-Proto` and `X-Forwarded-For`, and VeloArch must trust them: set `FORWARDED_ALLOW_IPS` to the
  proxy's address. Otherwise VeloArch sees `http` while the browser says `https`, and every change is refused with
  `cross-site request refused` (and the session cookie is not marked `Secure`);
- allow uploads as large as `VELOARCH_MAX_UPLOAD_MB` and stream them;
- allow long requests: some exploration-engine requests compute for several minutes the first time (for example the
  fit of every use case with the Full profile), so use read timeouts of 10 minutes;
- not buffer server-sent events: the exploration engine streams job progress from `/airchitec/api/jobs/<id>/events`
  (the VeloArch UI polls instead, but scripts may use the stream).

nginx:

```nginx
server {
    listen 443 ssl http2;
    server_name veloarch.example.org;
    # ssl_certificate ... ; ssl_certificate_key ... ;

    client_max_body_size 1024m;
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:5001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }

    location ~ ^/airchitec/api/jobs/[^/]+/events$ {
        proxy_pass http://127.0.0.1:5001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

Caddy (TLS certificates are automatic):

```
veloarch.example.org {
    request_body {
        max_size 1GB
    }
    reverse_proxy 127.0.0.1:5001 {
        flush_interval -1
        transport http {
            read_timeout 10m
        }
    }
}
```

With either proxy on the same machine, VeloArch's defaults (`FORWARDED_ALLOW_IPS=127.0.0.1`) already trust it; set
`VELOARCH_ALLOWED_HOSTS=veloarch.example.org`. With the proxy in another container, set `FORWARDED_ALLOW_IPS` to
its address on the container network.

## 8. Backups

Private workspaces are never backed up: they are temporary by design. With a shared workspace
(`VELOARCH_SESSIONS=0`), everything VeloArch creates is in the data folder (`/data` in the image, `var/` by default);
the code, the samples and the exploration engine's base data come from the repository and its submodule.

Every file is written atomically, so a copy taken while VeloArch runs has no torn files, but a study and its
exploration data may be caught between two steps. For a consistent backup, stop the server for the copy:

```bash
docker stop veloarch
docker run --rm -v veloarch-data:/data -v "$PWD":/backup python:3.11-slim \
  tar czf /backup/veloarch-data-$(date +%F).tgz -C /data .
docker start veloarch
```

Without Docker: stop the service and archive `VELOARCH_DATA_DIR`. To restore, stop the server, replace the folder's
contents with the archive's, and start it. `tmp/` inside the data folder never needs a backup.

## 9. Upgrades

**VeloArch.** Pull the new version, reinstall, restart:

```bash
git pull --recurse-submodules
pip install -r requirements.txt -e .
# Docker: docker build ... && docker stop veloarch && docker rm veloarch && docker run ... (same volume)
```

A shared workspace's data folder is kept across versions; private workspaces end with the restart. Read `CHANGELOG.md` first: version 2.0 changes several results (see
[MODEL.md](MODEL.md), section 7).

**The exploration engine (submodule).** The repository pins one AIrchitec commit. To move to a newer one:

```bash
git submodule update --remote external/airchitec      # or: cd external/airchitec && git pull
pip install -e external/airchitec                     # its dependencies may have changed
python -m pytest -q tests/test_bridge.py              # VeloArch's integration tests
git add external/airchitec && git commit -m "Update AIrchitec"
```

Then restart VeloArch: the engine reads its base data once per process. Studies keep their own changes on top of
the new base data; run their explorations again to get results from the new version. For Docker, rebuild the image.

## 10. Operations

- **Logs** go to standard output (`docker logs`, `journalctl -u veloarch`). An error a user sees as
  `internal error (id 3FA2C1)` is logged with its traceback under that id.
- **Health:** `GET /api/health` → `{"status": "ok", "version": "2.1.0", "airchitec": {"available": true}}`, without
  authentication and without a workspace.
- **Versions and limits:** Settings › About in the UI, or `GET /api/info`.
- **One process only.** Do not run several uvicorn workers or several containers on one data folder: workspaces and
  jobs live in memory, and two processes would not see each other's.
- **Disk use** grows with uploaded models and exploration results. Workspaces delete theirs when they end; with a
  shared workspace, delete studies and models you no longer need in the UI. The data folder's `tmp/` is cleaned
  automatically.

## 11. Google Cloud Run

`deploy/gcp-deploy.sh` builds the image on Cloud Build (`deploy/cloudbuild.yaml`), keeps it in a private Artifact
Registry repository (the image contains the exploration engine) and deploys one Cloud Run service: a public link,
open to everyone, that stores nothing.

```bash
./deploy/gcp-deploy.sh               # build the image and deploy it
./deploy/gcp-deploy.sh --no-build    # redeploy the last image (e.g. after changing settings)
```

What the script sets:

- **One instance at most** (`--max-instances 1`) with `--session-affinity`: the workspaces live in its memory. It
  scales to zero when nobody uses it, which also deletes every workspace.
- **No storage.** No Cloud Storage bucket is mounted any more (version 2.0.0 kept its shared data in one). The
  workspace files live in the container's in-memory file system, so the 8 GiB of memory are shared by all
  workspaces, their worker processes and the server.
- 2 CPUs, CPU always allocated, a request timeout of one hour.
- Environment: `VELOARCH_SESSIONS=1`, `VELOARCH_ALLOWED_HOSTS=*.run.app`, `FORWARDED_ALLOW_IPS=*` (only Cloud Run's
  front end reaches the container), `AIRCHITEC_DSE_PROFILE=test` (the Quick profile). It removes
  `VELOARCH_AUTH_USER` and `VELOARCH_AUTH_PASSWORD`: the public link needs no login.
- No password: `VELOARCH_LOCK_PASSWORD` is removed, so the link needs no login and offers no uploads of own model
  files and no change of server settings (sample models only). Setting it (setup step 6) would add **Unlock**.

The one-time setup is at the bottom of the script. Public access needs an admin step (roles/run.admin or Owner),
already done: `gcloud run services update veloarch --region=europe-west1 --no-invoker-iam-check`.
