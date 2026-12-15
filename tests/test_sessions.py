"""Private temporary workspaces, the lock on the sensitive parts, and partner IPs kept out of AIrchitec."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server_fixtures import HEADERS, make_client, needs_airchitec  # noqa: F401
from veloarch.config import Settings
from veloarch.server.app import create_server
from veloarch.server.sessions import COOKIE, WORKSPACE_HEADER

PASSWORD = "correct horse"


@pytest.fixture
def server(tmp_path):
    def make(**changes) -> tuple[object, Path]:
        values = {"data_dir": tmp_path / "data", "sessions": True, "lock_password": PASSWORD,
                  "allowed_hosts": "testserver", **changes}
        return create_server(Settings(**values)), values["data_dir"]
    return make


def token(response) -> str:
    return response.headers[WORKSPACE_HEADER]


def test_every_visitor_gets_a_private_workspace(server):
    app, _ = server()
    with TestClient(app) as a, TestClient(app) as b:
        assert COOKIE in a.get("/").headers["set-cookie"]
        ra, rb = a.get("/api/session"), b.get("/api/session")
        assert ra.json()["workspace"] == "private" and token(ra) != token(rb)
        r = a.post("/api/models/manual", headers=HEADERS, json={"name": "mine", "operations": 1e9, "memory_bytes": 1e6})
        assert r.status_code == 201, r.text
        assert [m["name"] for m in a.get("/api/models").json()] == ["mine"]
        assert b.get("/api/models").json() == []
        assert token(a.get("/api/models")) == token(ra)       # the same workspace on every request


def test_a_reload_keeps_the_workspace_and_start_over_deletes_it(server):
    app, data = server()
    with TestClient(app) as a:
        a.get("/")
        first = token(a.get("/api/session"))
        assert "set-cookie" not in a.get("/").headers          # a reload of a live workspace keeps it
        assert len(list((data / "workspaces").iterdir())) == 1
        assert a.post("/api/session/reset").status_code == 403  # the CSRF header is needed
        assert a.post("/api/session/reset", headers=HEADERS).json() == {"reset": True}
        assert list((data / "workspaces").iterdir()) == []
        assert token(a.get("/api/session")) != first


def test_forged_cookies_and_restarts_never_reach_old_data(server):
    app, data = server()
    with TestClient(app) as a:
        a.get("/api/session")
        cookie = a.cookies[COOKIE]
    assert not (data / "workspaces").exists()                  # stopping the server deletes every workspace
    app2, _ = server()
    with TestClient(app2, cookies={COOKIE: cookie}) as c:       # a cookie from before the restart
        r = c.get("/api/session")
        assert r.status_code == 200 and f"{COOKIE}={cookie}" not in r.headers["set-cookie"]
    with TestClient(app2, cookies={COOKIE: "x" * 22 + "." + "0" * 32}) as c:
        r = c.get("/api/session")
        assert r.status_code == 200 and r.headers["set-cookie"].startswith(f"{COOKIE}=")


def test_idle_workspaces_are_swept(server):
    app, data = server()
    workspaces = app.app.app.app.app.workspaces             # SecurityHeaders > ErrorShield > TrustedHost > PathGuard
    with TestClient(app) as a:
        a.get("/api/session")
        workspaces.idle_s = 0
        workspaces.sweep()
        assert list((data / "workspaces").iterdir()) == []


def test_unlock_needs_the_password_and_stays_in_its_workspace(server):
    app, _ = server()
    with TestClient(app) as a, TestClient(app) as b:
        assert a.get("/api/session").json()["unlocked"] is False
        upload = {"name": "w.pth", "size": 10}
        assert a.post("/api/uploads", headers=HEADERS, json=upload).status_code == 403
        assert a.post("/api/models", headers=HEADERS, files={"weights": ("w.pth", b"x")}).status_code == 403
        assert a.put("/api/settings", headers=HEADERS, json={"dse_profile": "test"}).status_code == 403
        assert a.post("/api/session/unlock", headers=HEADERS, json={"password": "nope"}).status_code == 403
        assert a.post("/api/session/unlock", headers=HEADERS, json={"password": PASSWORD}).json() == {"unlocked": True}
        assert a.post("/api/uploads", headers=HEADERS, json=upload).status_code == 201
        assert b.get("/api/session").json()["unlocked"] is False


def test_too_many_wrong_passwords_lock_the_workspace(server, monkeypatch):
    monkeypatch.setattr("veloarch.server.sessions.UNLOCK_FAILURE_DELAY_S", 0)
    app, _ = server()
    with TestClient(app) as a:
        for _ in range(5):
            assert a.post("/api/session/unlock", headers=HEADERS, json={"password": "x"}).status_code == 403
        assert a.post("/api/session/unlock", headers=HEADERS, json={"password": PASSWORD}).status_code == 429


def test_a_reachable_server_without_a_password_stays_locked(server):
    app, _ = server(lock_password=None)
    with TestClient(app) as a:
        info = a.get("/api/session").json()
        assert info["lock"] and not info["unlocked"] and not info["can_unlock"]


def test_a_local_server_without_a_password_is_open(make_client):
    c = make_client()
    info = c.get("/api/session").json()
    assert info == {**info, "workspace": "shared", "lock": False, "unlocked": True}
    assert c.post("/api/session/reset", headers=HEADERS).status_code == 409


@needs_airchitec
def test_partner_ips_are_gone(server):
    from veloarch.server.airchitec_bridge import partner_documents, partner_words
    app, data = server()
    with TestClient(app) as a:
        cards = a.get("/airchitec/api/cards").json()
        assert cards and {c["card_type"] for c in cards} == {"generic"}
        hidden = next(i for kind, i in partner_documents() if kind == "pe_card")
        assert a.get(f"/airchitec/api/cards/{hidden}").status_code == 404
        assert a.get("/api/ips").status_code == 404
        assert a.get("/airchitec/api/runs/base").json() == []    # AIrchitec's own CLI results are never shown
        words = partner_words()
        for card in cards:                                   # no sentence of a generic card names a partner IP
            text = a.get(f"/airchitec/api/cards/{card['id']}").text
            assert not words.search(text), (card["id"], words.search(text).group(0))
        register = a.get("/airchitec/api/assumptions").json()
        assert register and not words.search(json.dumps(register, ensure_ascii=False))
    public = data / "shared" / "airchitec-data"
    assert not (public / "inventory").exists()


@needs_airchitec
def test_partner_ips_can_be_turned_back_on(server):
    app, _ = server(partner_ips=True)
    with TestClient(app) as a:
        assert "partner" in {c["card_type"] for c in a.get("/airchitec/api/cards").json()}
        assert a.get("/api/session").json()["partner_ips_in_explorations"] is True


def test_the_page_and_health_need_no_workspace(server):
    app, data = server()
    with TestClient(app) as a:
        assert a.get("/api/health").json()["status"] == "ok"
        assert a.get("/").status_code == 200
        assert list((data / "workspaces").iterdir()) == []
