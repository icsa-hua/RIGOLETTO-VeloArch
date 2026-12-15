"""Contract tests of VeloArch's HTTP API (/api): every endpoint, its status codes and its error messages.

The worker processes are replaced by the fake runner of server_fixtures (the real worker is exercised
in test_bridge.py and in A1's tests); AIrchitec is off unless a test turns it on.
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import re
import zipfile
from pathlib import Path

import pytest

import veloarch
from veloarch.samples import Sample
from veloarch.server import app as app_module
from veloarch.server import routes_velo
from veloarch.server.store import Store
from server_fixtures import (HEADERS, TINY_OPS, add_tiny_model, client, make_client, runner,  # noqa: F401
                             upload_tiny_model, wait_job)

ERROR_ID = re.compile(r"internal error \(id [0-9A-F]{6}\); see the server log")
ARCH = {"name": "My NPU", "parallel_units": 512, "frequency": 1.2e9, "memory_bandwidth": 64e9,
        "energy_per_op": 0.8e-12, "energy_per_byte": 4e-12, "description": "a test accelerator"}


# ----------------------------------------------------------------------------------------------- status
def test_health_needs_nothing_and_reports_airchitec(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": veloarch.__version__, "airchitec": {"available": False}}


def test_info_reports_versions_limits_and_features(make_client):
    c = make_client(max_upload_mb=7, analysis_timeout=12, max_workers=3, max_input_elements=1000,
                    allow_code_upload=False, api_docs=False)
    info = c.get("/api/info").json()
    assert info["version"] == veloarch.__version__ and info["commit"] and info["python"].count(".") == 2
    assert info["torch"] is None or re.match(r"\d+\.\d+", info["torch"])
    assert info["airchitec"] == {"available": False, "version": None, "schema_version": None, "mount": "/airchitec",
                                 "profile": "test", "reason": "AIrchitec is not installed (test)"}
    assert info["limits"] == {"max_upload_mb": 7, "analysis_timeout_s": 12.0, "max_input_elements": 1000,
                              "max_workers": 3}
    assert info["features"] == {"code_upload": False, "auth": False, "api_docs": False}
    assert Path(info["data_dir"]).is_dir()


# --------------------------------------------------------------------------------------------- settings
def test_settings_profile_is_applied_persisted_and_restored(make_client, tmp_path):
    data_dir = tmp_path / "shared"
    c = make_client(data_dir=data_dir)
    assert c.get("/api/settings").json() == {"dse_profile": "test"}
    response = c.put("/api/settings", json={"dse_profile": "full"}, headers=HEADERS)
    assert response.status_code == 200 and response.json() == {"dse_profile": "full"}
    assert os.environ["AIRCHITEC_DSE_PROFILE"] == "full"
    assert json.loads((data_dir / "settings.json").read_text()) == {"dse_profile": "full"}

    os.environ["AIRCHITEC_DSE_PROFILE"] = "test"          # a new start applies the saved profile again
    make_client(data_dir=data_dir)
    assert os.environ["AIRCHITEC_DSE_PROFILE"] == "full"


def test_settings_refuse_an_unknown_profile(client):
    response = client.put("/api/settings", json={"dse_profile": "huge"}, headers=HEADERS)
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str) and "dse_profile" in response.json()["detail"]


# --------------------------------------------------------------------------------------------- hardware
def test_presets_keep_the_1x_shape(client):
    presets = client.get("/api/presets").json()
    assert list(presets) == ["VPU", "NPU", "VPU_DVFS", "GTX1060"]
    vpu = presets["VPU"]
    assert vpu["name"] == "VPU" and vpu["parallel_units"] == 256 and vpu["peak_compute"] == 2 * 256 * 1e9
    assert presets["VPU_DVFS"]["name"] == "VPU+DVFS"


def test_architectures_lists_presets_and_custom(client):
    body = client.get("/api/architectures").json()
    assert [a["id"] for a in body["presets"]] == ["VPU", "NPU", "VPU_DVFS", "GTX1060"]
    assert body["custom"] == []
    for key in ("id", "name", "kind", "parallel_units", "frequency", "memory_bandwidth", "energy_per_op",
                "energy_per_byte", "peak_compute", "ridge_point", "description", "notes", "source"):
        assert key in body["presets"][0]


def test_custom_architecture_lifecycle(client):
    created = client.post("/api/architectures", json=ARCH, headers=HEADERS)
    assert created.status_code == 201
    arch = created.json()
    assert re.fullmatch(r"custom-my-npu-[0-9a-f]{4}", arch["id"])
    assert arch["kind"] == "custom" and arch["source"] == "user" and arch["peak_compute"] == 2 * 512 * 1.2e9
    assert [a["id"] for a in client.get("/api/architectures").json()["custom"]] == [arch["id"]]

    updated = client.put(f"/api/architectures/{arch['id']}", json={**ARCH, "name": "My NPU v2", "frequency": 2e9},
                         headers=HEADERS)
    assert updated.status_code == 200
    assert updated.json()["id"] == arch["id"] and updated.json()["name"] == "My NPU v2"
    assert updated.json()["frequency"] == 2e9

    assert client.delete(f"/api/architectures/{arch['id']}", headers=HEADERS).json() == {"deleted": arch["id"]}
    assert client.get("/api/architectures").json()["custom"] == []


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_presets_are_read_only(client, method):
    response = client.request(method, "/api/architectures/VPU", json=ARCH, headers=HEADERS)
    assert response.status_code == 403 and "read-only" in response.json()["detail"]


def test_architecture_names_are_unique(client):
    assert client.post("/api/architectures", json=ARCH, headers=HEADERS).status_code == 201
    for name in ("my npu", "gtx 1060"):
        response = client.post("/api/architectures", json={**ARCH, "name": name}, headers=HEADERS)
        assert response.status_code == 409 and "choose another name" in response.json()["detail"]
    other = client.post("/api/architectures", json={**ARCH, "name": "Other"}, headers=HEADERS).json()
    clash = client.put(f"/api/architectures/{other['id']}", json=ARCH, headers=HEADERS)
    assert clash.status_code == 409


@pytest.mark.parametrize("change, field", [({"frequency": 0}, "frequency"), ({"energy_per_op": -1}, "energy_per_op"),
                                           ({"name": ""}, "name"), ({"parallel_units": "many"}, "parallel_units")])
def test_architecture_values_are_checked(client, change, field):
    response = client.post("/api/architectures", json={**ARCH, **change}, headers=HEADERS)
    assert response.status_code == 422 and field in response.json()["detail"]


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_unknown_architecture_is_404(client, method):
    response = client.request(method, "/api/architectures/custom-nope-0000", json=ARCH, headers=HEADERS)
    assert response.status_code == 404 and response.json() == {"detail": "no architecture 'custom-nope-0000'"}


# ----------------------------------------------------------------------------------------------- samples
def test_samples_report_their_availability(client):
    samples = client.get("/api/samples").json()
    assert {"resnet18", "simple_clf", "simple_unet", "simple_det", "yolov8n"} <= {s["id"] for s in samples}
    for sample in samples:
        assert set(sample) == {"id", "name", "task_type", "input_shape", "description", "available", "reason"}
        assert sample["available"] or sample["reason"]


def test_model_from_sample_analyses_the_bundled_files(make_client, runner):
    c = make_client(runner=runner, allow_code_upload=False)       # samples' class files are always allowed
    job = c.post("/api/models/from-sample", json={"sample_id": "simple_clf"}, headers=HEADERS)
    assert job.status_code == 202 and job.json()["kind"] == "analyze"
    done = wait_job(c, job.json()["id"])
    assert done["status"] == "done", done
    model = done["result"]["model"]
    assert model["kind"] == "sample" and model["name"] == "SimpleCLF" and model["input_shape"] == [1, 3, 224, 224]
    assert model["source"]["sample_id"] == "simple_clf"
    assert model["source"]["weights"]["name"] == "simple_clf.pth"
    assert model["source"]["code"]["name"] == "simple_clf.py"
    task = runner.tasks[0]
    assert task["weights"].endswith("test_models/classification/simple_clf.pth") and task["allow_code"] is True
    assert task["code"].endswith("test_models/classification/simple_clf.py")


def test_model_from_sample_errors(client, monkeypatch):
    response = client.post("/api/models/from-sample", json={"sample_id": "nope"}, headers=HEADERS)
    assert response.status_code == 404 and response.json() == {"detail": "no sample 'nope'"}
    response = client.post("/api/models/from-sample", json={"sample_id": "simple_clf", "input_shape": "1,3"},
                           headers=HEADERS)
    assert response.status_code == 202                         # rank 2 is a valid shape
    response = client.post("/api/models/from-sample", json={"sample_id": "simple_clf", "input_shape": "1,0,8,8"},
                           headers=HEADERS)
    assert response.status_code == 422 and "at least 1" in response.json()["detail"]
    missing = Sample("ghost", "Ghost", "other", (1, 3, 8, 8), "test_models/ghost.pt", None, "missing on purpose")
    monkeypatch.setattr(routes_velo, "find_sample", lambda sample_id: missing)
    response = client.post("/api/models/from-sample", json={"sample_id": "ghost"}, headers=HEADERS)
    assert response.status_code == 422 and "is missing" in response.json()["detail"]


# ---------------------------------------------------------------------------------------------- uploads
def test_upload_is_analysed_in_a_worker_and_recorded(make_client, runner, tmp_path):
    c = make_client(runner=runner)
    job = upload_tiny_model(c)
    assert set(job) == {"id", "kind", "title", "status", "progress", "result", "error", "created_at", "started_at",
                        "finished_at", "elapsed_s", "params"}
    assert job["kind"] == "analyze" and job["status"] in ("queued", "running") and job["title"] == "Analyse tiny"
    done = wait_job(c, job["id"])
    assert done["status"] == "done" and done["error"] is None and done["finished_at"]
    summary = done["result"]["model"]
    assert "layers" not in summary and summary["layer_count"] == 1
    assert summary["name"] == "tiny" and summary["kind"] == "file" and summary["input_shape"] == [1, 3, 8, 8]
    assert summary["operations"] == TINY_OPS and summary["counted"] == {"ops": TINY_OPS, "layer_types": ["Conv2d"]}
    assert summary["handoff"] == {"ready": True, "blockers": [], "default_workload_id": "wl_va_tiny_1x3x8x8"}
    assert summary["handoffs"] == []
    weights = summary["source"]["weights"]
    assert weights == {"name": "tiny.pt", "sha256": hashlib.sha256(b"placeholder weights").hexdigest(), "size": 19}
    task = runner.tasks[0]
    assert task == {"task": "analyze", "weights": task["weights"], "code": None, "input_shape": [1, 3, 8, 8],
                    "allow_code": True}
    assert Path(task["weights"]).read_bytes() == b"placeholder weights"
    assert Path(task["weights"]).parent.name == summary["id"]

    detail = c.get(f"/api/models/{summary['id']}").json()
    assert detail["layers"][0]["type"] == "Conv2d" and detail["type_breakdown"][0]["count"] == 1


def test_upload_with_a_class_file(make_client, runner):
    c = make_client(runner=runner)
    response = c.post("/api/models", headers=HEADERS, data={"input_shape": "[1, 3, 8, 8]", "name": "Mine"},
                      files={"weights": ("C:\\models\\net.pth", b"w", "application/octet-stream"),
                             "code": ("net.py", b"class Net: pass\n", "text/x-python")})
    assert response.status_code == 202
    model = wait_job(c, response.json()["id"])["result"]["model"]
    assert model["name"] == "Mine" and model["task_type"] == "other"
    assert model["source"]["weights"]["name"] == "net.pth" and model["source"]["code"]["name"] == "net.py"
    assert Path(runner.tasks[0]["code"]).name == "model_code.py"
    assert Path(runner.tasks[0]["weights"]).name == "weights.pth"


@pytest.mark.parametrize("data, files, message", [
    ({"input_shape": "1,3,8,8"}, {}, "choose the model's weights file"),
    ({"input_shape": "1,3,8,8"}, {"weights": ("w.bin", b"w")}, "must be .pt or .pth"),
    ({"input_shape": "1,3,8,8"}, {"weights": ("w.pt", b"w"), "code": ("c.txt", b"c")}, "Python script"),
    ({}, {"weights": ("w.pt", b"w")}, "give the input shape"),
    ({"input_shape": "1,3,x"}, {"weights": ("w.pt", b"w")}, "whole number"),
    ({"input_shape": "1,3,8,8,8,8"}, {"weights": ("w.pt", b"w")}, "2 to 5 dimensions"),
    ({"input_shape": "1,3,1000,1000,100"}, {"weights": ("w.pt", b"w")}, "at most 50,000,000"),
    ({"input_shape": "1,3,8,8", "task_type": "poetry"}, {"weights": ("w.pt", b"w")}, "task_type must be one of"),
    ({"input_shape": "1,3,8,8"}, {"weights": ("w.pt", b"")}, "the weights file is empty"),
])
def test_upload_is_checked_before_any_job(client, data, files, message):
    response = client.post("/api/models", headers=HEADERS, data=data, files=files)
    assert response.status_code == 422, response.text
    assert message in response.json()["detail"]
    assert client.get("/api/jobs").json() == []
    assert not any((Path(client.get("/api/info").json()["data_dir"]) / "models").iterdir())


def test_class_files_are_refused_when_code_upload_is_off(make_client):
    c = make_client(allow_code_upload=False)
    response = c.post("/api/models", headers=HEADERS, data={"input_shape": "1,3,8,8"},
                      files={"weights": ("w.pt", b"w"), "code": ("net.py", b"x = 1\n")})
    assert response.status_code == 403 and "VELOARCH_ALLOW_CODE_UPLOAD=0" in response.json()["detail"]


def test_a_failed_analysis_leaves_no_model(make_client, runner):
    runner.outcome = {"ok": False, "error": "the weights do not match the model class: 0 of 22 tensors matched",
                      "kind": "user"}
    c = make_client(runner=runner)
    job = wait_job(c, upload_tiny_model(c)["id"])
    assert job["status"] == "failed" and job["result"] is None
    assert job["error"] == "the weights do not match the model class: 0 of 22 tensors matched"
    assert c.get("/api/models").json() == []
    assert not any((Path(c.get("/api/info").json()["data_dir"]) / "models").iterdir())


def test_worker_crashes_show_an_error_id_and_log_the_trace(make_client, runner, caplog):
    runner.outcome = {"ok": False, "error": "the analysis process crashed", "kind": "internal",
                      "trace": "Traceback (most recent call last): secret frame"}
    c = make_client(runner=runner)
    with caplog.at_level(logging.ERROR, logger="veloarch.server"):
        job = wait_job(c, upload_tiny_model(c)["id"])
    assert job["status"] == "failed"
    match = re.fullmatch(r"the analysis process crashed \(error id ([0-9A-F]{6}); details in the server log\)",
                         job["error"])
    assert match and "secret" not in job["error"]
    assert match.group(1) in caplog.text and "secret frame" in caplog.text


# ------------------------------------------------------------------------------------------------ manual
def test_manual_model(client):
    response = client.post("/api/models/manual", headers=HEADERS,
                           json={"name": "Paper model", "task_type": "segmentation", "operations": 4e9,
                                 "memory_bytes": 2e8})
    assert response.status_code == 201
    model = response.json()
    assert re.fullmatch(r"m_[0-9a-f]{10}", model["id"]) and model["kind"] == "manual"
    assert model["arithmetic_intensity"] == 20.0 and model["layers"] == [] and model["input_shape"] is None
    assert model["source"] == {"weights": None, "code": None, "sample_id": None, "load_method": None,
                               "load_notes": []}
    assert model["handoff"]["ready"] is False and model["handoff"]["blockers"]


@pytest.mark.parametrize("body, message", [
    ({"name": "m", "operations": -1, "memory_bytes": 1}, "operations"),
    ({"name": "m", "operations": 0, "memory_bytes": 0}, "both are 0"),
    ({"name": " ", "operations": 1, "memory_bytes": 1}, "name"),
    ({"name": "m", "task_type": "poetry", "operations": 1, "memory_bytes": 1}, "task_type"),
])
def test_manual_model_values_are_checked(client, body, message):
    response = client.post("/api/models/manual", headers=HEADERS, json=body)
    assert response.status_code == 422 and message in response.json()["detail"]


# ------------------------------------------------------------------------------------------------ models
def test_models_list_get_patch_delete(client):
    first = add_tiny_model(client, name="first")
    second = client.post("/api/models/manual", headers=HEADERS,
                         json={"name": "second", "operations": 1e9, "memory_bytes": 1e6}).json()
    listed = client.get("/api/models").json()
    assert [m["id"] for m in listed] == [second["id"], first["id"]]       # newest first
    assert all("layers" not in m for m in listed)
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", second["created_at"])

    patched = client.patch(f"/api/models/{first['id']}", headers=HEADERS,
                           json={"name": "renamed", "task_type": "object_detection"})
    assert patched.status_code == 200
    assert patched.json()["name"] == "renamed" and patched.json()["task_type"] == "object_detection"
    assert client.get(f"/api/models/{first['id']}").json()["name"] == "renamed"
    bad = client.patch(f"/api/models/{first['id']}", headers=HEADERS, json={"task_type": "poetry"})
    assert bad.status_code == 422

    assert client.delete(f"/api/models/{first['id']}", headers=HEADERS).json() == {"deleted": first["id"]}
    assert client.get(f"/api/models/{first['id']}").status_code == 404
    assert [m["id"] for m in client.get("/api/models").json()] == [second["id"]]


@pytest.mark.parametrize("model_id", ["m_0123456789", "nope"])
def test_unknown_models_are_404(client, model_id):
    for method in ("GET", "PATCH", "DELETE"):
        response = client.request(method, f"/api/models/{model_id}", headers=HEADERS, json={"name": "x"})
        assert response.status_code == 404, (method, response.text)
        assert response.json() == {"detail": f"no model {model_id!r}"}


# -------------------------------------------------------------------------------------------------- jobs
def test_jobs_list_get_and_cancel_a_running_job(make_client, runner):
    runner.block = True
    c = make_client(runner=runner)
    job = upload_tiny_model(c)
    assert runner.started.wait(5)
    assert c.get("/api/jobs").json()[0]["id"] == job["id"]
    assert c.get(f"/api/jobs/{job['id']}").json()["status"] == "running"
    cancelled = c.post(f"/api/jobs/{job['id']}/cancel", headers=HEADERS)
    assert cancelled.status_code == 200
    final = wait_job(c, job["id"])
    assert final["status"] == "cancelled" and final["error"] is None
    assert c.get("/api/models").json() == []                      # the upload went with the job
    again = c.post(f"/api/jobs/{job['id']}/cancel", headers=HEADERS)
    assert again.status_code == 200 and again.json()["status"] == "cancelled"


def test_cancelling_a_queued_job(make_client, runner):
    runner.block = True
    c = make_client(runner=runner, max_workers=1)
    first = upload_tiny_model(c, name="first")
    assert runner.started.wait(5)
    second = upload_tiny_model(c, name="second")
    assert c.get(f"/api/jobs/{second['id']}").json()["status"] == "queued"
    cancelled = c.post(f"/api/jobs/{second['id']}/cancel", headers=HEADERS).json()
    assert cancelled["status"] == "cancelled" and cancelled["finished_at"]
    runner.release.set()
    assert wait_job(c, first["id"])["status"] == "done"
    assert wait_job(c, second["id"])["status"] == "cancelled"
    assert len(runner.tasks) == 1


def test_unknown_jobs_are_404(client):
    assert client.get("/api/jobs/nope").status_code == 404
    response = client.post("/api/jobs/nope/cancel", headers=HEADERS)
    assert response.status_code == 404 and response.json() == {"detail": "no job 'nope'"}


# --------------------------------------------------------------------------------------------- evaluate
def test_evaluate_stored_models(client):
    tiny = add_tiny_model(client)
    manual = client.post("/api/models/manual", headers=HEADERS,
                         json={"name": "manual", "operations": 2e9, "memory_bytes": 1e8}).json()
    custom = client.post("/api/architectures", json=ARCH, headers=HEADERS).json()
    response = client.post("/api/evaluate", headers=HEADERS,
                           json={"model_ids": [tiny["id"], manual["id"]], "architecture_ids": ["VPU", custom["id"]]})
    assert response.status_code == 200
    body = response.json()
    assert [(r["model_id"], r["architecture_id"]) for r in body["results"]] == [
        (tiny["id"], "VPU"), (tiny["id"], custom["id"]), (manual["id"], "VPU"), (manual["id"], custom["id"])]
    assert body["results"][0]["latency_layerwise_ms"] is not None
    assert body["results"][2]["latency_layerwise_ms"] is None
    assert [m["id"] for m in body["models"]] == [tiny["id"], manual["id"]] and "layers" not in body["models"][0]
    assert [a["id"] for a in body["architectures"]] == ["VPU", custom["id"]]


@pytest.mark.parametrize("body, status, message", [
    ({"model_ids": ["m_0123456789"], "architecture_ids": ["VPU"]}, 404, "no model 'm_0123456789'"),
    ({"model_ids": [], "architecture_ids": ["VPU"]}, 422, "model_ids"),
    ({"model_ids": ["m_0123456789"] * 51, "architecture_ids": ["VPU"]}, 422, "model_ids"),
    ({"architecture_ids": ["VPU"]}, 422, "model_ids: Field required"),
])
def test_evaluate_errors(client, body, status, message):
    response = client.post("/api/evaluate", headers=HEADERS, json=body)
    assert response.status_code == status and message in response.json()["detail"]


def test_evaluate_unknown_architecture_and_bad_bodies(client):
    manual = client.post("/api/models/manual", headers=HEADERS,
                         json={"name": "m", "operations": 1, "memory_bytes": 1}).json()
    response = client.post("/api/evaluate", headers=HEADERS,
                           json={"model_ids": [manual["id"]], "architecture_ids": ["TPU9"]})
    assert response.status_code == 404 and response.json() == {"detail": "no architecture 'TPU9'"}
    response = client.post("/api/evaluate", headers={**HEADERS, "content-type": "application/json"}, content=b"{oops")
    assert response.status_code == 422 and response.json() == {"detail": "the body is not valid JSON"}
    response = client.post("/api/evaluate", headers={**HEADERS, "content-type": "text/plain"}, content=b"hi")
    assert response.status_code == 415


# ------------------------------------------------------------------------------- evaluate, VeloArch 1.x
def legacy_post(c, config, files=None, headers=HEADERS):
    return c.post("/api/evaluate", headers=headers, data={"config": json.dumps(config)},
                  files=files or {"unused": ("unused.txt", b"")})


def test_legacy_evaluate_keeps_the_1x_contract(make_client, runner):
    c = make_client(runner=runner)
    config = {"workloads": [{"manual": True, "name": "manual", "operations": "2e9", "memory_bytes": 1e8},
                            {"name": "", "task_type": "classification", "input_shape": [1, 3, 8, 8]}],
              "architectures": [{"preset": "VPU"}, {"name": "Mine", "parallel_units": 64, "frequency": 1e9,
                                                    "energy_per_op": 1e-12, "energy_per_byte": 2e-12,
                                                    "memory_bandwidth": 1e10}]}
    response = legacy_post(c, config, files={"model_file_1": ("net.pt", b"weights")})
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"results", "workloads", "architectures"}
    assert [(r["workload"], r["architecture"]) for r in body["results"]] == [
        ("manual", "VPU"), ("manual", "Mine"), ("net", "VPU"), ("net", "Mine")]
    for key in ("latency_s", "latency_ms", "throughput_ops", "peak_compute_ops", "energy_j", "energy_mj", "bottleneck",
                "bound_ratio", "hw_utilization", "attainable_ops", "arithmetic_intensity", "ridge_point", "ops",
                "memory_mb", "peak_compute", "partial_analysis", "task_type"):
        assert key in body["results"][0]
    workloads = body["workloads"]
    assert workloads[0]["task_type"] == "custom" and workloads[0]["operations"] == 2e9
    assert workloads[1]["name"] == "net" and workloads[1]["operations"] == TINY_OPS
    for key in ("name", "task_type", "operations", "memory_bytes", "memory_mb", "arithmetic_intensity", "is_zero"):
        assert key in workloads[1]
    assert [a["name"] for a in body["architectures"]] == ["VPU", "Mine"]
    assert runner.tasks[0]["task"] == "analyze" and runner.tasks[0]["input_shape"] == [1, 3, 8, 8]
    data_dir = Path(c.get("/api/info").json()["data_dir"])
    assert not any((data_dir / "tmp").iterdir())                 # uploads are removed afterwards


@pytest.mark.parametrize("config, files, status, message", [
    ({"workloads": [], "architectures": [{"preset": "VPU"}]}, None, 400, "No workloads configured."),
    ({"workloads": [{"manual": True, "operations": 1, "memory_bytes": 1}], "architectures": []}, None, 400,
     "No architectures selected."),
    ({"workloads": [{"manual": True, "operations": 1, "memory_bytes": 1}], "architectures": [{"preset": "TPU"}]},
     None, 400, "Architecture #1: unknown hardware preset 'TPU'"),
    ({"workloads": [{"manual": True, "name": "m", "operations": "lots", "memory_bytes": 1}],
      "architectures": [{"preset": "VPU"}]}, None, 400, "Workload #1 (m): invalid FLOPs or Memory value."),
    ({"workloads": [{"name": "f"}], "architectures": [{"preset": "VPU"}]}, None, 400,
     "Workload #1 (f): no weights file selected."),
    ({"workloads": [{"name": "f"}], "architectures": [{"preset": "VPU"}]}, {"model_file_0": ("w.onnx", b"w")}, 400,
     "weights file must be .pt or .pth (got 'w.onnx')"),
    ({"workloads": [{"name": "f", "input_shape": [1, 0]}], "architectures": [{"preset": "VPU"}]},
     {"model_file_0": ("w.pt", b"w")}, 400, "at least 1"),
])
def test_legacy_evaluate_errors(client, config, files, status, message):
    response = legacy_post(client, config, files)
    assert response.status_code == status
    assert set(response.json()) == {"error"} and message in response.json()["error"]


def test_legacy_evaluate_invalid_config(client):
    response = client.post("/api/evaluate", headers=HEADERS, data={"config": "{not json"},
                           files={"unused": ("u.txt", b"")})
    assert response.status_code == 400 and response.json() == {"error": "config is not valid JSON"}


@pytest.mark.parametrize("kind, status", [("user", 400), ("internal", 500)])
def test_legacy_evaluate_worker_errors(make_client, runner, kind, status):
    runner.outcome = {"ok": False, "error": "cannot load the file", "kind": kind}
    c = make_client(runner=runner)
    response = legacy_post(c, {"workloads": [{"name": "f"}], "architectures": [{"preset": "VPU"}]},
                           {"model_file_0": ("w.pt", b"w")})
    assert response.status_code == status
    assert response.json() == {"error": "Workload #1 (f): cannot load the file"}


# ------------------------------------------------------------------------------- hand-over (no AIrchitec)
def test_handoff_without_airchitec_still_exports_the_package(make_client, runner):
    c = make_client(runner=runner)
    model = add_tiny_model(c)
    response = c.post("/api/handoffs", headers=HEADERS,
                      json={"model_id": model["id"], "rate_per_s": {"value": 25, "basis": "camera at 25 fps"}})
    assert response.status_code == 202 and response.json()["kind"] == "handoff"
    job = wait_job(c, response.json()["id"])
    assert job["status"] == "done", job
    record = job["result"]["handoff"]
    assert record["id"] == "wl_va_tiny_1x3x8x8" and record["status"] == "exported" and record["error"] is None
    assert record["model_id"] == model["id"] and record["model_name"] == "tiny"
    assert record["airchitec"]["imported"] is False
    assert record["airchitec"]["reason"] == "AIrchitec is not installed (test)"
    assert record["airchitec"]["crosscheck"]["veloarch_ops"] == TINY_OPS
    assert record["files"]["onnx"]["name"] == "model.onnx" and record["export"]["exporter"] == "torchscript"
    assert record["handoff"]["rate_per_s"] == {"value": 25.0, "basis": "camera at 25 fps"}
    assert record["assignment"] is None

    task = runner.tasks[-1]
    assert task["task"] == "handoff" and task["workload_id"] == record["id"]
    assert Path(task["out_dir"]).name == record["id"]
    assert task["precision"] == {"value": "fp32", "basis": "dtype of the model parameters"}
    assert task["source_file"] == {"name": "tiny.pt", "sha256": model["source"]["weights"]["sha256"]}

    assert [r["id"] for r in c.get("/api/handoffs").json()] == [record["id"]]
    assert c.get(f"/api/handoffs/{record['id']}").json() == record
    assert c.get(f"/api/models/{model['id']}").json()["handoffs"] == [record["id"]]
    download = c.get(f"/api/handoffs/{record['id']}/download")
    assert download.status_code == 200 and download.headers["content-type"] == "application/zip"
    assert download.headers["content-disposition"] == f'attachment; filename="{record["id"]}.zip"'
    names = zipfile.ZipFile(io.BytesIO(download.content)).namelist()
    assert sorted(names) == [f"{record['id']}/handoff.json", f"{record['id']}/model.onnx"]

    assert c.delete(f"/api/handoffs/{record['id']}", headers=HEADERS).json() == {"deleted": record["id"]}
    assert c.get(f"/api/handoffs/{record['id']}").status_code == 404
    assert c.get(f"/api/handoffs/{record['id']}/download").status_code == 404
    assert c.delete(f"/api/handoffs/{record['id']}", headers=HEADERS).status_code == 404


def test_handoff_requests_are_checked_before_any_job(client):
    model = add_tiny_model(client)
    manual = client.post("/api/models/manual", headers=HEADERS,
                         json={"name": "m", "operations": 1, "memory_bytes": 1}).json()
    jobs_before = len(client.get("/api/jobs").json())
    cases = [
        ({"model_id": "m_0123456789"}, 404, "no model"),
        ({"model_id": manual["id"]}, 422, "entered by hand"),
        ({"model_id": model["id"], "workload_id": "../evil"}, 422, "workload id"),
        ({"model_id": model["id"], "precision": {"value": "fp12", "basis": "x"}}, 422, "deployment precision"),
        ({"model_id": model["id"], "precision": {"value": "int8", "basis": " "}}, 422, "basis"),
        ({"model_id": model["id"], "rate_per_s": {"value": 0, "basis": "x"}}, 422, "rate_per_s.value"),
        ({"model_id": model["id"], "use_case": "case 5"}, 422, "use-case id"),
        ({"model_id": model["id"], "scenario": "base"}, 422, "never into AIrchitec's base data"),
        ({"model_id": model["id"], "scenario": "a/b"}, 422, "scenario name"),
        ({"model_id": model["id"], "assign": {"uc": "UC_X"}}, 422, "cannot be assigned"),
        ({"model_id": model["id"], "assign": {"uc": "UC_X", "role": "boss"}}, 422, "assign.role"),
    ]
    for body, status, message in cases:
        response = client.post("/api/handoffs", headers=HEADERS, json=body)
        assert response.status_code == status, (body, response.text)
        assert message in response.json()["detail"], (body, response.json())
    assert len(client.get("/api/jobs").json()) == jobs_before


def test_handoff_replace_false_refuses_an_existing_package(make_client, runner):
    c = make_client(runner=runner)
    model = add_tiny_model(c)
    assert wait_job(c, c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"]}).json()["id"])[
        "status"] == "done"
    response = c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"], "replace": False})
    assert response.status_code == 409 and "exists" in response.json()["detail"]
    again = c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"]})   # replace=True by default
    assert wait_job(c, again.json()["id"])["status"] == "done"


def test_a_failed_export_leaves_no_package(make_client, runner):
    c = make_client(runner=runner)
    model = add_tiny_model(c)
    runner.outcome = {"ok": False, "error": "the model could not be exported to ONNX", "kind": "user"}
    job = wait_job(c, c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"]}).json()["id"])
    assert job["status"] == "failed" and job["error"] == "the model could not be exported to ONNX"
    assert c.get("/api/handoffs").json() == []
    data_dir = Path(c.get("/api/info").json()["data_dir"])
    assert not any((data_dir / "handoffs").iterdir()) and not any((data_dir / "tmp").iterdir())


# ------------------------------------------------------------------------------------- web UI and errors
def test_web_ui_is_served_and_revalidated(make_client, tmp_path, monkeypatch):
    web = tmp_path / "web"
    (web / "assets" / "css").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>VeloArch</title>")
    (web / "assets" / "css" / "app.css").write_text("body { margin: 0 }")
    (web / "assets" / "favicon.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
    monkeypatch.setattr(app_module, "WEB_DIR", web)
    c = make_client()
    page = c.get("/")
    assert page.status_code == 200 and page.headers["cache-control"] == "no-cache"
    assert page.headers["content-type"].startswith("text/html") and "VeloArch" in page.text
    css = c.get("/assets/css/app.css")
    assert css.status_code == 200 and css.headers["cache-control"] == "no-cache" and css.headers["etag"]
    assert c.get("/assets/css/app.css", headers={"If-None-Match": css.headers["etag"]}).status_code == 304
    assert c.get("/assets/css/missing.css").status_code == 404
    icon = c.get("/favicon.ico")
    assert icon.status_code == 200 and icon.headers["content-type"] == "image/svg+xml"


def test_the_real_web_ui_is_served(client):
    if not (app_module.WEB_DIR / "index.html").is_file():
        pytest.skip("veloarch/web/index.html is not there yet")
    page = client.get("/")
    assert page.status_code == 200 and '<div id="app">' in page.text


def test_unexpected_errors_show_only_an_error_id(client, monkeypatch, caplog):
    def broken(self):
        raise RuntimeError("secret internal detail")

    monkeypatch.setattr(Store, "list_models", broken)
    with caplog.at_level(logging.ERROR, logger="veloarch.server"):
        response = client.get("/api/models")
    assert response.status_code == 500
    detail = response.json()["detail"]
    assert ERROR_ID.fullmatch(detail) and "secret" not in response.text
    error_id = re.search(r"id ([0-9A-F]{6})", detail).group(1)
    assert error_id in caplog.text and "secret internal detail" in caplog.text and "Traceback" in caplog.text


def test_validation_errors_are_one_plain_message(client):
    response = client.post("/api/architectures", json={"name": "x"}, headers=HEADERS)
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert isinstance(detail, str) and "parallel_units: Field required" in detail


def test_unknown_routes_are_404(client):
    response = client.get("/api/nothing-here")
    assert response.status_code == 404 and response.json() == {"detail": "Not Found"}


def test_api_docs_can_be_turned_off(make_client):
    assert make_client().get("/api/docs").status_code == 200
    off = make_client(api_docs=False)
    assert off.get("/api/docs").status_code == 404 and off.get("/api/openapi.json").status_code == 404
