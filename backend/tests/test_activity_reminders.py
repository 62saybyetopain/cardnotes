from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import activity
from app.config import Settings
from app.db import init_db
from app.errors import AppError
from app.main import create_app

TW = timezone(timedelta(hours=8))


def _iso_tw(y: int, mo: int, d: int, h: int, mi: int = 0) -> str:
    return datetime(y, mo, d, h, mi, tzinfo=TW).astimezone(timezone.utc).isoformat(timespec="microseconds")


@pytest.fixture
def env(tmp_path, monkeypatch):
    db_path = tmp_path / "reminders_test.db"
    assert db_path.resolve().is_relative_to(tmp_path.resolve()), f"寫入路徑未隔離於暫存目錄：{db_path}"
    init_db(db_path)
    init_db(db_path)
    now_box = [_iso_tw(2026, 12, 20, 10, 0)]
    monkeypatch.setattr(activity, "utc_now", lambda: now_box[0])
    app = FastAPI()
    app.state.settings = SimpleNamespace(db_path=db_path)
    app.include_router(activity.router)
    return TestClient(app), now_box


def _due_keys(client: TestClient) -> dict[tuple[str, str], dict]:
    res = client.get("/api/activity/reminders/due")
    assert res.status_code == 200, f"查詢到期提醒失敗：{res.text}"
    return {(it["kind"], it["id"]): it for it in res.json()["items"]}


def test_task_reminder_due_ack_snooze_and_tz_guard(env):
    client, now_box = env
    with pytest.raises(AppError):
        client.post("/api/activity/tasks", json={"title": "缺時區", "period_key": "2026-12-20", "remind_at": "2026-12-20T09:00:00"})
    past = client.post("/api/activity/tasks", json={"title": "已過期", "period_key": "2026-12-20", "remind_at": "2026-12-20T09:00:00+08:00"}).json()
    future = client.post("/api/activity/tasks", json={"title": "未來", "period_key": "2026-12-20", "remind_at": "2026-12-20T11:00:00+08:00"}).json()
    due = _due_keys(client)
    assert ("task", past["id"]) in due and ("task", future["id"]) not in due, f"補彈篩選錯誤：{list(due)}"
    assert client.patch(f"/api/activity/tasks/{past['id']}", json={"remind_acked": True}).status_code == 200
    assert client.patch(f"/api/activity/tasks/{past['id']}", json={"remind_acked": True}).status_code == 200
    assert ("task", past["id"]) not in _due_keys(client), f"確認後仍重複到期：{past['id']}"
    snoozed = client.patch(f"/api/activity/tasks/{past['id']}", json={"remind_at": "2026-12-20T10:30:00+08:00"}).json()
    assert snoozed["postpone_count"] == 0 and snoozed["remind_acked_at"] is None, f"稍後提醒誤改延期數或未清確認：{snoozed}"
    assert ("task", past["id"]) not in _due_keys(client), "稍後提醒尚未到點卻提早觸發"
    now_box[0] = _iso_tw(2026, 12, 20, 10, 30)
    assert ("task", past["id"]) in _due_keys(client), "稍後提醒到點未補彈"
    assert client.patch(f"/api/activity/tasks/{past['id']}", json={"status": "done"}).status_code == 200
    assert ("task", past["id"]) not in _due_keys(client), "已完成任務仍殘留於到期提醒"


def test_task_reschedule_shifts_reminder_and_clears_ack(env):
    client, _ = env
    day_t = client.post("/api/activity/tasks", json={"title": "日任務", "cadence": "day", "period_key": "2026-12-20", "remind_at": "2026-12-20T20:00:00+08:00"}).json()
    client.patch(f"/api/activity/tasks/{day_t['id']}", json={"remind_acked": True})
    moved_day = client.patch(f"/api/activity/tasks/{day_t['id']}", json={"period_key": "2026-12-22"}).json()
    assert moved_day["remind_at"] == _iso_tw(2026, 12, 22, 20, 0) and moved_day["remind_acked_at"] is None, f"日任務改期平移錯誤：{moved_day}"
    wk_t = client.post("/api/activity/tasks", json={"title": "週任務", "cadence": "week", "period_key": "2026-W51", "remind_at": "2026-12-16T14:00:00+08:00"}).json()
    moved_wk = client.patch(f"/api/activity/tasks/{wk_t['id']}", json={"period_key": "2026-W52"}).json()
    assert moved_wk["remind_at"] == _iso_tw(2026, 12, 23, 14, 0), f"週任務改期平移錯誤：{moved_wk}"
    mo_t = client.post("/api/activity/tasks", json={"title": "月任務", "cadence": "month", "period_key": "2026-01", "remind_at": "2026-01-31T09:30:00+08:00"}).json()
    moved_mo = client.patch(f"/api/activity/tasks/{mo_t['id']}", json={"period_key": "2026-02"}).json()
    assert moved_mo["remind_at"] == _iso_tw(2026, 2, 28, 9, 30), f"月任務月底夾緊平移錯誤：{moved_mo}"


def test_routine_cutoff_0400_snooze_ack_and_plan_reset(env):
    client, now_box = env
    plan = client.post("/api/activity/plans", json={"title": "中期計畫", "horizon": "mid"}).json()
    assert client.post("/api/activity/routines", json={"plan_id": plan["id"], "title": "壞格式", "remind_time": "25:99"}).status_code == 422
    rt = client.post("/api/activity/routines", json={"plan_id": plan["id"], "title": "伸展", "remind_time": "01:30"}).json()
    now_box[0] = _iso_tw(2026, 12, 20, 23, 0)
    assert ("routine", rt["id"]) not in _due_keys(client), "01:30 提醒在 23:00 誤觸發"
    now_box[0] = _iso_tw(2026, 12, 21, 2, 0)
    due = _due_keys(client)
    assert ("routine", rt["id"]) in due and due[("routine", rt["id"])]["period_key"] == "2026-12-20", f"04:00 換日邏輯錯誤：{due}"
    assert client.patch(f"/api/activity/routines/{rt['id']}", json={"remind_snooze_until": "2026-12-21T02:30:00+08:00"}).status_code == 200
    assert ("routine", rt["id"]) not in _due_keys(client), "維持項延後期間仍觸發"
    now_box[0] = _iso_tw(2026, 12, 21, 2, 35)
    assert ("routine", rt["id"]) in _due_keys(client), "維持項延後到點未重彈"
    assert client.patch(f"/api/activity/routines/{rt['id']}", json={"remind_acked_day": "2026-12-20"}).status_code == 200
    assert ("routine", rt["id"]) not in _due_keys(client), "維持項當日確認後仍重彈"
    now_box[0] = _iso_tw(2026, 12, 22, 2, 0)
    assert ("routine", rt["id"]) in _due_keys(client), "維持項隔日未重新觸發"
    assert client.post(f"/api/activity/routines/{rt['id']}/toggle", json={"day": "2026-12-21", "done": True}).status_code == 200
    assert ("routine", rt["id"]) not in _due_keys(client), "維持項今日打卡完成後仍觸發提醒"
    t = client.post("/api/activity/tasks", json={"title": "隨計畫重設", "plan_id": plan["id"], "period_key": "2026-12-20", "remind_at": "2026-12-20T09:00:00+08:00"}).json()
    client.patch(f"/api/activity/tasks/{t['id']}", json={"remind_acked": True})
    reset = client.post(f"/api/activity/plans/{plan['id']}/reset", json={"carry_over_todos": True}).json()
    assert reset["carried_count"] == 1 and reset["carried_routines"] == 1, f"重設計畫未帶走項目：{reset}"
    due_after = _due_keys(client)
    assert ("task", t["id"]) not in due_after and ("routine", rt["id"]) not in due_after, "舊計畫封存後仍殘留到期提醒"
    assert any(k[0] == "task" and v["title"] == "隨計畫重設" for k, v in due_after.items()), "重設帶走的任務遺失提醒或未清確認"
    assert any(k[0] == "routine" and v["remind_time"] == "01:30" for k, v in due_after.items()), "重設帶走的維持項遺失提醒"


@pytest.fixture
def full_app_client(tmp_path):
    settings = Settings(data_dir=tmp_path / "data", frontend_dist=None)
    assert settings.db_path.resolve().is_relative_to(tmp_path.resolve()), f"db_path 未隔離於暫存目錄：{settings.db_path}"
    assert settings.media_dir.resolve().is_relative_to(tmp_path.resolve()), f"media_dir 未隔離於暫存目錄：{settings.media_dir}"
    return TestClient(create_app(settings))


def _assert_422_error(res) -> dict:
    assert res.status_code == 422, f"預期 422，實際 {res.status_code}：{res.text}"
    body = res.json()
    assert "detail" not in body, f"不應回傳 FastAPI 預設 detail 鍵：{body}"
    err = body.get("error")
    assert isinstance(err, dict), f"回應缺少 error 物件：{body}"
    assert err.get("code") == "VALIDATION_ERROR" and isinstance(err["code"], str), f"錯誤碼不符契約：{err}"
    assert isinstance(err.get("message"), str) and err["message"].strip(), f"錯誤訊息不可為空：{err}"
    assert isinstance(err.get("details"), dict), f"details 必須為 dict：{err}"
    return err


def test_main_app_error_handler_serializes_422_json(full_app_client):
    ok = full_app_client.post("/api/activity/tasks", json={"title": "合法提醒", "period_key": "2026-12-20", "remind_at": "2026-12-20T09:00:00+08:00"})
    assert ok.status_code == 201, f"合法對照組應回 201：{ok.text}"
    for bad_remind in ("2026-12-20T09:00:00", "not-a-time"):
        res = full_app_client.post("/api/activity/tasks", json={"title": "非法提醒", "period_key": "2026-12-20", "remind_at": bad_remind})
        err = _assert_422_error(res)
        assert "errors" not in err["details"], f"業務層 AppError 不應落入 _validation_error 形狀：{err}"


def test_main_validation_error_handler_serializes_422_json(full_app_client):
    plan = full_app_client.post("/api/activity/plans", json={"title": "中期計畫", "horizon": "mid"})
    assert plan.status_code == 201, f"建立中期計畫失敗：{plan.text}"
    pid = plan.json()["id"]
    ok = full_app_client.post("/api/activity/routines", json={"plan_id": pid, "title": "合法維持", "remind_time": "09:30"})
    assert ok.status_code == 201, f"合法維持項對照組應回 201：{ok.text}"
    res = full_app_client.post("/api/activity/routines", json={"plan_id": pid, "title": "壞格式", "remind_time": "25:99"})
    err = _assert_422_error(res)
    errs = err["details"].get("errors")
    assert isinstance(errs, list) and any("remind_time" in item.get("loc", []) for item in errs), f"未見 remind_time 驗證錯誤：{err}"


def test_main_malformed_json_serializes_422_json(full_app_client):
    res = full_app_client.post("/api/activity/tasks", content="{bad", headers={"Content-Type": "application/json"})
    err = _assert_422_error(res)
    errs = err["details"].get("errors")
    assert isinstance(errs, list) and len(errs) >= 1, f"畸形 JSON 應由 _validation_error 回傳 errors 清單：{err}"