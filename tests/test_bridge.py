"""AIrchitec inside VeloArch: detection, the mounted API, the hand-over import and assignment, server-sent
events through VeloArch's middlewares, and the whole flow from a sample model to an exploration result with
the real worker processes (AIRCHITEC_DSE_PROFILE=test).

Use cases and workloads are taken from AIrchitec's API at run time: no AIrchitec data is written here.
"""
from __future__ import annotations

import importlib.util
import json
import re
import threading
import time
from pathlib import Path

import pytest

from veloarch.server.airchitec_bridge import AirchitecBridge, BridgeError
from veloarch.server.security import CONTENT_SECURITY_POLICY
from server_fixtures import (HEADERS, TINY_SHAPE, add_tiny_model, client, make_client,  # noqa: F401
                             needs_airchitec, runner, wait_job, write_fake_package)

TINY_ID = "wl_va_tiny_1x3x8x8"


def ready_use_case(c, scenario: str = "base") -> str:
    """The id of a use case AIrchitec can explore now (from its own list)."""
    ucs = c.get(f"/airchitec/api/ucs?scenario={scenario}").json()
    ready = [u["id"] for u in ucs if not u["incomplete"]]
    assert ready, "AIrchitec lists no use case that can be explored"
    return ready[0]


def fake_package(folder: Path, workload_id: str = TINY_ID) -> Path:
    write_fake_package({"out_dir": str(folder / workload_id), "input_shape": TINY_SHAPE, "workload_id": workload_id,
                        "model_name": "tiny", "source_file": {"name": "tiny.pt", "sha256": "0" * 64},
                        "precision": {"value": "int8", "basis": "deployment precision (test)"}})
    return folder / workload_id


def wait_air_job(c, job_id: str, timeout: float = 300.0) -> dict:
    return wait_job(c, job_id, prefix="/airchitec/api", timeout=timeout)


# ------------------------------------------------------------------------------------- detection and mount
@needs_airchitec
def test_the_airchitec_api_is_mounted(make_client):
    import airchitec

    c = make_client(airchitec=True)
    status = c.get("/airchitec/api/status")
    assert status.status_code == 200 and status.json()["version"] == airchitec.__version__
    info = c.get("/api/info").json()["airchitec"]
    assert info == {"available": True, "version": airchitec.__version__,
                    "schema_version": status.json()["schema_version"], "mount": "/airchitec", "profile": "test",
                    "reason": None}
    assert c.get("/api/health").json()["airchitec"] == {"available": True}


@needs_airchitec
def test_airchitecs_own_front_end_is_not_served(make_client):
    c = make_client(airchitec=True)
    for path in ("/airchitec/", "/airchitec/static/style.css", "/airchitec/static/js/app.js", "/airchitec/redoc"):
        assert c.get(path).status_code == 404, path
    assert c.get("/airchitec/docs").status_code == 200
    paths = c.get("/airchitec/openapi.json").json()["paths"]
    assert paths and all(p.startswith("/api/") for p in paths)
    off = make_client(airchitec=True, api_docs=False)
    assert off.get("/airchitec/docs").status_code == 404 and off.get("/airchitec/openapi.json").status_code == 404
    assert off.get("/airchitec/api/status").status_code == 200


@needs_airchitec
def test_airchitec_writes_into_the_data_folder(make_client):
    c = make_client(airchitec=True)
    assert c.post("/airchitec/api/scenarios", json={"name": "mine", "notes": "n"}, headers=HEADERS).status_code == 200
    data_dir = Path(c.get("/api/info").json()["data_dir"])
    assert (data_dir / "airchitec" / "scenarios" / "mine" / "scenario.json").is_file()


def test_without_airchitec_its_api_explains_why(client):
    info = client.get("/api/info").json()["airchitec"]
    assert info["available"] is False and info["reason"] == "AIrchitec is not installed (test)"
    for method in ("GET", "POST"):
        response = client.request(method, "/airchitec/api/status", headers=HEADERS)
        assert response.status_code == 503 and response.json() == {"detail": "AIrchitec is not installed (test)"}


def test_detection_explains_how_to_install(monkeypatch, tmp_path):
    find_spec = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec",
                        lambda name, *args: None if name == "airchitec" else find_spec(name, *args))
    dirs = {"scenarios_dir": tmp_path / "s", "runs_dir": tmp_path / "r", "tmp_dir": tmp_path / "t", "api_docs": True}
    missing = AirchitecBridge.create(airchitec_dir=tmp_path / "external" / "airchitec", **dirs)
    assert not missing.available and missing.app is None
    assert missing.reason == ("AIrchitec is not installed: run `git submodule update --init` and "
                              "`pip install -e external/airchitec`")
    checkout = tmp_path / "checkout"
    (checkout / "airchitec").mkdir(parents=True)
    (checkout / "airchitec" / "__init__.py").write_text("")
    not_installed = AirchitecBridge.create(airchitec_dir=checkout, **dirs)
    assert not_installed.reason == ("AIrchitec is not installed in this Python environment: run "
                                    "`pip install -e external/airchitec`")


# ------------------------------------------------------------------------------------- in-process import
@needs_airchitec
def test_import_handoff_into_a_new_scenario(make_client, tmp_path):
    c = make_client(airchitec=True)
    bridge = c.app.state.veloarch.bridge
    folder = fake_package(tmp_path)
    result = bridge.import_handoff_into_scenario(folder, "veloarch")
    assert result["imported"] is True and result["reason"] is None and result["scenario"] == "veloarch"
    assert result["workload_id"] == TINY_ID and result["replaced"] is False and result["layers"] == 1
    assert result["crosscheck"]["ratio"] == 1.0 and "AIrchitec counts" in result["crosscheck"]["text"]
    assert result["skipped"] == {} and result["unsupported"] == {}
    scenarios = {s["name"]: s for s in c.get("/airchitec/api/status").json()["scenarios"]}
    assert scenarios["veloarch"]["notes"] == "Models handed over by VeloArch"
    workload = c.get(f"/airchitec/api/workloads/{TINY_ID}?scenario=veloarch").json()["workload"]
    assert "VeloArch hand-over" in workload["provenance"]["ref"]
    assert bridge.import_handoff_into_scenario(folder, "veloarch")["replaced"] is True

    with pytest.raises(BridgeError, match="exists in scenario 'veloarch'") as conflict:
        bridge.import_handoff_into_scenario(folder, "veloarch", replace=False)
    assert conflict.value.status == 409
    for scenario in ("base", "not a name"):
        with pytest.raises(BridgeError, match="cannot take a hand-over"):
            bridge.import_handoff_into_scenario(folder, scenario)


@needs_airchitec
def test_import_refuses_an_id_of_the_base_data(make_client, tmp_path):
    c = make_client(airchitec=True)
    base_id = c.get("/airchitec/api/workloads?scenario=base").json()[0]["id"]
    with pytest.raises(BridgeError, match="part of AIrchitec's base data") as refused:
        c.app.state.veloarch.bridge.import_handoff_into_scenario(fake_package(tmp_path, base_id), "veloarch")
    assert refused.value.status == 409


@needs_airchitec
def test_a_package_airchitec_refuses(make_client, tmp_path):
    folder = fake_package(tmp_path)
    (folder / "model.onnx").write_bytes(b"changed after the export")
    with pytest.raises(BridgeError, match="AIrchitec refuses this hand-over: the SHA-256"):
        make_client(airchitec=True).app.state.veloarch.bridge.validate_handoff(folder)


@needs_airchitec
def test_assign_uses_airchitecs_own_validation(make_client, tmp_path):
    c = make_client(airchitec=True)
    bridge = c.app.state.veloarch.bridge
    bridge.import_handoff_into_scenario(fake_package(tmp_path), "veloarch")
    uc = ready_use_case(c, "veloarch")
    profile = bridge.assign("veloarch", {"uc": uc, "workload": TINY_ID, "role": "primary", "rate": 10,
                                         "deadline_ms": None})
    entry = next(w for w in profile["workloads"] if w["workload_ref"] == TINY_ID)
    assert entry["role"] == "primary" and entry["rate"]["value"] == 10
    with pytest.raises(BridgeError, match="no uc_profile 'UC_NOPE'") as unknown:
        bridge.assign("veloarch", {"uc": "UC_NOPE", "workload": TINY_ID})
    assert unknown.value.status == 404
    with pytest.raises(BridgeError, match="role") as invalid:
        bridge.assign("veloarch", {"uc": uc, "workload": TINY_ID, "role": "boss"})
    assert invalid.value.status == 422
    with pytest.raises(BridgeError, match="read-only"):
        bridge.assign("base", {"uc": uc, "workload": TINY_ID})


# ------------------------------------------------------------------------------- the hand-over job (fake worker)
@needs_airchitec
def test_handoff_job_imports_and_assigns(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    model = add_tiny_model(c)
    uc = ready_use_case(c)
    response = c.post("/api/handoffs", headers=HEADERS, json={
        "model_id": model["id"], "precision": {"value": "int8", "basis": "deployment precision (test)"},
        "rate_per_s": {"value": 10, "basis": "10 frames per second (test)"}, "assign": {"uc": uc}})
    assert response.status_code == 202
    job = wait_job(c, response.json()["id"])
    assert job["status"] == "done", job
    record = job["result"]["handoff"]
    assert record["status"] == "assigned" and record["error"] is None
    assert record["assignment"] == {"uc": uc, "role": "primary", "rate": None, "deadline_ms": None}
    air = record["airchitec"]
    assert air["imported"] is True and air["scenario"] == "veloarch" and air["workload_id"] == TINY_ID
    assert air["crosscheck"]["ratio"] == 1.0 and air["layers"] == 1
    assert c.get(f"/api/handoffs/{TINY_ID}").json() == record
    workloads = c.get(f"/airchitec/api/ucs/{uc}?scenario=veloarch").json()["workloads"]
    assert TINY_ID in [w["ref"] for w in workloads]
    assert c.get(f"/airchitec/api/workloads/{TINY_ID}?scenario=veloarch").json()["workload"]["rate"]["value"] == 10


@needs_airchitec
def test_handoff_conflicts_are_found_before_the_job(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    model = add_tiny_model(c)
    base_id = c.get("/airchitec/api/workloads?scenario=base").json()[0]["id"]
    response = c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"], "workload_id": base_id})
    assert response.status_code == 409 and "base data" in response.json()["detail"]
    response = c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"], "assign": {"uc": "UC_NOPE"}})
    assert response.status_code == 404 and response.json()["detail"] == "no use case 'UC_NOPE' in scenario 'veloarch'"
    assert wait_job(c, c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"]}).json()["id"])[
        "status"] == "done"
    (Path(c.get("/api/info").json()["data_dir"]) / "handoffs" / TINY_ID / "record.json").unlink()
    response = c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"], "replace": False})
    assert response.status_code == 409 and "exists" in response.json()["detail"]


@needs_airchitec
def test_a_refused_assignment_keeps_the_imported_package(make_client, runner, monkeypatch):
    c = make_client(airchitec=True, runner=runner)
    model = add_tiny_model(c)
    uc = ready_use_case(c)
    bridge = c.app.state.veloarch.bridge

    def refuse(scenario, body):
        raise BridgeError("the rate is not usable (test)", 422)

    monkeypatch.setattr(bridge, "assign", refuse)
    job = wait_job(c, c.post("/api/handoffs", headers=HEADERS,
                             json={"model_id": model["id"], "assign": {"uc": uc}}).json()["id"])
    assert job["status"] == "failed"
    assert job["error"] == (f"The workload was imported into scenario veloarch but not assigned to use case {uc}: "
                            "the rate is not usable (test)")
    record = c.get(f"/api/handoffs/{TINY_ID}").json()
    assert record["status"] == "failed" and record["error"] == job["error"]
    assert record["airchitec"]["imported"] is True and record["assignment"] is None
    assert c.get(f"/api/handoffs/{TINY_ID}/download").status_code == 200


@needs_airchitec
def test_an_unexpected_import_error_marks_the_record_failed(make_client, runner, monkeypatch):
    c = make_client(airchitec=True, runner=runner)
    model = add_tiny_model(c)

    def crash(*args, **kwargs):
        raise RuntimeError("disk on fire")

    monkeypatch.setattr(c.app.state.veloarch.bridge, "import_handoff_into_scenario", crash)
    job = wait_job(c, c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"]}).json()["id"])
    assert job["status"] == "failed" and "internal error (id" in job["error"] and "fire" not in job["error"]
    record = c.get(f"/api/handoffs/{TINY_ID}").json()
    assert record["status"] == "failed"
    assert record["error"] == "an internal error stopped the hand-over: see the server log"


@needs_airchitec
def test_cancelling_a_handoff_during_the_export(make_client, runner):
    runner.block = True
    c = make_client(airchitec=True, runner=runner)
    runner.release.set()
    model = add_tiny_model(c)
    runner.release.clear()
    runner.started.clear()
    job = c.post("/api/handoffs", headers=HEADERS, json={"model_id": model["id"]}).json()
    assert runner.started.wait(5)
    c.post(f"/api/jobs/{job['id']}/cancel", headers=HEADERS)
    assert wait_job(c, job["id"])["status"] == "cancelled"
    assert c.get("/api/handoffs").json() == []
    assert TINY_ID not in {w["id"] for w in c.get("/airchitec/api/workloads?scenario=base").json()}


# ------------------------------------------------------------------------- AIrchitec's jobs through VeloArch
@needs_airchitec
def test_exploration_events_stream_through_the_middlewares(make_client):
    c = make_client(airchitec=True)
    uc = ready_use_case(c)
    job = c.post("/airchitec/api/jobs/explore", json={"scenario": "base", "ucs": [uc], "samples": 0},
                 headers=HEADERS)
    assert job.status_code == 200
    with c.stream("GET", f"/airchitec/api/jobs/{job.json()['id']}/events") as events:
        assert events.status_code == 200 and events.headers["content-type"].startswith("text/event-stream")
        assert events.headers["content-security-policy"] == CONTENT_SECURITY_POLICY
        lines: list[str] = []
        for line in events.iter_lines():
            lines.append(line)
            if "event: end" in lines and line.startswith("data: "):
                break                            # the end event's data: the whole job
    assert lines[0].startswith("data: ") and "event: end" in lines
    final = json.loads(lines[-1].removeprefix("data: "))
    assert final["status"] == "done", final["error"]


@needs_airchitec
def test_airchitec_job_errors_hide_the_traceback(make_client, caplog):
    c = make_client(airchitec=True)
    runner = c.app.state.veloarch.bridge.app.state.jobs

    def broken(job):
        raise KeyError("missing value")

    job = runner.wait(runner.submit("test", {}, broken).id)
    assert "Traceback" not in job.error                          # AIrchitec keeps it in its log only (S8) ...
    job.error = f"{job.error}\nTraceback (most recent call last):\n  File \"/home/user/x.py\", line 1\n{job.error}"
    #                                                              ... and older versions put it in the answer
    plain = re.compile(r"KeyError: 'missing value' \(error id ([0-9A-F]{6}); details in the server log\)")
    one = c.get(f"/airchitec/api/jobs/{job.id}")
    assert one.status_code == 200 and int(one.headers["content-length"]) == len(one.content)
    listed = next(j for j in c.get("/airchitec/api/jobs").json() if j["id"] == job.id)
    with c.stream("GET", f"/airchitec/api/jobs/{job.id}/events") as events:
        data = [json.loads(line[len("data: "):]) for line in events.iter_lines() if line.startswith("data: ")]
    errors = [one.json()["error"], listed["error"], *(d["error"] for d in data)]
    assert len(data) == 2 and all(plain.fullmatch(e) for e in errors), errors
    error_id = plain.fullmatch(errors[0]).group(1)
    assert {plain.fullmatch(e).group(1) for e in errors} == {error_id}
    assert "Traceback" not in one.text and caplog.text.count(error_id) == 1 and "Traceback" in caplog.text


@needs_airchitec
def test_shutdown_stops_airchitecs_jobs(make_client):
    c = make_client(airchitec=True)
    bridge = c.app.state.veloarch.bridge
    started = threading.Event()

    def long_job(job):
        started.set()
        while True:                              # AIrchitec's jobs stop at their next progress report
            job.report(stage="waiting")
            time.sleep(0.01)

    job = bridge.app.state.jobs.submit("test", {}, long_job)
    assert started.wait(5)
    bridge.shutdown()
    assert bridge.app.state.jobs.wait(job.id, timeout=5).status == "cancelled"


# --------------------------------------------------------------------------- the whole flow, real worker
@needs_airchitec
def test_sample_to_exploration_result_with_the_real_worker(make_client):
    c = make_client(airchitec=True, real_worker=True)
    analysis = c.post("/api/models/from-sample", json={"sample_id": "simple_clf"}, headers=HEADERS)
    assert analysis.status_code == 202
    job = wait_job(c, analysis.json()["id"], timeout=300)
    assert job["status"] == "done", job["error"]
    model = job["result"]["model"]
    assert model["handoff"]["ready"] is True, model["handoff"]
    assert set(model["counted"]["layer_types"]) <= {"Conv1d", "Conv2d", "Linear"}

    uc = ready_use_case(c)
    handoff = c.post("/api/handoffs", headers=HEADERS, json={
        "model_id": model["id"], "rate_per_s": {"value": 10, "basis": "10 images per second (test)"},
        "assign": {"uc": uc, "role": "primary"}})
    assert handoff.status_code == 202, handoff.text
    job = wait_job(c, handoff.json()["id"], timeout=300)
    assert job["status"] == "done", job["error"]
    record = job["result"]["handoff"]
    assert record["status"] == "assigned" and record["airchitec"]["imported"] is True
    assert record["export"]["opset"] in (17, 18) and record["files"]["onnx"]["size"] > 0
    assert abs(record["airchitec"]["crosscheck"]["ratio"] - 1.0) < 0.05, record["airchitec"]["crosscheck"]
    scenario = record["airchitec"]["scenario"]

    explore = c.post("/airchitec/api/jobs/explore", json={"scenario": scenario, "ucs": [uc], "samples": 0},
                     headers=HEADERS)
    assert explore.status_code == 200, explore.text
    done = wait_air_job(c, explore.json()["id"])
    assert done["status"] == "done", done["error"]
    results = c.get(f"/airchitec/api/results/{uc}?scenario={scenario}")
    assert results.status_code == 200, results.text
    assert results.json()["recommendations"], "the exploration gave no recommendation"
