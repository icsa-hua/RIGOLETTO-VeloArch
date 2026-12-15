"""The Studies API: one model taken from its analysis to an architecture recommendation for one use case.

Use cases and workloads are read from the exploration engine (AIrchitec) at run time: no engine data is
written here. Most tests use the fake worker (server_fixtures.FakeRunner); the whole flow also runs with
the real worker processes and AIRCHITEC_DSE_PROFILE=test.
"""
from __future__ import annotations

import json
import zipfile
from io import BytesIO
from pathlib import Path

import pytest

from veloarch.roofline import PRESETS
from veloarch.server.store import STUDY_ID_RE
from server_fixtures import (HEADERS, add_tiny_model, client, make_client, needs_airchitec,  # noqa: F401
                             runner, wait_job)

TINY_ID = "wl_va_tiny_1x3x8x8"


def new_study(c, name: str = "Tiny study", **fields) -> dict:
    response = c.post("/api/studies", json={"name": name, **fields}, headers=HEADERS)
    assert response.status_code == 201, response.text
    return response.json()


def patch(c, study_id: str, **fields) -> dict:
    response = c.patch(f"/api/studies/{study_id}", json=fields, headers=HEADERS)
    assert response.status_code == 200, response.text
    return response.json()


def use_case_with_ai_workload(c, scenario: str = "base") -> tuple[str, list[str]]:
    """A use case the engine can explore that assumes at least one workload with DNN layers, and those ids."""
    layers = {w["id"]: w["layers"] for w in c.get(f"/airchitec/api/workloads?scenario={scenario}").json()}
    for uc in c.get(f"/airchitec/api/ucs?scenario={scenario}").json():
        dnn = [w["ref"] for w in uc["workloads"] if layers.get(w["ref"], 0) > 0]
        if dnn and not uc["incomplete"]:
            return uc["id"], dnn
    pytest.skip("the engine lists no explorable use case with an AI workload")


def other_use_case(c, scenario: str, but: str) -> str:
    for uc in c.get(f"/airchitec/api/ucs?scenario={scenario}").json():
        if uc["id"] != but and not uc["incomplete"]:
            return uc["id"]
    pytest.skip("the engine lists only one explorable use case")


def refs(c, scenario: str, uc: str) -> list[str]:
    return [w["ref"] for w in c.get(f"/airchitec/api/ucs/{uc}?scenario={scenario}").json()["workloads"]]


def attach(c, study_id: str, timeout: float = 120.0) -> dict:
    response = c.post(f"/api/studies/{study_id}/attach", headers=HEADERS)
    assert response.status_code == 202, response.text
    job = response.json()
    assert job["kind"] == "attach"
    return wait_job(c, job["id"], timeout=timeout)


def explore(c, study_id: str, timeout: float = 300.0) -> dict:
    response = c.post(f"/api/studies/{study_id}/explore", json={"samples": 0}, headers=HEADERS)
    assert response.status_code == 202, response.text
    return wait_job(c, response.json()["job_id"], prefix="/airchitec/api", timeout=timeout)


# ------------------------------------------------------------------------------- without the engine
def test_studies_without_the_exploration_engine(client):
    assert client.get("/api/studies").json() == []
    study = new_study(client, "Μελέτη α")                    # a name without a usable slug
    assert STUDY_ID_RE.fullmatch(study["id"]) and study["id"].startswith("st-study-")
    assert study["model_id"] is None and study["scenario"] is None
    assert study["architecture_ids"] == list(PRESETS) and study["mode"] == "replace"
    assert study["attach"]["status"] == "none" and study["exploration"] is None
    assert study["steps"] == {"model": "ready", "hardware": "blocked", "usecase": "blocked", "explore": "blocked",
                              "results": "blocked", "report": "blocked"}
    assert study["blocked_reason"]["hardware"] == "Choose and analyse a model first."
    assert study["blocked_reason"]["explore"] == "Architecture exploration is not installed."

    model = add_tiny_model(client)
    study = patch(client, study["id"], model_id=model["id"])
    assert study["model_name"] == "tiny" and study["precision"]["value"] == "fp32"
    assert study["steps"]["model"] == "done" and study["steps"]["hardware"] == "ready"
    assert study["steps"]["report"] == "ready" and study["steps"]["usecase"] == "blocked"
    study = patch(client, study["id"], architecture_ids=["NPU", "GTX1060"])
    assert study["steps"]["hardware"] == "done" and study["architecture_ids"] == ["NPU", "GTX1060"]

    listed = client.get("/api/studies").json()
    assert [s["id"] for s in listed] == [study["id"]]
    assert set(listed[0]) == {"id", "name", "created_at", "updated_at", "model_id", "model_name", "use_case",
                              "use_case_name", "scenario", "steps", "blocked_reason", "exploration", "recommended"}

    for path in ("attach", "explore"):
        response = client.post(f"/api/studies/{study['id']}/{path}", headers=HEADERS)
        assert response.status_code == 422 and "not installed" in response.json()["detail"]
    response = client.patch(f"/api/studies/{study['id']}", json={"use_case": "UC_X"}, headers=HEADERS)
    assert response.status_code == 422 and "not installed" in response.json()["detail"]
    assert client.get(f"/api/studies/{study['id']}/package").status_code == 404

    assert client.delete(f"/api/studies/{study['id']}", headers=HEADERS).status_code == 422
    assert client.delete(f"/api/studies/{study['id']}?confirm=true", headers=HEADERS).json() == {
        "deleted": study["id"]}
    assert client.get(f"/api/studies/{study['id']}").status_code == 404
    assert client.get("/api/studies").json() == []


def test_study_validation(client):
    model = add_tiny_model(client)
    for body in ({}, {"name": ""}, {"name": "x" * 81}, {"name": "ok", "model_id": "m_0000000000"},
                 {"name": "ok", "model_id": "../x"}):
        response = client.post("/api/studies", json=body, headers=HEADERS)
        assert response.status_code == 422, body
        assert isinstance(response.json()["detail"], str)
    study = new_study(client, model_id=model["id"])
    sid = study["id"]
    for body in ({"architecture_ids": []}, {"architecture_ids": ["NOPE"]}, {"mode": "both"}, {"rate": 0},
                 {"rate": -1}, {"deadline_ms": 0}, {"precision": {"value": "fp7"}}, {"model_id": "m_0000000000"},
                 {"name": ""}):
        response = client.patch(f"/api/studies/{sid}", json=body, headers=HEADERS)
        assert response.status_code == 422, (body, response.text)
    assert client.patch(f"/api/studies/{sid}", json={"rate": 5}).status_code == 403        # CSRF header
    for bad in ("st-nope-0000", "../etc", "m_0000000000"):
        assert client.get(f"/api/studies/{bad}").status_code in (400, 404)
    study = patch(client, sid, rate=12.5, rate_basis="camera at 12.5 fps", deadline_ms=80, mode="add",
                  precision={"value": "int8", "basis": "deployment target"}, name="Renamed")
    assert (study["rate"], study["rate_basis"], study["deadline_ms"], study["mode"]) == (
        12.5, "camera at 12.5 fps", 80, "add")
    assert study["precision"] == {"value": "int8", "basis": "deployment target"} and study["name"] == "Renamed"
    study = patch(client, sid, rate=None, precision=None)
    assert study["rate"] is None and study["rate_basis"] is None and study["precision"]["value"] == "fp32"


@needs_airchitec
def test_attach_and_explore_refuse_what_cannot_work(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    model = add_tiny_model(c)
    study = new_study(c, model_id=model["id"])
    sid = study["id"]
    response = c.post(f"/api/studies/{sid}/attach", headers=HEADERS)
    assert response.status_code == 422 and response.json()["detail"] == "Choose a use case first."
    uc, _ = use_case_with_ai_workload(c, sid)
    patch(c, sid, use_case=uc)
    response = c.post(f"/api/studies/{sid}/attach", headers=HEADERS)
    assert response.status_code == 422 and "rate" in response.json()["detail"]
    response = c.post(f"/api/studies/{sid}/explore", json={"samples": 0}, headers=HEADERS)
    assert response.status_code == 422 and response.json()["detail"] == "Attach the model to a use case first."
    response = c.patch(f"/api/studies/{sid}", json={"use_case": "UC_NOPE"}, headers=HEADERS)
    assert response.status_code == 422 and "no use case 'UC_NOPE'" in response.json()["detail"]
    response = c.get(f"/api/studies/{sid}/usecase-preview?uc=UC_NOPE")
    assert response.status_code == 404
    for samples in (-1, 10_001):
        assert c.post(f"/api/studies/{sid}/explore", json={"samples": samples}, headers=HEADERS).status_code == 422

    manual = c.post("/api/models/manual", json={"name": "by hand", "operations": 1e9, "memory_bytes": 1e6},
                    headers=HEADERS).json()
    hand = new_study(c, "Manual", model_id=manual["id"])
    assert hand["steps"]["usecase"] == "blocked" and "entered by hand" in hand["blocked_reason"]["usecase"]
    patch(c, hand["id"], use_case=uc, rate=5)
    response = c.post(f"/api/studies/{hand['id']}/attach", headers=HEADERS)
    assert response.status_code == 422 and "entered by hand" in response.json()["detail"]


# ------------------------------------------------------------------------------- with the engine (fake worker)
@needs_airchitec
def test_a_study_has_its_own_engine_scenario(make_client):
    c = make_client(airchitec=True)
    one, two = new_study(c, "One"), new_study(c, "One")
    assert one["id"] != two["id"] and one["scenario"] == one["id"]
    names = {s["name"]: s for s in c.get("/airchitec/api/scenarios").json()}
    assert {one["id"], two["id"]} <= set(names) and names[one["id"]]["notes"] == "VeloArch study: One"
    assert c.delete(f"/api/studies/{one['id']}?confirm=true", headers=HEADERS).status_code == 200
    assert one["id"] not in {s["name"] for s in c.get("/airchitec/api/scenarios").json()}
    data = Path(c.get("/api/info").json()["data_dir"])
    assert not (data / "studies" / f"{one['id']}.json").exists()
    assert not (data / "airchitec" / "scenarios" / one["id"]).exists()
    # a study whose scenario disappeared gets it back when read
    c.delete(f"/airchitec/api/scenarios/{two['id']}?confirm=true", headers=HEADERS)
    assert c.get(f"/api/studies/{two['id']}").json()["scenario"] == two["id"]
    assert two["id"] in {s["name"] for s in c.get("/airchitec/api/scenarios").json()}


@needs_airchitec
def test_usecase_preview_suggests_the_replaced_workloads_rate(make_client):
    c = make_client(airchitec=True)
    study = new_study(c)
    uc, dnn = use_case_with_ai_workload(c, study["id"])
    preview = c.get(f"/api/studies/{study['id']}/usecase-preview?uc={uc}").json()
    detail = c.get(f"/airchitec/api/ucs/{uc}?scenario={study['id']}").json()
    assert preview["uc"] == uc and preview["name"] == detail["profile"]["name"]
    assert [w["id"] for w in preview["assumed_workloads"]] == [w["ref"] for w in detail["workloads"]]
    assert preview["would_replace"] == dnn and preview["attached"] is False
    assert all(w["has_layers"] == (w["id"] in dnn) for w in preview["assumed_workloads"])
    names = {w["id"]: w for w in c.get(f"/airchitec/api/workloads?scenario={study['id']}").json()}
    for w in preview["assumed_workloads"]:
        assert w["name"] == names[w["id"]]["name"] and w["macs"] == names[w["id"]]["macs"]
    suggested = preview["suggested"]
    assert suggested["workload_id"] in dnn
    picked = next(w for w in preview["assumed_workloads"] if w["id"] == suggested["workload_id"])
    assert suggested["rate"] == picked["rate"] and suggested["deadline_ms"] == picked["deadline_ms"]
    assert suggested["basis"] == f"Taken from {picked['name']}, the AI workload this use case assumes."


@needs_airchitec
def test_attach_replace_explore_reset_and_delete(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    model = add_tiny_model(c)
    study = new_study(c, model_id=model["id"])
    sid = study["id"]
    uc, dnn = use_case_with_ai_workload(c, sid)
    before = refs(c, sid, uc)
    preview = c.get(f"/api/studies/{sid}/usecase-preview?uc={uc}").json()
    study = patch(c, sid, use_case=uc, rate=preview["suggested"]["rate"] or 10, deadline_ms=100,
                  rate_basis=preview["suggested"]["basis"])
    assert study["use_case_name"] == preview["name"] and study["steps"]["usecase"] == "ready"

    job = attach(c, sid)
    assert job["status"] == "done", job["error"]
    assert job["progress"]["stage"] == "done" and job["result"]["study"]["attach"]["status"] == "done"
    study = c.get(f"/api/studies/{sid}").json()
    a = study["attach"]
    assert a["status"] == "done" and a["use_case"] == uc and a["workload_id"] == TINY_ID and a["error"] is None
    assert a["replaced"] == dnn and a["layers"] == 1 and a["crosscheck"]["ratio"] == 1.0 and not a["outdated"]
    assert study["steps"]["usecase"] == "done" and study["steps"]["explore"] == "ready"
    assert study["workload_id"] == TINY_ID and study["package"]["available"] is True
    after = refs(c, sid, uc)
    assert TINY_ID in after and not set(dnn) & set(after)
    assert set(after) == (set(before) - set(dnn)) | {TINY_ID}
    entry = next(w for w in c.get(f"/airchitec/api/ucs/{uc}?scenario={sid}").json()["workloads"]
                 if w["ref"] == TINY_ID)
    assert entry["role"] == "primary" and entry["rate"]["value"] == study["rate"]
    assert entry["deadline"]["value"] == 100
    assert refs(c, "base", uc) == before                    # the base data never changes
    # the preview still shows what the use case assumed before the model joined it
    again = c.get(f"/api/studies/{sid}/usecase-preview?uc={uc}").json()
    assert [w["id"] for w in again["assumed_workloads"]] == before and again["attached"] is True

    package = c.get(f"/api/studies/{sid}/package")
    assert package.status_code == 200 and package.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(BytesIO(package.content)) as zf:
        assert sorted(zf.namelist()) == [f"{TINY_ID}/handoff.json", f"{TINY_ID}/model.onnx"]
        handoff = json.loads(zf.read(f"{TINY_ID}/handoff.json"))
    assert handoff["rate_per_s"] == {"value": study["rate"], "basis": preview["suggested"]["basis"]}
    assert handoff["deadline_ms"] == {"value": 100, "basis": "entered in VeloArch study Tiny study"}
    assert handoff["use_case"] == uc

    assert patch(c, sid, rate=study["rate"] * 2)["attach"]["outdated"] is True
    patch(c, sid, rate=study["rate"])

    job = explore(c, sid)
    assert job["status"] == "done", job["error"]
    study = c.get(f"/api/studies/{sid}").json()
    assert study["exploration"]["status"] == "done" and study["exploration"]["finished_at"]
    assert study["steps"]["explore"] == "done" and study["steps"]["results"] == "ready"
    results = c.get(f"/airchitec/api/results/{uc}?scenario={sid}").json()
    rank1 = results["recommendations"][0]["point_id"]
    assert study["recommended_point"]["point_id"] == rank1
    assert study["recommended"] == results["names"][rank1][0]
    summary = next(s for s in c.get("/api/studies").json() if s["id"] == sid)
    assert summary["recommended"] == study["recommended"] and summary["exploration"] == {"status": "done"}

    # a new use case undoes the attachment: the old use case is the base data's again
    other = other_use_case(c, sid, uc)
    study = patch(c, sid, use_case=other)
    assert study["attach"]["status"] == "none" and study["exploration"] is None
    assert study["exploration_history"][0]["status"] == "done"
    assert study["rate"] is None and study["steps"]["explore"] == "blocked"
    assert refs(c, sid, uc) == before
    state = c.get(f"/airchitec/api/scenarios/{sid}/state").json()
    assert not [ch for ch in state["changes"] if ch["kind"] == "uc_profile"]

    response = c.delete(f"/api/studies/{sid}?confirm=true", headers=HEADERS)
    assert response.status_code == 200 and response.json() == {"deleted": sid}
    assert sid not in {s["name"] for s in c.get("/airchitec/api/scenarios").json()}
    assert c.get(f"/api/studies/{sid}").status_code == 404


@needs_airchitec
def test_add_mode_keeps_the_assumed_workloads(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    study = new_study(c, model_id=add_tiny_model(c)["id"])
    sid = study["id"]
    uc, dnn = use_case_with_ai_workload(c, sid)
    before = refs(c, sid, uc)
    patch(c, sid, use_case=uc, rate=4, mode="add")
    assert attach(c, sid)["status"] == "done"
    assert refs(c, sid, uc) == before + [TINY_ID]
    assert c.get(f"/api/studies/{sid}").json()["attach"]["replaced"] == []
    # attaching again in replace mode starts from the use case as it was
    patch(c, sid, mode="replace")
    assert attach(c, sid)["status"] == "done"
    assert set(refs(c, sid, uc)) == (set(before) - set(dnn)) | {TINY_ID}


@needs_airchitec
def test_a_new_model_undoes_the_attachment_and_drops_the_old_workload(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    first = add_tiny_model(c)
    study = new_study(c, model_id=first["id"])
    sid = study["id"]
    uc, _ = use_case_with_ai_workload(c, sid)
    before = refs(c, sid, uc)
    patch(c, sid, use_case=uc, rate=3)
    assert attach(c, sid)["status"] == "done"
    second = add_tiny_model(c, name="other net")
    study = patch(c, sid, model_id=second["id"])
    assert study["attach"]["status"] == "none" and study["model_name"] == "other net"
    assert study["use_case"] == uc and study["rate"] == 3            # the use case and its values stay
    assert refs(c, sid, uc) == before
    assert TINY_ID not in {w["id"] for w in c.get(f"/airchitec/api/workloads?scenario={sid}").json()}
    assert c.get(f"/api/studies/{sid}/package").status_code == 404


@needs_airchitec
def test_a_failed_attachment_is_reported_on_the_study(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    study = new_study(c, model_id=add_tiny_model(c)["id"])
    sid = study["id"]
    uc, _ = use_case_with_ai_workload(c, sid)
    patch(c, sid, use_case=uc, rate=3)
    runner.outcome = {"ok": False, "error": "the model could not be exported (test)", "kind": "user"}
    job = attach(c, sid)
    assert job["status"] == "failed" and job["error"] == "the model could not be exported (test)"
    study = c.get(f"/api/studies/{sid}").json()
    assert study["attach"]["status"] == "failed" and study["attach"]["error"] == job["error"]
    assert study["steps"]["usecase"] == "ready" and study["steps"]["explore"] == "blocked"


@needs_airchitec
def test_a_change_is_refused_while_the_model_is_attached(make_client, runner):
    runner.block = True
    c = make_client(airchitec=True, runner=runner)
    runner.release.set()
    model = add_tiny_model(c)
    runner.release.clear()
    runner.started.clear()
    study = new_study(c, model_id=model["id"])
    sid = study["id"]
    uc, _ = use_case_with_ai_workload(c, sid)
    patch(c, sid, use_case=uc, rate=3)
    job = c.post(f"/api/studies/{sid}/attach", headers=HEADERS).json()
    assert runner.started.wait(5)
    assert c.get(f"/api/studies/{sid}").json()["attach"]["status"] == "running"
    for body in ({"use_case": other_use_case(c, sid, uc)}, {"model_id": None}):
        response = c.patch(f"/api/studies/{sid}", json=body, headers=HEADERS)
        assert response.status_code == 409 and "being attached" in response.json()["detail"]
    assert c.post(f"/api/studies/{sid}/attach", headers=HEADERS).status_code == 409
    c.post(f"/api/jobs/{job['id']}/cancel", headers=HEADERS)
    assert wait_job(c, job["id"])["status"] == "cancelled"
    assert c.get(f"/api/studies/{sid}").json()["attach"]["status"] == "none"


@needs_airchitec
def test_an_exploration_lost_in_a_restart(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    study = new_study(c, model_id=add_tiny_model(c)["id"])
    sid = study["id"]
    uc, _ = use_case_with_ai_workload(c, sid)
    patch(c, sid, use_case=uc, rate=3)
    assert attach(c, sid)["status"] == "done"
    assert explore(c, sid)["status"] == "done"
    store = c.app.state.veloarch.store
    record = store.read_study(sid)
    finished_name = c.get(f"/api/studies/{sid}").json()["recommended"]
    # a run started before the stored one was written, whose job the engine no longer knows: done
    record["exploration"].update(job_id="0" * 12, status="running", finished_at=None, started_at="2000-01-01T00:00:00Z")
    record["exploration"].pop("recommended", None)
    store.write_study(record)
    study = c.get(f"/api/studies/{sid}").json()
    assert study["exploration"]["status"] == "done" and study["recommended"] == finished_name
    # one started after it: interrupted
    record = store.read_study(sid)
    record["exploration"].update(job_id="0" * 12, status="running", finished_at=None, started_at="2999-01-01T00:00:00Z")
    store.write_study(record)
    study = c.get(f"/api/studies/{sid}").json()
    assert study["exploration"]["status"] == "failed"
    assert study["exploration"]["error"] == "The exploration stopped when the server restarted. Run it again."
    assert study["steps"]["explore"] == "ready" and study["steps"]["results"] == "blocked"


# ------------------------------------------------------------------------------- the whole flow, real worker
@needs_airchitec
def test_sample_study_to_recommendation_with_the_real_worker(make_client):
    c = make_client(airchitec=True, real_worker=True)
    job = wait_job(c, c.post("/api/models/from-sample", json={"sample_id": "simple_clf"}, headers=HEADERS)
                   .json()["id"], timeout=300)
    assert job["status"] == "done", job["error"]
    model = job["result"]["model"]
    study = new_study(c, "Sample study", model_id=model["id"])
    sid = study["id"]
    uc, dnn = use_case_with_ai_workload(c, sid)
    preview = c.get(f"/api/studies/{sid}/usecase-preview?uc={uc}").json()
    patch(c, sid, use_case=uc, rate=preview["suggested"]["rate"] or 10, mode="replace",
          architecture_ids=["NPU"])
    job = attach(c, sid, timeout=300)
    assert job["status"] == "done", job["error"]
    study = c.get(f"/api/studies/{sid}").json()
    assert study["attach"]["replaced"] == dnn
    assert abs(study["attach"]["crosscheck"]["ratio"] - 1.0) < 0.05, study["attach"]["crosscheck"]
    job = explore(c, sid)
    assert job["status"] == "done", job["error"]
    summary = next(s for s in c.get("/api/studies").json() if s["id"] == sid)
    assert summary["recommended"], summary
    assert summary["steps"] == {"model": "done", "hardware": "done", "usecase": "done", "explore": "done",
                                "results": "ready", "report": "ready"}


@needs_airchitec
def test_deleting_a_study_stops_its_attachment(make_client, runner):
    runner.block = True
    c = make_client(airchitec=True, runner=runner)
    runner.release.set()
    model = add_tiny_model(c)
    runner.release.clear()
    runner.started.clear()
    sid = new_study(c, model_id=model["id"])["id"]
    uc, _ = use_case_with_ai_workload(c, sid)
    patch(c, sid, use_case=uc, rate=3)
    job = c.post(f"/api/studies/{sid}/attach", headers=HEADERS).json()
    assert runner.started.wait(5)
    assert c.delete(f"/api/studies/{sid}?confirm=true", headers=HEADERS).status_code == 200
    assert wait_job(c, job["id"])["status"] == "cancelled"
    data = Path(c.get("/api/info").json()["data_dir"])
    assert not (data / "studies" / sid).exists() and not (data / "studies" / f"{sid}.json").exists()
    assert not (data / "airchitec" / "scenarios" / sid).exists()


@needs_airchitec
def test_deleting_a_study_stops_its_exploration(make_client, runner):
    c = make_client(airchitec=True, runner=runner)
    sid = new_study(c, model_id=add_tiny_model(c)["id"])["id"]
    uc, _ = use_case_with_ai_workload(c, sid)
    patch(c, sid, use_case=uc, rate=3)
    assert attach(c, sid)["status"] == "done"
    job_id = c.post(f"/api/studies/{sid}/explore", json={"samples": 0}, headers=HEADERS).json()["job_id"]
    assert c.delete(f"/api/studies/{sid}?confirm=true", headers=HEADERS).status_code == 200
    assert wait_job(c, job_id, prefix="/airchitec/api")["status"] in ("cancelled", "done")
    data = Path(c.get("/api/info").json()["data_dir"])
    assert not (data / "airchitec" / "scenarios" / sid).exists()             # nothing recreated it
    assert sid not in {s["name"] for s in c.get("/airchitec/api/scenarios").json()}


def test_a_cancelled_rerun_keeps_the_earlier_results():
    """After a re-run that is cancelled or fails, the newest run finished since the attachment still counts."""
    from veloarch.server.studies import latest_done_run

    attach = {"status": "done", "at": "2026-12-10T10:00:00Z"}
    earlier = {"status": "done", "use_case": "UC_A", "started_at": "2026-12-10T10:05:00Z", "recommended": {"name": "x"}}
    before = {"status": "done", "use_case": "UC_A", "started_at": "2026-12-10T09:00:00Z"}
    record = {"use_case": "UC_A", "attach": attach, "exploration": {"status": "cancelled", "use_case": "UC_A"},
              "exploration_history": [earlier, before]}
    assert latest_done_run(record) is earlier
    # a run made before the current attachment does not count
    assert latest_done_run({**record, "exploration_history": [before]}) is None
    # nor one of another use case
    assert latest_done_run({**record, "exploration_history": [{**earlier, "use_case": "UC_B"}]}) is None
    # the current run wins when it finished
    current = {"status": "done", "use_case": "UC_A", "started_at": "2026-12-10T11:00:00Z"}
    assert latest_done_run({**record, "exploration": current}) is current
    # no attachment: nothing to show
    assert latest_done_run({**record, "attach": {"status": "none", "at": None}}) is None
