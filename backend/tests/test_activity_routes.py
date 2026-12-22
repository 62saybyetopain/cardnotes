from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings


def _assert_temp_paths(tmp_path: Path, settings: Settings) -> None:
    root = tmp_path.resolve()
    assert root in settings.db_path.resolve().parents, f"資料庫未落於臨時目錄: {settings.db_path}"


def test_routes_capture_user_vs_code_sync_and_flashback(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    # 1. 一般使用者建立卡片（滿 20 字）並建立語意連結
    c1 = client.post(
        "/api/cards",
        json={"title": "第一張測試卡", "body": "這是一段超過二十個字元的完整測試內容用來觸發建立事件"},
    )
    assert c1.status_code == 201, c1.text
    id1 = c1.json()["id"]

    c2 = client.post(
        "/api/cards",
        json={"title": "第二張測試卡", "body": "另一段超過二十個字元的完整測試內容用來建立第二張卡片"},
    )
    assert c2.status_code == 201, c2.text
    id2 = c2.json()["id"]

    lk = client.put(
        "/api/links",
        json={"source_id": id1, "target_id": id2, "relation_type": "延伸", "reason": "兩者概念直接銜接"},
    )
    assert lk.status_code == 200, lk.text

    # 2. 模擬 code_sync 寫入另一張卡片：預設 summary 應排除，開啟 include_code_sync 才出現
    c_sync = client.post(
        "/api/cards",
        headers={"X-Activity-Origin": "code_sync"},
        json={"title": "代碼同步卡", "body": "由本機檔案同步寫入的一段超過二十個字元的測試內容"},
    )
    assert c_sync.status_code == 201, c_sync.text
    sync_id = c_sync.json()["id"]

    s_default = client.get("/api/activity/summary?days=30").json()
    default_ids = {e["entity_id"] for d in s_default["days"] for e in d["events"]}
    assert id1 in default_ids and id2 in default_ids
    assert sync_id not in default_ids

    s_with_code = client.get("/api/activity/summary?days=30&include_code_sync=true").json()
    code_ids = {e["entity_id"] for d in s_with_code["days"] for e in d["events"]}
    assert sync_id in code_ids

    # 3. 非法 X-Activity-Origin 必須回 422 暴露錯誤
    bad = client.post("/api/cards", headers={"X-Activity-Origin": "backfill"}, json={"title": "x"})
    assert bad.status_code == 422

    # 4. 驗證 flashback 端點可正常回傳結構
    fb = client.get("/api/activity/flashback").json()
    assert "current_logical_day" in fb
    assert isinstance(fb["on_this_day"], list)
    assert isinstance(fb["revisit_cards"], list)


def test_literature_and_note_promote_events(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    lit = client.post(
        "/api/literature",
        json={"title": "Stecco 筋膜手冊", "body": "這是一段超過二十個字元的文獻原文摘錄內容供測試使用"},
    )
    assert lit.status_code == 201, lit.text
    lit_id = lit.json()["id"]
    u = lit.json()["updated_at"]

    patch_lit = client.patch(
        f"/api/literature/{lit_id}",
        json={"body": "這是一段超過二十個字元的文獻原文摘錄內容供測試使用，現在追加超過二十五個字元的臨床筆記補充說明", "expected_updated_at": u},
    )
    assert patch_lit.status_code == 200, patch_lit.text

    # 便利貼升級為卡片（X-Activity-Action: note_promote）即使未滿 20 字也應直接記為 card_created（via=note_promote）
    promoted = client.post(
        "/api/cards",
        headers={"X-Activity-Action": "note_promote"},
        json={"title": "靈感便利貼", "body": "短短一句話"},
    )
    assert promoted.status_code == 201, promoted.text
    pid = promoted.json()["id"]

    summary = client.get("/api/activity/summary?days=30").json()
    events = [e for d in summary["days"] for e in d["events"]]
    assert any(e["event_type"] == "literature_created" and e["entity_id"] == lit_id for e in events)
    assert any(e["event_type"] == "literature_edited" and e["entity_id"] == lit_id for e in events)
    assert any(
        e["event_type"] == "card_created"
        and e["entity_id"] == pid
        and e["meta"].get("via") == "note_promote"
        for e in events
    )


def test_sync_overwrite_preserves_or_restores_activity_events(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    c = client.post(
        "/api/cards",
        json={"title": "備份前卡片", "body": "這是一段超過二十個字元的完整內容用來產生行動軌跡事件"},
    ).json()
    cid = c["id"]

    exported = client.get("/api/sync/export").json()
    assert any(e["entity_id"] == cid for e in exported["activity_events"])

    # 模擬 iPad 差量／舊封包（activity_events 為 None）：覆蓋還原應保留本機既有事件
    ipad_pkg = {**exported, "activity_events": None}
    r1 = client.post("/api/sync/overwrite", json=ipad_pkg)
    assert r1.status_code == 200, r1.text
    s1 = client.get("/api/activity/summary?days=30").json()
    assert any(e["entity_id"] == cid for d in s1["days"] for e in d["events"])

    # 模擬完整電腦備份還原：應重建事件與索引，且不重複計算
    r2 = client.post("/api/sync/overwrite", json=exported)
    assert r2.status_code == 200, r2.text
    s2 = client.get("/api/activity/summary?days=30").json()
    matched = [e for d in s2["days"] for e in d["events"] if e["entity_id"] == cid and e["event_type"] == "card_created"]
    assert len(matched) == 1