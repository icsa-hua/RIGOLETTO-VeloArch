"""Security behaviour of the VeloArch server: response headers, CSRF, Host check, HTTP Basic auth, path guard,
request size limit, error ids, and the guards VeloArch puts around AIrchitec's API."""
from __future__ import annotations

import base64
import json
import re
from pathlib import Path

import pytest

from veloarch.server.security import CONTENT_SECURITY_POLICY
from server_fixtures import (HEADERS, asgi_call, client, make_client, needs_airchitec, write_tiny_onnx)  # noqa: F401

MANUAL = {"name": "m", "operations": 1e9, "memory_bytes": 1e6}
ERROR_ID = re.compile(r"internal error \(id [0-9A-F]{6}\); see the server log")


def basic(user: str, password: str) -> dict:
    return {"Authorization": "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()}


# ---------------------------------------------------------------------------------------------- headers
@pytest.mark.parametrize("method, path, headers, status", [
    ("GET", "/api/health", {}, 200), ("GET", "/api/nothing", {}, 404), ("POST", "/api/models/manual", {}, 403),
    ("GET", "/airchitec/api/status", {}, 503)])
def test_every_response_carries_the_security_headers(client, method, path, headers, status):
    response = client.request(method, path, headers=headers, json=MANUAL)
    assert response.status_code == status
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "same-origin"
    assert response.headers["x-frame-options"] == "SAMEORIGIN"
    assert response.headers["content-security-policy"] == CONTENT_SECURITY_POLICY


def test_only_the_api_docs_get_a_wider_policy(client):
    docs = client.get("/api/docs")
    assert docs.status_code == 200 and "https://cdn.jsdelivr.net" in docs.headers["content-security-policy"]
    assert "script-src 'self';" in client.get("/api/health").headers["content-security-policy"]


# ------------------------------------------------------------------------------------------------- CSRF
@pytest.mark.parametrize("method, path", [("POST", "/api/models/manual"), ("PUT", "/api/settings"),
                                          ("PATCH", "/api/models/m_0123456789"), ("DELETE", "/api/models/m_0123456789"),
                                          ("POST", "/api/evaluate"), ("POST", "/airchitec/api/scenarios")])
def test_unsafe_methods_need_the_csrf_header(client, method, path):
    response = client.request(method, path, json=MANUAL)
    assert response.status_code == 403
    assert response.json()["detail"].startswith("cross-site request refused")
    wrong = client.request(method, path, json=MANUAL, headers={"X-VeloArch": "0"})
    assert wrong.status_code == 403


def test_the_csrf_header_lets_same_origin_requests_through(client):
    assert client.post("/api/models/manual", json=MANUAL, headers=HEADERS).status_code == 201
    same = client.post("/api/models/manual", json=MANUAL, headers={**HEADERS, "Origin": "http://127.0.0.1:5101"})
    assert same.status_code == 201


@pytest.mark.parametrize("origin", ["http://evil.example", "null", "https://127.0.0.1:5101", "http://127.0.0.1",
                                    "http://127.0.0.1:5102", "not a url"])
def test_cross_origin_requests_are_refused(client, origin):
    response = client.post("/api/models/manual", json=MANUAL, headers={**HEADERS, "Origin": origin})
    assert response.status_code == 403
    assert response.json() == {"detail": "cross-site request refused: the Origin header does not match this server"}


def test_default_ports_are_the_same_origin(make_client):
    c = make_client(base_url="http://localhost")
    response = c.post("/api/models/manual", json=MANUAL, headers={**HEADERS, "Origin": "http://localhost:80"})
    assert response.status_code == 201


def test_safe_methods_need_no_header(client):
    assert client.get("/api/models").status_code == 200
    assert client.head("/api/health").status_code == 200


# ------------------------------------------------------------------------------------------------- Host
@pytest.mark.parametrize("base_url", ["http://localhost:5101", "http://127.0.0.1", "http://[::1]:5101"])
def test_the_default_hosts_are_accepted(make_client, base_url):
    assert make_client(base_url=base_url).get("/api/health").status_code == 200


@pytest.mark.parametrize("host", ["evil.example", "evil.example:5101", "127.0.0.1.evil.example", ""])
def test_other_hosts_are_refused(client, host):
    status, _, body = asgi_call(client.app, "/api/health", headers={"host": host})
    assert status == 400 and json.loads(body) == {"detail": "invalid Host header"}


def test_allowed_hosts_can_be_widened(make_client):
    anyone = make_client(allowed_hosts="*", base_url="http://evil.example")
    assert anyone.get("/api/health").status_code == 200
    domain = make_client(allowed_hosts="*.example.com,localhost")
    assert asgi_call(domain.app, "/api/health", headers={"host": "a.example.com"})[0] == 200
    assert asgi_call(domain.app, "/api/health", headers={"host": "example.org"})[0] == 400


# ---------------------------------------------------------------------------------------------- auth
def test_basic_auth_protects_everything_but_the_health_check(make_client):
    c = make_client(auth_user="ada", auth_password="pässwörd 1")
    assert c.get("/api/health").status_code == 200 and c.head("/api/health").status_code == 200
    for path in ("/api/info", "/api/models", "/", "/assets/css/app.css", "/airchitec/api/status"):
        response = c.get(path)
        assert response.status_code == 401, path
        assert response.headers["www-authenticate"] == 'Basic realm="VeloArch", charset="UTF-8"'
        assert response.json() == {"detail": "authentication required"}
    assert c.get("/api/info", headers=basic("ada", "pässwörd 1")).status_code == 200
    no_separator = {"Authorization": "Basic " + base64.b64encode(b"ada").decode()}
    for headers in (basic("ada", "wrong"), basic("bob", "pässwörd 1"), {"Authorization": "Basic !!!"},
                    {"Authorization": "Bearer some-token"}, no_separator):
        assert c.get("/api/info", headers=headers).status_code == 401
    post = c.post("/api/models/manual", json=MANUAL, headers={**HEADERS, **basic("ada", "pässwörd 1")})
    assert post.status_code == 201


def test_auth_is_reported_in_info(make_client):
    c = make_client(auth_user="ada", auth_password="x")
    assert c.get("/api/info", headers=basic("ada", "x")).json()["features"]["auth"] is True


# ----------------------------------------------------------------------------------------- path guard
@pytest.mark.parametrize("path, raw_path", [
    ("/assets/../server/app.py", None), ("/api/./health", None), ("/assets/../../etc/passwd", None),
    ("/assets/x", b"/assets/%2e%2e/server/app.py"), ("/assets/x", b"/assets/%252e%252e/server/app.py"),
    ("/assets/x", b"/assets/..%2fserver%2fapp.py"), ("/assets\\..\\server", None), ("/api/he\x00alth", None)])
def test_dot_segments_are_refused(client, path, raw_path):
    status, headers, body = asgi_call(client.app, path, raw_path=raw_path)
    assert status == 400
    assert json.loads(body) == {"detail": "invalid path: '.' and '..' segments are not allowed"}
    assert headers["x-content-type-options"] == "nosniff"


def test_paths_with_dots_inside_segments_pass(client):
    assert asgi_call(client.app, "/api/models/m_..x")[0] == 404
    assert asgi_call(client.app, "/api/health")[0] == 200


# ------------------------------------------------------------------------------------------- size limit
def test_declared_large_bodies_are_refused(make_client):
    c = make_client(max_upload_mb=1)
    response = c.post("/api/models", headers=HEADERS, data={"input_shape": "1,3,8,8"},
                      files={"weights": ("big.pt", b"0" * (2 * 2 ** 20))})
    assert response.status_code == 413
    assert response.json() == {"detail": "the request is larger than the upload limit of 1 MB"}
    assert c.get("/api/models").json() == [] and c.get("/api/jobs").json() == []


def test_streamed_bodies_are_counted(make_client):
    c = make_client(max_upload_mb=1)

    def chunks():
        for _ in range(3):
            yield b" " * 2 ** 20

    response = c.post("/api/evaluate", headers={**HEADERS, "content-type": "application/json"}, content=chunks())
    assert response.status_code == 413
    assert response.json() == {"detail": "the request is larger than the upload limit of 1 MB"}


def test_the_legacy_evaluate_keeps_its_error_shape(make_client):
    c = make_client(max_upload_mb=1)
    files = {"model_file_0": ("big.pt", b"0" * (2 * 2 ** 20))}
    config = {"config": json.dumps({"workloads": [{"name": "w"}], "architectures": [{"preset": "VPU"}]})}
    response = c.post("/api/evaluate", headers=HEADERS, data=config, files=files)
    assert response.status_code == 413
    assert response.json() == {"error": "the request is larger than the upload limit of 1 MB"}
    refused = c.post("/api/evaluate", data=config, files={"model_file_0": ("w.pt", b"w")})
    assert refused.status_code == 403 and set(refused.json()) == {"error"}


def test_bodies_under_the_limit_pass(make_client):
    c = make_client(max_upload_mb=1)
    assert c.post("/api/models/manual", json=MANUAL, headers=HEADERS).status_code == 201


# -------------------------------------------------------------------------------- AIrchitec's import
@pytest.fixture
def air(make_client):
    """A server with AIrchitec and a scenario 's1'."""
    c = make_client(airchitec=True)
    assert c.post("/airchitec/api/scenarios", json={"name": "s1"}, headers=HEADERS).status_code == 200
    return c


@pytest.fixture
def tiny_onnx(tmp_path) -> bytes:
    path = tmp_path / "tiny.onnx"
    write_tiny_onnx(path)
    return path.read_bytes()


def air_import(c, filename: str, content: bytes, **fields: str):
    data = {"scenario": "s1", "workload_id": "wl_imported", **fields}
    return c.post("/airchitec/api/workloads/import", headers=HEADERS, data=data, files={"file": (filename, content)})


def data_dir_of(c) -> Path:
    return Path(c.get("/api/info").json()["data_dir"])


@needs_airchitec
def test_the_import_route_is_veloarchs(air):
    paths = air.get("/api/openapi.json").json()["paths"]
    assert "post" in paths["/airchitec/api/workloads/import"]
    assert "/api/workloads/import" not in air.get("/airchitec/openapi.json").json()["paths"]


@needs_airchitec
def test_upload_file_names_never_become_paths(air, tiny_onnx, tmp_path):
    outside = tmp_path / "planted.onnx"
    response = air_import(air, str(outside), tiny_onnx)              # an absolute file name
    assert response.status_code == 200, response.text
    assert response.json()["workload"] == "wl_imported"
    assert not outside.exists()
    for name in ("../../planted.json", "..\\..\\planted.json", "/etc/planted.json"):
        refused = air_import(air, name, b"{not json")
        assert refused.status_code == 422
    script = tmp_path / "planted.py"                                  # refused suffix: AIrchitec wrote it anyway
    assert air_import(air, str(script), b"print('planted')").status_code == 422
    planted = [p for p in tmp_path.rglob("planted*")] + [p for p in Path("/etc").glob("planted*")]
    assert planted == []
    assert not any((data_dir_of(air) / "tmp").iterdir())


@needs_airchitec
def test_the_import_writes_into_the_scenario_with_airchitecs_answer(air, tiny_onnx):
    response = air_import(air, "net.onnx", tiny_onnx, rate="25", precision="int8")
    assert response.status_code == 200
    body = response.json()
    assert body["workload"] == "wl_imported"
    assert set(body["report"]) == {"layers", "skipped", "unsupported", "warnings", "batch_source"}
    assert body["report"]["layers"] == 1
    workload = air.get("/airchitec/api/workloads/wl_imported?scenario=s1").json()["workload"]
    assert workload["rate"]["value"] == 25
    assert workload["name"] == "net" and "ONNX model net.onnx" in workload["provenance"]["ref"]
    exported = json.dumps(workload).encode()
    again = air_import(air, "doc.json", exported, workload_id="wl_copy")
    assert again.status_code == 200 and set(again.json()["report"]) == {"layers", "notes"}
    assert air.get("/airchitec/api/workloads/wl_copy?scenario=s1").status_code == 200


@needs_airchitec
@pytest.mark.parametrize("filename, fields, status, message", [
    ("net.onnx", {"scenario": "base"}, 422, "never into the base data"),
    ("net.onnx", {"scenario": "nope"}, 404, "no scenario 'nope'"),
    ("net.onnx", {"scenario": "bad name!"}, 404, "no scenario 'bad name!'"),
    ("net.onnx", {"workload_id": "../escape"}, 422, "is not an id"),
    ("net.py", {}, 422, "give an .onnx model or an AIrchitec workload .json"),
    ("net.onnx", {"dims": "[1, 2]"}, 422, "dims must be a JSON object"),
])
def test_the_import_checks_come_first(air, tiny_onnx, filename, fields, status, message):
    response = air_import(air, filename, tiny_onnx, **fields)
    assert response.status_code == status and message in response.json()["detail"]
    assert "wl_imported" not in {w["id"] for w in air.get("/airchitec/api/workloads?scenario=s1").json()}


@needs_airchitec
def test_a_corrupt_onnx_is_a_plain_422(air):
    response = air_import(air, "net.onnx", b"\x00\x01 not a protobuf")
    assert response.status_code == 422 and "error id" in response.json()["detail"]


# ------------------------------------------------------------------------- AIrchitec's revert and restore
@needs_airchitec
@pytest.mark.parametrize("action, body", [
    ("revert", {"kind": "../../../../canary", "id": "victim"}),
    ("revert", {"kind": "workload", "id": "../../../../canary/victim"}),
    ("revert", {"kind": "workload", "id": "/abs/victim"}),
    ("restore", {"kind": "uc_profile", "id": "../../scenario"}),
    ("restore", {"kind": "../docs", "id": "x"}),
    ("revert", ["kind", "id"]),
])
def test_revert_and_restore_refuse_path_traversal(air, action, body):
    canary = data_dir_of(air) / "canary" / "victim.json"
    canary.parent.mkdir()
    canary.write_text("{}")
    scenario_file = data_dir_of(air) / "airchitec" / "scenarios" / "s1" / "scenario.json"
    response = air.post(f"/airchitec/api/scenarios/s1/{action}", json=body, headers=HEADERS)
    assert response.status_code == 400
    assert re.match(r"'(kind|id)' must|the request body must", response.json()["detail"])
    assert canary.is_file() and scenario_file.is_file()


@needs_airchitec
def test_revert_with_a_broken_body_is_refused(air):
    response = air.post("/airchitec/api/scenarios/s1/revert", content=b"{oops",
                        headers={**HEADERS, "content-type": "application/json"})
    assert response.status_code == 400


@needs_airchitec
def test_valid_revert_and_restore_reach_airchitec(air):
    revert = air.post("/airchitec/api/scenarios/s1/revert", json={"kind": "workload", "id": "wl_nothing"},
                      headers=HEADERS)
    assert revert.status_code == 422 and revert.json()["detail"] == "workload wl_nothing is not changed in 's1'"
    restore = air.post("/airchitec/api/scenarios/s1/restore", json={"kind": "workload", "id": "wl_nothing"},
                       headers=HEADERS)
    assert restore.status_code == 422 and "neither in the trash nor hidden" in restore.json()["detail"]


@needs_airchitec
def test_airchitec_errors_show_only_an_error_id(air, caplog):
    response = air.get("/airchitec/api/runs/bad%20name/UC_X/report")        # AIrchitec raises: an internal error
    assert response.status_code == 500
    assert ERROR_ID.fullmatch(response.json()["detail"]) and "Traceback" not in response.text
    error_id = re.search(r"id ([0-9A-F]{6})", response.json()["detail"]).group(1)
    assert caplog.text.count(error_id) == 1                                   # logged once, with its traceback
