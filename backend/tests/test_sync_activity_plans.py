from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

FOUR_KEYS = ("activity_plans", "activity_tasks", "activity_routines", "activity_routine_logs")


@pytest.fixture
def client(tmp_path):
    data_dir = tmp_path / "data"
    settings = Settings(data_dir=data_dir, frontend_dist=None)
    assert settings.db_path.resolve().is_relative_to(tmp_path.resolve()), f"db_path 未隔離於暫存目錄：{settings.db_path}"
    assert settings.media_dir.resolve().is_relative_to(tmp_path.resolve()), f"media_dir 未隔離於暫存目錄：{settings.media_dir}"
    return TestClient(create_app(settings))


def _assert_422_error(res) -> dict:
    assert res.status_code == 422, f"預期 422，實際 {res.status_code}：{res.text}"
    body = res.json()
    assert "detail" not in body, f"回應不應含 FastAPI 預設 detail 鍵：{body}"
    err = body.get("error")
    assert isinstance(err, dict), f"回應缺少 error 物件：{body}"
    assert err.get("code") == "VALIDATION_ERROR" and isinstance(err["code"], str), f"錯誤碼不符契約：{err}"
    assert isinstance(err.get("message"), str) and err["message"].strip(), f"錯誤訊息不可為空：{err}"
    assert isinstance(err.get("details"), dict), f"details 必須為 dict：{err}"
    return err


def _seed(client: TestClient) -> dict:
    cur_logical = client.get("/api/activity/reminders/due").json()["current_logical_day"]
    yesterday = (date.fromisoformat(cur_logical) - timedelta(days=1)).isoformat()
    now_utc = datetime.now(timezone.utc)
    past_iso = (now_utc - timedelta(days=1)).isoformat(timespec="microseconds")
    future_iso = (now_utc + timedelta(days=1)).isoformat(timespec="microseconds")

    plan = client.post("/api/activity/plans", json={"title": "中期備份計畫", "horizon": "mid", "target_day": cur_logical})
    assert plan.status_code == 201, f"建立計畫失敗：{plan.text}"
    plan = plan.json()

    t_due = client.post("/api/activity/tasks", json={"title": "必到期任務", "plan_id": plan["id"], "cadence": "day", "period_key": cur_logical, "remind_at": past_iso})
    assert t_due.status_code == 201, f"建立必到期任務失敗：{t_due.text}"
    t_due = t_due.json()

    t_acked = client.post("/api/activity/tasks", json={"title": "已確認任務", "plan_id": plan["id"], "cadence": "day", "period_key": cur_logical, "remind_at": past_iso}).json()
    t_acked = client.patch(f"/api/activity/tasks/{t_acked['id']}", json={"remind_acked": True}).json()
    assert t_acked["remind_acked_at"] is not None, f"確認任務未寫入 remind_acked_at：{t_acked}"

    rt_due = client.post("/api/activity/routines", json={"plan_id": plan["id"], "title": "必到期維持", "remind_time": "04:00"}).json()
    rt_snoozed = client.post("/api/activity/routines", json={"plan_id": plan["id"], "title": "延後維持", "remind_time": "04:00"}).json()
    assert client.post(f"/api/activity/routines/{rt_snoozed['id']}/toggle", json={"day": yesterday, "done": True}).status_code == 200
    rt_snoozed = client.patch(
        f"/api/activity/routines/{rt_snoozed['id']}",
        json={"remind_acked_day": cur_logical, "remind_snooze_until": future_iso},
    ).json()
    assert rt_snoozed["remind_acked_day"] == cur_logical and rt_snoozed["remind_snooze_until"] is not None, f"維持項提醒欄未同時寫入：{rt_snoozed}"
    return {"plan": plan, "t_due": t_due, "t_acked": t_acked, "rt_due": rt_due, "rt_snoozed": rt_snoozed, "cur_logical": cur_logical, "yesterday": yesterday}


def _sample_activity_block(cur_logical: str, yesterday: str) -> dict:
    now_iso = datetime.now(timezone.utc).isoformat(timespec="microseconds")
    return {
        "activity_plans": [{"id": "p-1", "title": "測試計畫", "horizon": "mid", "status": "active", "target_day": cur_logical, "created_at": now_iso, "closed_at": None}],
        "activity_tasks": [{"id": "t-1", "plan_id": "p-1", "title": "測試任務", "cadence": "day", "period_key": cur_logical, "original_period": cur_logical, "postpone_count": 0, "status": "todo", "created_at": now_iso, "completed_at": None, "remind_at": now_iso, "remind_acked_at": None}],
        "activity_routines": [{"id": "r-1", "plan_id": "p-1", "title": "測試維持", "created_at": now_iso, "archived_at": None, "remind_time": "04:00", "remind_acked_day": None, "remind_snooze_until": None}],
        "activity_routine_logs": [{"routine_id": "r-1", "day": yesterday, "completed_at": now_iso}],
    }


def test_sync_export_includes_activity_tables_and_reminders(client):
    s = _seed(client)
    pkg = client.get("/api/sync/export").json()
    for key in FOUR_KEYS:
        assert key in pkg and isinstance(pkg[key], list), f"sync/export 缺少欄位 {key}：{list(pkg)}"

    plans = {p["id"]: p for p in sorted(pkg["activity_plans"], key=lambda x: x["id"])}
    tasks = {t["id"]: t for t in sorted(pkg["activity_tasks"], key=lambda x: x["id"])}
    routines = {r["id"]: r for r in sorted(pkg["activity_routines"], key=lambda x: x["id"])}
    logs = {(l["routine_id"], l["day"]): l for l in sorted(pkg["activity_routine_logs"], key=lambda x: (x["routine_id"], x["day"]))}

    assert plans[s["plan"]["id"]]["title"] == s["plan"]["title"] and plans[s["plan"]["id"]]["horizon"] == "mid"
    assert tasks[s["t_due"]["id"]]["remind_at"] == s["t_due"]["remind_at"] and tasks[s["t_due"]["id"]]["remind_acked_at"] is None
    assert tasks[s["t_acked"]["id"]]["remind_at"] == s["t_acked"]["remind_at"] and tasks[s["t_acked"]["id"]]["remind_acked_at"] == s["t_acked"]["remind_acked_at"]
    assert routines[s["rt_due"]["id"]]["remind_time"] == "04:00" and routines[s["rt_due"]["id"]]["remind_acked_day"] is None and routines[s["rt_due"]["id"]]["remind_snooze_until"] is None
    assert routines[s["rt_snoozed"]["id"]]["remind_time"] == "04:00"
    assert routines[s["rt_snoozed"]["id"]]["remind_acked_day"] == s["cur_logical"]
    assert routines[s["rt_snoozed"]["id"]]["remind_snooze_until"] == s["rt_snoozed"]["remind_snooze_until"]
    assert (s["rt_snoozed"]["id"], s["yesterday"]) in logs and logs[(s["rt_snoozed"]["id"], s["yesterday"])]["completed_at"]


def test_sync_overwrite_restores_plans_relations_and_due_reminders(client):
    s = _seed(client)
    pkg = client.get("/api/sync/export").json()
    due_before = {(it["kind"], it["id"]) for it in client.get("/api/activity/reminders/due").json()["items"]}
    assert ("task", s["t_due"]["id"]) in due_before and ("routine", s["rt_due"]["id"]) in due_before
    assert ("task", s["t_acked"]["id"]) not in due_before and ("routine", s["rt_snoozed"]["id"]) not in due_before

    assert client.delete(f"/api/activity/plans/{s['plan']['id']}").status_code == 200
    assert client.delete(f"/api/activity/tasks/{s['t_due']['id']}").status_code == 200
    assert client.delete(f"/api/activity/tasks/{s['t_acked']['id']}").status_code == 200
    dummy = client.post("/api/activity/plans", json={"title": "待覆蓋計畫", "horizon": "short"}).json()

    res = client.post("/api/sync/overwrite", json=pkg)
    assert res.status_code == 200, f"覆蓋還原失敗：{res.text}"

    after = client.get("/api/activity/plans").json()
    plan_ids = {p["id"] for p in after["plans"]}
    assert s["plan"]["id"] in plan_ids and dummy["id"] not in plan_ids, f"覆蓋還原未恢復原計畫或殘留舊計畫：{plan_ids}"
    tasks_by_id = {t["id"]: t for t in after["tasks"]}
    assert tasks_by_id[s["t_due"]["id"]]["plan_id"] == s["plan"]["id"] and tasks_by_id[s["t_due"]["id"]]["plan_title"] == s["plan"]["title"]
    assert tasks_by_id[s["t_acked"]["id"]]["remind_acked_at"] == s["t_acked"]["remind_acked_at"]
    routines_by_id = {r["id"]: r for r in after["routines"]}
    assert routines_by_id[s["rt_snoozed"]["id"]]["plan_id"] == s["plan"]["id"]
    assert routines_by_id[s["rt_snoozed"]["id"]]["remind_snooze_until"] == s["rt_snoozed"]["remind_snooze_until"]

    due_after = {(it["kind"], it["id"]) for it in client.get("/api/activity/reminders/due").json()["items"]}
    assert due_after == due_before, f"還原後到期提醒集合不一致：before={due_before}, after={due_after}"
    pkg2 = client.get("/api/sync/export").json()
    assert sorted(pkg2["activity_routine_logs"], key=lambda x: (x["routine_id"], x["day"])) == sorted(pkg["activity_routine_logs"], key=lambda x: (x["routine_id"], x["day"]))


def test_sync_overwrite_none_preserves_and_empty_clears(client):
    s = _seed(client)
    pkg = client.get("/api/sync/export").json()
    legacy_pkg = {k: v for k, v in pkg.items() if k not in FOUR_KEYS}

    assert client.post("/api/sync/overwrite", json=legacy_pkg).status_code == 200
    preserved = client.get("/api/activity/plans").json()
    assert {p["id"] for p in preserved["plans"]} == {s["plan"]["id"]}, "舊封包（省略四欄）不應清空本機計畫"
    assert {t["id"] for t in preserved["tasks"]} == {s["t_due"]["id"], s["t_acked"]["id"]}, "舊封包不應清空本機任務"
    assert {r["id"] for r in preserved["routines"]} == {s["rt_due"]["id"], s["rt_snoozed"]["id"]}, "舊封包不應清空本機維持項"

    empty_pkg = {**legacy_pkg, **{k: [] for k in FOUR_KEYS}}
    assert client.post("/api/sync/overwrite", json=empty_pkg).status_code == 200
    cleared = client.get("/api/activity/plans").json()
    assert cleared["plans"] == [] and cleared["tasks"] == [] and cleared["routines"] == [], f"空清單封包應清空本機四表：{cleared}"
    assert client.get("/api/sync/export").json().get("activity_routine_logs") == [], "空清單封包應清空打卡紀錄"


def test_sync_overwrite_rejects_invalid_activity_payload_and_rolls_back(client):
    s = _seed(client)
    base = {k: v for k, v in client.get("/api/sync/export").json().items() if k not in FOUR_KEYS}
    valid = _sample_activity_block(s["cur_logical"], s["yesterday"])

    partial_err = _assert_422_error(client.post("/api/sync/overwrite", json={**base, "activity_plans": valid["activity_plans"]}))
    assert any(e.get("loc") == ["body"] for e in partial_err["details"].get("errors", [])), f"缺配對錯誤 loc 應為 ['body']：{partial_err}"

    bad_time = {**valid, "activity_routines": [{**valid["activity_routines"][0], "remind_time": "25:99"}]}
    time_err = _assert_422_error(client.post("/api/sync/overwrite", json={**base, **bad_time}))
    assert any(e.get("loc", [])[-1:] == ["remind_time"] for e in time_err["details"].get("errors", [])), f"非法 remind_time 未指向欄位：{time_err}"

    bad_remind_at = {**valid, "activity_tasks": [{**valid["activity_tasks"][0], "remind_at": "not-a-time"}]}
    at_err = _assert_422_error(client.post("/api/sync/overwrite", json={**base, **bad_remind_at}))
    assert any(e.get("loc", [])[-1:] == ["remind_at"] for e in at_err["details"].get("errors", [])), f"非法 remind_at 未指向欄位：{at_err}"

    dangling_fk = {**valid, "activity_tasks": [{**valid["activity_tasks"][0], "plan_id": "missing-plan-id"}]}
    fk_err = _assert_422_error(client.post("/api/sync/overwrite", json={**base, **dangling_fk}))
    assert "errors" not in fk_err["details"], f"外鍵失敗應由 _app_error 處理：{fk_err}"

    still = client.get("/api/activity/plans").json()
    assert {p["id"] for p in still["plans"]} == {s["plan"]["id"]}, "非法覆蓋後本機計畫不應被改動"
    assert {t["id"] for t in still["tasks"]} == {s["t_due"]["id"], s["t_acked"]["id"]}, "非法覆蓋後本機任務不應被改動"
    assert {r["id"] for r in still["routines"]} == {s["rt_due"]["id"], s["rt_snoozed"]["id"]}, "非法覆蓋後本機維持項不應被改動"