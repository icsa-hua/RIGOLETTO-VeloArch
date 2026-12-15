"""Chunked uploads: large files go up in pieces (hosts such as Cloud Run refuse bodies over 32 MB)."""
from __future__ import annotations

import hashlib
from pathlib import Path

from server_fixtures import HEADERS, make_client, runner, wait_job  # noqa: F401


def _stage(c, name: str, data: bytes, chunk: int = 7) -> str:
    start = c.post("/api/uploads", headers=HEADERS, json={"name": name, "size": len(data)})
    assert start.status_code == 201, start.text
    upload_id = start.json()["id"]
    for offset in range(0, len(data), chunk):
        r = c.put(f"/api/uploads/{upload_id}?offset={offset}", headers=HEADERS, content=data[offset:offset + chunk])
        assert r.status_code == 200, r.text
        assert r.json()["received"] == min(offset + chunk, len(data))
    return upload_id


def test_a_staged_upload_becomes_the_model_weights(make_client, runner):
    c = make_client(runner=runner)
    data = b"placeholder weights, sent in several chunks"
    weights_id = _stage(c, "C:\\models\\big.pth", data)
    code_id = _stage(c, "net.py", b"class Net: pass\n")
    r = c.post("/api/models", headers=HEADERS,
               data={"input_shape": "1,3,8,8", "weights_upload": weights_id, "code_upload": code_id})
    assert r.status_code == 202, r.text
    model = wait_job(c, r.json()["id"])["result"]["model"]
    assert model["name"] == "big"
    assert model["source"]["weights"] == {"name": "big.pth", "sha256": hashlib.sha256(data).hexdigest(),
                                          "size": len(data)}
    assert model["source"]["code"]["name"] == "net.py"
    assert Path(runner.tasks[0]["weights"]).read_bytes() == data
    # the staged files are consumed
    again = c.post("/api/models", headers=HEADERS, data={"input_shape": "1,3,8,8", "weights_upload": weights_id})
    assert again.status_code == 422 and "expired or is unknown" in again.json()["detail"]


def test_chunks_must_arrive_in_order_and_complete(make_client, runner):
    c = make_client(runner=runner)
    upload_id = c.post("/api/uploads", headers=HEADERS, json={"name": "m.pt", "size": 10}).json()["id"]
    assert c.put(f"/api/uploads/{upload_id}?offset=5", headers=HEADERS, content=b"abc").status_code == 409
    assert c.put(f"/api/uploads/{upload_id}?offset=0", headers=HEADERS, content=b"x" * 11).status_code == 422
    assert c.put(f"/api/uploads/{upload_id}?offset=0", headers=HEADERS, content=b"abcde").status_code == 200
    incomplete = c.post("/api/models", headers=HEADERS, data={"input_shape": "1,3,8,8", "weights_upload": upload_id})
    assert incomplete.status_code == 422 and "incomplete" in incomplete.json()["detail"]


def test_upload_ids_and_sizes_are_checked(make_client, runner):
    c = make_client(runner=runner)
    assert c.put("/api/uploads/../../etc?offset=0", headers=HEADERS, content=b"x").status_code in (400, 404)
    assert c.put("/api/uploads/u_0000?offset=0", headers=HEADERS, content=b"x").status_code == 404
    huge = c.post("/api/uploads", headers=HEADERS, json={"name": "m.pt", "size": 10 ** 13})
    assert huge.status_code == 413
    no_csrf = c.post("/api/uploads", json={"name": "m.pt", "size": 3})
    assert no_csrf.status_code == 403


def test_install_dir_replaces_a_folder_across_file_systems(tmp_path, monkeypatch):
    """Packages are staged on scratch disk and installed into the data folder, which may be another file system
    (Cloud Run: /tmp vs a Cloud Storage mount) where os.replace fails with EXDEV."""
    import os as _os

    from veloarch.server import store as store_module

    real_replace = _os.replace

    def replace(src, dst):
        if Path(src).parent.parent == tmp_path / "scratch":       # simulate a different device for scratch → data
            raise OSError(18, "Invalid cross-device link")
        return real_replace(src, dst)

    monkeypatch.setattr(store_module.os, "replace", replace)
    final = tmp_path / "data" / "pkg"
    for content in (b"first", b"second"):
        staging = tmp_path / "scratch" / "job" / "pkg"
        staging.mkdir(parents=True)
        (staging / "model.onnx").write_bytes(content)
        store_module.install_dir(staging, final)
        assert (final / "model.onnx").read_bytes() == content and not staging.exists()
    assert [p.name for p in final.parent.iterdir()] == ["pkg"]
