# VeloArch 2 container image: the web app in one process, PyTorch (CPU build), data in the /data volume.
#
#   docker build -t veloarch:2.0.0 --build-arg VELOARCH_COMMIT=$(git rev-parse --short HEAD) .
#   docker run -d --name veloarch -p 127.0.0.1:5001:5001 -v veloarch-data:/data veloarch:2.0.0
#
# The exploration engine (AIrchitec, a private git submodule) is included when external/airchitec is checked out
# (git submodule update --init) before the build. An image that contains it holds confidential data: keep it in a
# private registry. Without it, the image works fully except the exploration steps.
#
# When the server is reached under a name other than localhost or 127.0.0.1, set VELOARCH_ALLOWED_HOSTS to that
# name (docker run -e VELOARCH_ALLOWED_HOSTS=veloarch.example.org ...). When it is reachable by others, also set
# VELOARCH_AUTH_USER and VELOARCH_AUTH_PASSWORD, and put TLS in front (see docs/DEPLOYMENT.md).
FROM python:3.11-slim

ARG VELOARCH_COMMIT=unknown
# 1 adds Ultralytics (AGPL-3.0) for YOLO checkpoints
ARG WITH_YOLO=0

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    VELOARCH_DATA_DIR=/data \
    VELOARCH_COMMIT=${VELOARCH_COMMIT}

WORKDIR /app

# 1. Dependencies, pinned in requirements.txt. PyTorch comes from its CPU-only index first (no CUDA libraries, about
#    1.5 GB smaller); the pins in requirements.txt then find it installed.
COPY requirements.txt ./
RUN set -eux; \
    torch_pin="$(grep -E '^torch==' requirements.txt)"; \
    vision_pin="$(grep -E '^torchvision==' requirements.txt)"; \
    pip install --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple \
        "$torch_pin" "$vision_pin"; \
    pip install -r requirements.txt; \
    if [ "$WITH_YOLO" = "1" ]; then pip install ultralytics; fi

# 2. VeloArch itself (editable, so that the bundled sample models in test_models/ are found next to the package).
COPY pyproject.toml README.md LICENSE app.py ./
COPY veloarch ./veloarch
COPY test_models ./test_models
RUN pip install --no-deps -e .

# 3. The exploration engine, when the submodule is checked out (an empty folder otherwise).
COPY external ./external
RUN set -eux; \
    if [ -f external/airchitec/pyproject.toml ]; then \
        pip install -e external/airchitec; \
    else \
        echo "AIrchitec is not included: the exploration steps will show how to install it."; \
    fi

# 4. Run as an unprivileged user; everything VeloArch writes goes to /data.
RUN set -eux; \
    useradd --create-home --uid 10001 --user-group --shell /usr/sbin/nologin veloarch; \
    mkdir -p /data; \
    chown veloarch:veloarch /data
USER veloarch
VOLUME /data
EXPOSE 5001

# The health check sends a Host header the server accepts: the first plain name in VELOARCH_ALLOWED_HOSTS, or
# 127.0.0.1 (the default list accepts it).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["python", "-c", "import os, urllib.request as u; hs = [h.strip() for h in os.environ.get('VELOARCH_ALLOWED_HOSTS', '').split(',') if h.strip() and not h.strip().startswith('*')]; u.urlopen(u.Request('http://127.0.0.1:5001/api/health', headers={'Host': hs[0] if hs else '127.0.0.1'}), timeout=4)"]

# One process, one worker (jobs live in memory). FORWARDED_ALLOW_IPS (the reverse proxy's address) is read from
# the environment.
CMD ["veloarch", "serve", "--host", "0.0.0.0", "--port", "5001"]
