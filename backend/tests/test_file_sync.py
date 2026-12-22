def test_restore_only_touches_file_not_card_body(client, api, tmp_path):
    """為什麼重要：卡片沒有歷史；還原若連卡片一起蓋掉，已存入資料庫但尚未寫入檔案的最新內文會永久消失。"""
    target = tmp_path / "a.py"
    target.write_bytes(b"v0\n")  # 用 bytes：write_text 在 Windows 會把 \n 轉成 \r\n
    card = api.card("t", "```python:a.py\nv1\n```")
    card = client.patch(
        f"/api/cards/{card['id']}",
        json={"file_path": str(target), "expected_updated_at": card["updated_at"]},
    ).json()
    r = client.post(
        f"/api/cards/{card['id']}/file/write",
        json={"expected_updated_at": card["updated_at"], "force": True},
    )
    assert r.status_code == 200
    card = client.patch(
        f"/api/cards/{card['id']}",
        json={"body": "```python:a.py\nv2\n```", "expected_updated_at": card["updated_at"]},
    ).json()  # v2：已存入資料庫，尚未寫入檔案

    assert client.post(f"/api/cards/{card['id']}/file/restore").status_code == 200

    assert target.read_bytes() == b"v0\n"                      # 檔案回到寫入前
    after = client.get(f"/api/cards/{card['id']}").json()
    assert "v2" in after["body"]                                # 卡片內文沒被蓋掉
    assert after["updated_at"] == card["updated_at"]            # 版本號沒動，Editor 不會因此 409


def test_sync_save_file_uses_safe_path_rules(client, tmp_path):
    """為什麼重要：這支 API 會直接覆寫磁碟檔案；若繞過 resolve_safe_path，相對路徑會寫進伺服器工作目錄，缺少的資料夾會被悄悄建立。"""
    assert client.post("/api/sync/save-file", json={"target_path": "backup.json"}).status_code == 422

    missing = tmp_path / "no_such_dir" / "b.json"
    assert client.post("/api/sync/save-file", json={"target_path": str(missing)}).status_code == 422
    assert not missing.parent.exists()  # 沒有悄悄建立目錄

    ok = tmp_path / "b.json"
    assert client.post("/api/sync/save-file", json={"target_path": str(ok)}).status_code == 200
    assert ok.exists()


def test_rejects_foreign_host_header(client):
    """為什麼重要：API 能讀寫本機任意檔案；DNS rebinding 會讓攻擊者的網域帶著自己的 Host 打到 127.0.0.1，CORS 擋不住，只能靠 Host 檢查。"""
    assert client.get("/api/cards", headers={"host": "evil.example"}).status_code == 400
    assert client.get("/api/cards").status_code == 200