import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from app import activity
from app.activity import (
    ActivityEventType,
    ActivityOrigin,
    clean_len,
    compute_stock_snapshot,
    diff_chars,
    ensure_backfill,
    logical_day_tw,
    make_entity_key,
    midnight_day_tw,
    record_accum_edit,
    record_event,
    record_threshold_event,
    write_daily_snapshot,
)
from app.config import Settings
from app.db import open_conn


def _assert_temp_paths(tmp_path: Path, settings: Settings) -> None:
    root = tmp_path.resolve()
    db_path = settings.db_path.resolve()
    assert root in db_path.parents, f"資料庫路徑未落於臨時目錄內: {db_path}"


def test_diff_chars_and_threshold_crossing() -> None:
    assert clean_len("  a b \n c  ") == 3
    assert diff_chars("hello world", "hello there") == 5
    assert diff_chars("a" * 50, "b" * 50) == 50
    assert diff_chars("   \n\t ", "  ") == 0


def test_activity_events_dedup_accum_and_savepoint_isolation(tmp_path: Path, settings: Settings, client: TestClient) -> None:
    _assert_temp_paths(tmp_path, settings)
    conn = open_conn(settings.db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        # 1. 跨越門檻：未達 20 不觸發；跨越 20 觸發一次；後續再編輯不重複觸發 once
        assert not record_threshold_event(conn, ActivityEventType.CARD_CREATED, "card", "c1", "", "短文")
        assert record_threshold_event(conn, ActivityEventType.CARD_CREATED, "card", "c1", "短文", "x" * 20)
        assert not record_threshold_event(conn, ActivityEventType.CARD_CREATED, "card", "c1", "", "y" * 30)

        # 2. 編輯累計：12 + 10 >= 20 當日觸發一次，同日後續編輯不再新增事件
        assert not record_accum_edit(conn, ActivityEventType.CARD_EDITED, "card", "c2", 12)
        assert record_accum_edit(conn, ActivityEventType.CARD_EDITED, "card", "c2", 10)
        assert not record_accum_edit(conn, ActivityEventType.CARD_EDITED, "card", "c2", 40)

        # 3. SAVEPOINT 隔離：非法複合鍵拋錯時不影響同交易內既有資料
        conn.execute(
            "INSERT INTO cards (id, title, body, created_at, updated_at) VALUES ('c_ok', 't', 'b', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
        )
        try:
            make_entity_key("bad|id", "other")
            assert False, "含 '|' 應拋出 ValueError"
        except ValueError:
            pass

        # 模擬內部 SQLite 約束失敗（重複 id）被 SAVEPOINT 隔離而不毀損主交易
        conn.execute(
            """INSERT INTO activity_events (id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id)
               VALUES ('dup_id', '2026-01-01', '2026-01-01T00:00:00Z', 'link_created', 'once', 'link', 'a|b|延伸')"""
        )
        # 透過 monkeypatch new_id 強制撞主鍵，驗證 SAVEPOINT 回滾並保留 c_ok
        orig_new_id = activity.new_id
        activity.new_id = lambda: "dup_id"
        try:
            ok = record_event(conn, ActivityEventType.LINK_CREATED, "link", "c|d|延伸")
            assert ok is False
        finally:
            activity.new_id = orig_new_id

        conn.execute("COMMIT")
        assert conn.execute("SELECT 1 FROM cards WHERE id = 'c_ok'").fetchone() is not None
    finally:
        conn.close()


def test_logical_day_0400_cutoff_dedup_and_same_day_suppression(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    # 台灣時間 2026-05-10 23:30 (UTC 15:30) 與 2026-05-11 01:30 (UTC 17:30) 皆屬邏輯日 2026-05-10
    ts_night = "2026-05-10T15:30:00+00:00"
    ts_late = "2026-05-10T17:30:00+00:00"
    assert midnight_day_tw(ts_night) == "2026-05-10"
    assert midnight_day_tw(ts_late) == "2026-05-11"
    assert logical_day_tw(ts_night) == "2026-05-10"
    assert logical_day_tw(ts_late) == "2026-05-10"

    conn = open_conn(settings.db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        # 23:30 建卡 c_new；01:30 編輯 c_new（應被同邏輯日抑制）與編輯 c_old（跨午夜同邏輯日應去重為 1 筆）
        record_event(conn, ActivityEventType.CARD_CREATED, "card", "c_new", occurred_at=ts_night)
        record_event(conn, ActivityEventType.CARD_EDITED, "card", "c_new", occurred_at=ts_late)
        record_event(conn, ActivityEventType.CARD_EDITED, "card", "c_old", occurred_at=ts_night)
        record_event(conn, ActivityEventType.CARD_EDITED, "card", "c_old", occurred_at=ts_late)
        # code_sync 預設不計入
        record_event(
            conn, ActivityEventType.CARD_EDITED, "card", "c_code", origin=ActivityOrigin.CODE_SYNC, occurred_at=ts_night
        )
        conn.execute("COMMIT")
    finally:
        conn.close()

    res = client.get("/api/activity/summary?days=1825")
    assert res.status_code == 200, res.text
    days_map = {d["day"]: d for d in res.json()["days"]}
    assert "2026-05-10" in days_map, f"邏輯日 2026-05-10 遺失: {days_map.keys()}"
    assert "2026-05-11" not in days_map, "凌晨 01:30 不應切到 2026-05-11"
    d10 = days_map["2026-05-10"]
    ev_pairs = [(e["event_type"], e["entity_id"]) for e in d10["events"]]
    assert ("card_created", "c_new") in ev_pairs
    assert ("card_edited", "c_new") not in ev_pairs, "同邏輯日新建卡的 card_edited 必須被抑制"
    assert ev_pairs.count(("card_edited", "c_old")) == 1, "跨午夜同邏輯日的同卡編輯必須去重為 1 筆"
    assert ("card_edited", "c_code") not in ev_pairs, "預設不應包含 code_sync 事件"

    res_with_code = client.get("/api/activity/summary?days=1825&include_code_sync=true")
    d10_code = {d["day"]: d for d in res_with_code.json()["days"]}["2026-05-10"]
    assert ("card_edited", "c_code") in [(e["event_type"], e["entity_id"]) for e in d10_code["events"]]


def test_backfill_idempotency_snapshots_and_sync_overwrite(
    tmp_path: Path, settings: Settings, client: TestClient
) -> None:
    _assert_temp_paths(tmp_path, settings)
    conn = open_conn(settings.db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM activity_meta WHERE key = 'backfill_v1_done'")
        conn.execute(
            """INSERT INTO cards (id, title, body, card_type, curation_status, created_at, updated_at)
               VALUES ('bf_c1', '舊卡', ?, 'concept', 'curated', '2026-02-01T08:00:00+00:00', '2026-02-01T08:00:00+00:00')""",
            ("充足內文" * 10,),
        )
        first = ensure_backfill(conn)
        second = ensure_backfill(conn)
        assert first["ran"] is True and first["inserted"] >= 1
        assert second["ran"] is False and second["inserted"] == 0
        # 既有已整理卡片不應回填 card_curated
        curated_cnt = conn.execute(
            "SELECT COUNT(*) FROM activity_events WHERE event_type = 'card_curated'"
        ).fetchone()[0]
        assert curated_cnt == 0, "curated 無可信躍遷時間戳，絕不可回填"

        # 過往快照凍結、今日快照可覆寫
        stock = compute_stock_snapshot(conn)
        assert write_daily_snapshot(conn, stock, target_day="2020-01-01", captured_at="2026-05-10T08:00:00+00:00") is True
        assert write_daily_snapshot(conn, {**stock, "total_cards": 999}, target_day="2020-01-01", captured_at="2026-05-10T08:00:00+00:00") is False
        frozen_val = conn.execute("SELECT total_cards FROM daily_snapshots WHERE day = '2020-01-01'").fetchone()[0]
        assert frozen_val == stock["total_cards"], "過往日期的 daily_snapshots 必須凍結不可覆寫"
        conn.execute("COMMIT")
    finally:
        conn.close()

    # SyncPackage 匯出與覆蓋還原（含缺席保留本機契約）
    pkg = client.get("/api/sync/export").json()
    assert any(e["entity_id"] == "bf_c1" for e in pkg["activity_events"])

    pkg_no_act = {**pkg}
    pkg_no_act.pop("activity_events", None)
    assert client.post("/api/sync/overwrite", json=pkg_no_act).status_code == 200
    pkg_after_keep = client.get("/api/sync/export").json()
    assert any(e["entity_id"] == "bf_c1" for e in pkg_after_keep["activity_events"]), "封包缺席 activity_events 時必須保留本機事件"

    pkg_empty_act = {**pkg, "activity_events": []}
    assert client.post("/api/sync/overwrite", json=pkg_empty_act).status_code == 200
    pkg_after_clear = client.get("/api/sync/export").json()
    assert pkg_after_clear["activity_events"] == [], "封包明確帶 [] 時應清空 activity_events"