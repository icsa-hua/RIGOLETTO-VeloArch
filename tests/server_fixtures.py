"""Shared helpers and fixtures of the server tests (test_api.py, test_security.py, test_bridge.py).

The server is built with ``create_app`` on a temporary data folder. Most tests replace the worker
processes with :class:`FakeRunner`, which answers analyses with a canned result and writes a tiny but
real hand-over package (an ONNX graph with one 3x3 convolution), so that AIrchitec's own reader and
importer run on it. The full flow with the real worker is in test_bridge.py.
"""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import threading
import time
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

import pytest
from fastapi.testclient import TestClient

from veloarch.config import Settings
from veloarch.server import create_app
from veloarch.server.airchitec_bridge import AirchitecBridge

HEADERS = {"X-VeloArch": "1"}
BASE_URL = "http://127.0.0.1:5101"
TINY_SHAPE = [1, 3, 8, 8]
TINY_OPS = 2.0 * 8 * 8 * 3 * 4 * 3 * 3          # 2 FLOPs per MAC: B x Ho x Wo x Cin x Cout x R x S
AIRCHITEC_INSTALLED = importlib.util.find_spec("airchitec") is not None
needs_airchitec = pytest.mark.skipif(not AIRCHITEC_INSTALLED, reason="AIrchitec (external/airchitec) is not installed")


def fake_analysis(**changes: Any) -> dict:
    """An analysis result shaped like veloarch.analysis.analyze_file's, for the tiny convolution."""
    result = {
        "operations": TINY_OPS, "operations_hooks": TINY_OPS, "counted": {"ops": TINY_OPS, "layer_types": ["Conv2d"]},
        "memory_bytes": 2224.0, "input_bytes": 768.0, "params": 108,
        "precision": {"value": "fp32", "basis": "dtype of the model parameters"},
        "forward_ok": True, "forward_error": None, "partial_analysis": False, "coverage": 1.0,
        "layers": [{"index": 0, "name": "conv", "type": "Conv2d", "input_shape": TINY_SHAPE,
                    "output_shape": [1, 4, 8, 8], "ops": TINY_OPS, "weight_bytes": 432.0, "input_bytes": 768.0,
                    "output_bytes": 1024.0, "memory_bytes": 1456.0, "arithmetic_intensity": TINY_OPS / 1456.0}],
        "type_breakdown": [{"type": "Conv2d", "count": 1, "ops": TINY_OPS, "memory_bytes": 1456.0}],
        "uncounted_layer_types": {}, "has_conv3d": False, "warnings": [], "load_method": "fake loader",
        "load_notes": [],
    }
    result.update(changes)
    return result


def write_tiny_onnx(path: Path, shape: list[int] = TINY_SHAPE) -> None:
    """A one-node ONNX model: a 3x3 convolution, 3 -> 4 channels, 'same' padding."""
    import numpy as np
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    batch, channels, height, width = shape
    graph = helper.make_graph(
        [helper.make_node("Conv", ["input", "weight"], ["output"], kernel_shape=[3, 3], pads=[1, 1, 1, 1])],
        "tiny", [helper.make_tensor_value_info("input", TensorProto.FLOAT, shape)],
        [helper.make_tensor_value_info("output", TensorProto.FLOAT, [batch, 4, height, width])],
        initializer=[numpy_helper.from_array(np.zeros((4, channels, 3, 3), dtype=np.float32), name="weight")])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.save(model, str(path))


def write_fake_package(task: dict) -> dict:
    """What veloarch.handoff.export_handoff writes and returns, for the tiny convolution."""
    folder = Path(task["out_dir"])
    folder.mkdir(parents=True, exist_ok=True)
    onnx_path = folder / "model.onnx"
    write_tiny_onnx(onnx_path, list(task["input_shape"]))
    onnx_sha = hashlib.sha256(onnx_path.read_bytes()).hexdigest()
    document = {
        "format": "airchitec.veloarch_handoff", "format_version": "1.0", "model_id": task["workload_id"],
        "model_name": task["model_name"], "task_type": "classification",
        "source_file": {"name": task["source_file"]["name"], "sha256": task["source_file"]["sha256"]},
        "onnx_file": {"name": "model.onnx", "sha256": onnx_sha}, "input_shape": list(task["input_shape"]),
        "precision": task["precision"],
        **{k: task[k] for k in ("rate_per_s", "deadline_ms", "use_case") if task.get(k) is not None},
        "veloarch": {"version": "2.0.0", "commit": "test", "run_at": "2026-12-10T10:00"},
        "totals": {"ops": TINY_OPS, "memory_bytes": 2224.0, "ops_per_mac": 2, "counted_layers": ["Conv2d"]},
        "partial_analysis": False,
    }
    (folder / "handoff.json").write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    return {"folder": str(folder),
            "files": {"onnx": {"name": "model.onnx", "sha256": onnx_sha, "size": onnx_path.stat().st_size},
                      "handoff": {"name": "handoff.json"}},
            "handoff": document, "export": {"exporter": "torchscript", "opset": 17, "nodes": 1}, "notes": []}


class FakeRunner:
    """Stands in for veloarch.worker: records each task and answers it.

    ``outcome`` (a worker result dict) replaces the answer when set; with ``block`` set, a task waits until
    the job is cancelled (or ``release`` is set), as a long analysis would.
    """

    def __init__(self) -> None:
        self.tasks: list[dict] = []
        self.outcome: Optional[dict] = None
        self.analysis: dict = fake_analysis()
        self.block = False
        self.started = threading.Event()
        self.release = threading.Event()

    def __call__(self, task: dict, timeout: float, cancel: threading.Event) -> dict:
        self.tasks.append(task)
        self.started.set()
        if self.block:
            while not (cancel.is_set() or self.release.is_set()):
                time.sleep(0.01)
            if cancel.is_set():
                return {"ok": False, "error": "the task was cancelled", "kind": "cancelled"}
        if self.outcome is not None:
            return self.outcome
        if task["task"] == "analyze":
            return {"ok": True, "result": self.analysis}
        return {"ok": True, "result": write_fake_package(task)}


def wait_job(client: TestClient, job_id: str, prefix: str = "/api", timeout: float = 120.0) -> dict:
    """Poll a job until it is final; returns it."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get(f"{prefix}/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish in {timeout} s")


def upload_tiny_model(client: TestClient, **fields: str) -> dict:
    """POST /api/models with a placeholder weights file (the fake runner never reads it); returns the job."""
    data = {"input_shape": "1,3,8,8", "task_type": "classification", **fields}
    response = client.post("/api/models", headers=HEADERS, data=data,
                           files={"weights": ("tiny.pt", b"placeholder weights", "application/octet-stream")})
    assert response.status_code == 202, response.text
    return response.json()


def add_tiny_model(client: TestClient, **fields: str) -> dict:
    """Upload and analyse the tiny model; returns the model summary."""
    job = wait_job(client, upload_tiny_model(client, **fields)["id"])
    assert job["status"] == "done", job
    return job["result"]["model"]


def asgi_call(app: Any, path: str, *, raw_path: Optional[bytes] = None, method: str = "GET",
              headers: Optional[dict[str, str]] = None, body: bytes = b"") -> tuple[int, dict[str, str], bytes]:
    """Call the ASGI app directly with an exact path and raw_path (HTTP clients normalise '..')."""
    sent: list[dict] = []
    request_headers = {"host": "127.0.0.1:5101", **(headers or {})}
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
             "scheme": "http", "path": path, "raw_path": raw_path if raw_path is not None else path.encode(),
             "root_path": "", "query_string": b"", "client": ("127.0.0.1", 50000), "server": ("127.0.0.1", 5101),
             "headers": [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in request_headers.items()]}
    messages = [{"type": "http.request", "body": body, "more_body": False}]

    async def receive() -> dict:
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message: dict) -> None:
        sent.append(message)

    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    content = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], {k.decode(): v.decode() for k, v in start["headers"]}, content


@pytest.fixture
def make_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[..., TestClient]]:
    """A factory of test clients: ``make_client(airchitec=False, runner=None, real_worker=False, base_url=...,
    **settings)``.

    ``airchitec=False`` gives a server without AIrchitec (as for public users); True uses the installed
    submodule. The worker is a FakeRunner unless ``runner`` is given or ``real_worker`` is set. Every client
    gets its own data folder and runs the app's lifespan.
    """
    monkeypatch.setenv("AIRCHITEC_DSE_PROFILE", "test")
    clients: list[TestClient] = []

    def factory(*, airchitec: bool = False, runner: Optional[Callable] = None, real_worker: bool = False,
                base_url: str = BASE_URL, **overrides: Any) -> TestClient:
        settings = Settings(**{"data_dir": tmp_path / f"data{len(clients)}", **overrides})
        bridge = None if airchitec else AirchitecBridge.unavailable("AIrchitec is not installed (test)")
        app = create_app(settings, runner=None if real_worker else runner or FakeRunner(), bridge=bridge)
        client = TestClient(app, base_url=base_url)
        client.__enter__()
        clients.append(client)
        return client

    yield factory
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def client(make_client: Callable[..., TestClient]) -> TestClient:
    """A server without AIrchitec and with the fake worker."""
    return make_client()


@pytest.fixture
def runner() -> FakeRunner:
    return FakeRunner()
