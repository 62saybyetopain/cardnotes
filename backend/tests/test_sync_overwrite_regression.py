from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings


def _assert_temp_paths(tmp_path: Path, settings: Settings) -> None:
    root = tmp_path.resolve()
    data_dir = settings.data_dir.resolve()
    db_path = settings.db_path.resolve()
    assert data_dir == root or root in data_dir.parents, f"寫入目錄未落於臨時目錄內: {data_dir}"
    assert root in db_path.parents, f"資料庫路徑未落於臨時目錄內: {db_path}"


def test_sync_overwrite_preserves_and_invalidates_file_bindings(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    code_file = (tmp_path / "sample.py").resolve()
    assert tmp_path.resolve() in code_file.parents, f"測試檔案路徑未落於臨時目錄內: {code_file}"
    code_file.write_text("x = 1\n", encoding="utf-8")

    created = client.post("/api/cards", json={"title": "sample.py", "body": "```python:sample.py\nx = 1\n```"})
    assert created.status_code == 201, f"建卡失敗: {created.status_code} {created.text}"
    card = created.json()

    bound = client.patch(
        f"/api/cards/{card['id']}",
        json={"file_path": str(code_file), "expected_updated_at": card["updated_at"]},
    )
    assert bound.status_code == 200, f"綁定檔案失敗: {bound.status_code} {bound.text}"
    card = bound.json()

    synced = client.post(
        f"/api/cards/{card['id']}/file/write",
        json={"expected_updated_at": card["updated_at"], "force": True},
    )
    assert synced.status_code == 200, f"建立同步基準失敗: {synced.status_code} {synced.text}"
    before = client.get(f"/api/cards/{card['id']}").json()
    assert before["file_hash"] and before["file_mtime"] is not None, f"寫入前缺少同步基準: {before}"

    pkg = client.get("/api/sync/export").json()
    same_res = client.post("/api/sync/overwrite", json=pkg)
    assert same_res.status_code == 200, (
        f"有本機檔案綁定時覆蓋還原失敗（預期 200，實得 {same_res.status_code}）: {same_res.text}"
    )
    after_same = client.get(f"/api/cards/{card['id']}").json()
    assert after_same["file_path"] == before["file_path"], f"同內文還原後遺失 file_path: {after_same}"
    assert after_same["file_hash"] == before["file_hash"], f"同內文還原應保留 file_hash: {after_same}"
    assert after_same["file_mtime"] == before["file_mtime"], f"同內文還原應保留 file_mtime: {after_same}"

    for c in pkg["cards"]:
        if c["id"] == card["id"]:
            c["body"] = "```python:sample.py\nx = 2\n```"
    diff_res = client.post("/api/sync/overwrite", json=pkg)
    assert diff_res.status_code == 200, (
        f"異動內文覆蓋還原失敗（預期 200，實得 {diff_res.status_code}）: {diff_res.text}"
    )
    after_diff = client.get(f"/api/cards/{card['id']}").json()
    assert after_diff["file_path"] == before["file_path"], f"異動內文還原後遺失 file_path: {after_diff}"
    assert after_diff["file_hash"] is None, f"異動內文還原未清空 file_hash: {after_diff}"
    assert after_diff["file_mtime"] is None, f"異動內文還原未清空 file_mtime: {after_diff}"


def test_sync_overwrite_restores_package_tombstones_and_filters_live(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    c_keep = client.post("/api/cards", json={"title": "keep", "body": "a"}).json()
    c_del = client.post("/api/cards", json={"title": "del", "body": "b"}).json()
    assert client.delete(f"/api/cards/{c_del['id']}").status_code == 200

    pkg = client.get("/api/sync/export").json()
    pkg["tombstones"].append(
        {"entity_type": "card", "entity_key": c_keep["id"], "deleted_at": "2026-01-01T00:00:00+00:00", "label_snapshot": "stale"}
    )
    res = client.post("/api/sync/overwrite", json=pkg)
    assert res.status_code == 200, f"覆蓋還原失敗: {res.status_code} {res.text}"
    keys = {(t["entity_type"], t["entity_key"]) for t in client.get("/api/sync/export").json()["tombstones"]}
    assert ("card", c_del["id"]) in keys, f"封包攜帶的已刪卡片墓碑還原後遺失，現有 keys={keys}"
    assert ("card", c_keep["id"]) not in keys, f"與存活卡片衝突的過時墓碑未被濾除，現有 keys={keys}"


def test_sync_overwrite_keeps_local_tombstones_when_omitted_and_filters_live(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    c_keep = client.post("/api/cards", json={"title": "keep", "body": "a"}).json()
    c_resurrect = client.post("/api/cards", json={"title": "resurrect", "body": "b"}).json()
    pkg_old = client.get("/api/sync/export").json()
    pkg_old.pop("tombstones", None)

    c_local_del = client.post("/api/cards", json={"title": "local-del", "body": "c"}).json()
    assert client.delete(f"/api/cards/{c_resurrect['id']}").status_code == 200
    assert client.delete(f"/api/cards/{c_local_del['id']}").status_code == 200

    res = client.post("/api/sync/overwrite", json=pkg_old)
    assert res.status_code == 200, f"舊封包覆蓋還原失敗: {res.status_code} {res.text}"
    keys = {(t["entity_type"], t["entity_key"]) for t in client.get("/api/sync/export").json()["tombstones"]}
    assert ("card", c_local_del["id"]) in keys, f"舊封包省略 tombstones 時本機既有墓碑遺失，現有 keys={keys}"
    assert ("card", c_resurrect["id"]) not in keys, f"復活卡片的舊墓碑未被濾除，現有 keys={keys}"
    assert ("card", c_keep["id"]) not in keys, f"存活卡片不應存在墓碑，現有 keys={keys}"