from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings


def _assert_temp_paths(tmp_path: Path, settings: Settings) -> None:
    root = tmp_path.resolve()
    assert root in settings.db_path.resolve().parents, f"資料庫未落於臨時目錄: {settings.db_path}"


def test_routine_creation_horizon_guard_and_toggle(tmp_path: Path, settings: Settings, client: TestClient) -> None:
    _assert_temp_paths(tmp_path, settings)
    short_p = client.post("/api/activity/plans", json={"title": "短期收口", "horizon": "short"}).json()
    mid_p = client.post("/api/activity/plans", json={"title": "中期能力培養", "horizon": "mid"}).json()

    # 短期計畫不可建立每日維持項
    assert client.post("/api/activity/routines", json={"plan_id": short_p["id"], "title": "每日練習"}).status_code == 422

    r = client.post("/api/activity/routines", json={"plan_id": mid_p["id"], "title": "每日盲寫 10 分鐘"})
    assert r.status_code == 201, r.text
    rid = r.json()["id"]

    # 打卡計入 L1 routine_completed（daily 去重）；取消勾選刪打卡紀錄但不倒扣事件
    ws = client.get("/api/activity/plans").json()
    today = ws["current_logical_day"]
    t1 = client.post(f"/api/activity/routines/{rid}/toggle", json={"day": today, "done": True}).json()
    assert t1["done_today"] is True and t1["week_done_days"] == 1
    t2 = client.post(f"/api/activity/routines/{rid}/toggle", json={"day": today, "done": False}).json()
    assert t2["done_today"] is False and t2["week_done_days"] == 0
    client.post(f"/api/activity/routines/{rid}/toggle", json={"day": today, "done": True})

    summary = client.get("/api/activity/summary?days=30").json()
    routine_evs = [e for d in summary["days"] for e in d["events"] if e["event_type"] == "routine_completed"]
    assert len(routine_evs) == 1 and routine_evs[0]["level"] == 1

    # 歷史日期未建立前不顯示，但有打卡紀錄或當日已建立則顯示
    past = client.get("/api/activity/tasks?day=2020-01-01").json()
    assert past["routines"] == []
    cur = client.get(f"/api/activity/tasks?day={today}").json()
    assert [x["id"] for x in cur["routines"]] == [rid]


def test_routine_plan_reset_and_archive_cascade(tmp_path: Path, settings: Settings, client: TestClient) -> None:
    _assert_temp_paths(tmp_path, settings)
    long_p = client.post("/api/activity/plans", json={"title": "長期英文聽說", "horizon": "long"}).json()
    client.post("/api/activity/routines", json={"plan_id": long_p["id"], "title": "跟讀 15 分鐘"})

    # 封存並重設（帶走未完待辦與啟用中維持項）
    res = client.post(f"/api/activity/plans/{long_p['id']}/reset", json={"carry_over_todos": True})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["carried_routines"] == 1

    ws = client.get("/api/activity/plans").json()
    old_r = [r for r in ws["routines"] if r["plan_id"] == long_p["id"]]
    new_r = [r for r in ws["routines"] if r["plan_id"] == body["new_plan"]["id"]]
    assert len(old_r) == 1 and old_r[0]["archived_at"] is not None
    assert len(new_r) == 1 and new_r[0]["archived_at"] is None

    # 計畫標記達成時自動停用旗下維持項
    client.patch(f"/api/activity/plans/{body['new_plan']['id']}", json={"status": "completed"})
    ws2 = client.get("/api/activity/plans").json()
    after_r = [r for r in ws2["routines"] if r["plan_id"] == body["new_plan"]["id"]]
    assert after_r[0]["archived_at"] is not None