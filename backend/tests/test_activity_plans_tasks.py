from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings


def _assert_temp_paths(tmp_path: Path, settings: Settings) -> None:
    root = tmp_path.resolve()
    assert root in settings.db_path.resolve().parents, f"資料庫未落於臨時目錄: {settings.db_path}"


def _event_types(client: TestClient) -> list[str]:
    res = client.get("/api/activity/summary?days=1825")
    assert res.status_code == 200, res.text
    return [e["event_type"] for d in res.json()["days"] for e in d["events"]]


def test_plan_and_task_validation_and_completion_events(tmp_path: Path, settings: Settings, client: TestClient) -> None:
    _assert_temp_paths(tmp_path, settings)
    assert client.post("/api/activity/plans", json={"title": "壞日期", "horizon": "short", "target_day": "2026-02-30"}).status_code == 422
    assert client.post("/api/activity/tasks", json={"title": "壞週次", "cadence": "week", "period_key": "2025-W53"}).status_code == 422

    plan = client.post("/api/activity/plans", json={"title": "完成統計系統", "horizon": "short", "target_day": "2026-12-31"})
    assert plan.status_code == 201, plan.text
    pid = plan.json()["id"]

    t_day = client.post("/api/activity/tasks", json={"title": "寫測試", "cadence": "day", "period_key": "2026-12-04", "plan_id": pid}).json()
    t_wk = client.post("/api/activity/tasks", json={"title": "週檢視", "cadence": "week", "period_key": "2026-W49", "plan_id": pid}).json()
    t_mo = client.post("/api/activity/tasks", json={"title": "月回顧", "cadence": "month", "period_key": "2026-12", "plan_id": pid}).json()
    assert t_wk["period_key"] == "2026-W49" and t_mo["period_key"] == "2026-12"

    # 勾選完成寫入 L2 task_completed 一次；取消再重勾不倒扣也不重複
    done = client.patch(f"/api/activity/tasks/{t_day['id']}", json={"status": "done"}).json()
    assert done["completed_at"] is not None
    reopen = client.patch(f"/api/activity/tasks/{t_day['id']}", json={"status": "todo"}).json()
    assert reopen["completed_at"] is None
    client.patch(f"/api/activity/tasks/{t_day['id']}", json={"status": "done"})
    assert _event_types(client).count("task_completed") == 1

    # 計畫標記達成寫入 L3 plan_completed 一次
    client.patch(f"/api/activity/plans/{pid}", json={"status": "completed"})
    client.patch(f"/api/activity/plans/{pid}", json={"status": "active"})
    client.patch(f"/api/activity/plans/{pid}", json={"status": "completed"})
    assert _event_types(client).count("plan_completed") == 1


def test_postpone_overdue_daily_query_and_plan_reset(tmp_path: Path, settings: Settings, client: TestClient) -> None:
    _assert_temp_paths(tmp_path, settings)
    plan = client.post("/api/activity/plans", json={"title": "閱讀解剖學", "horizon": "mid"}).json()
    pid = plan["id"]

    t_old = client.post("/api/activity/tasks", json={"title": "讀第1章", "cadence": "day", "period_key": "2020-01-01", "plan_id": pid}).json()
    t_done = client.post("/api/activity/tasks", json={"title": "讀序言", "cadence": "day", "period_key": "2020-01-01", "plan_id": pid}).json()
    client.patch(f"/api/activity/tasks/{t_done['id']}", json={"status": "done"})

    # 逾期未完會出現在 overdue_day_tasks，且延期後 original_period 不變、postpone_count + 1
    ws = client.get("/api/activity/plans").json()
    assert any(t["id"] == t_old["id"] for t in ws["overdue_day_tasks"])
    moved = client.patch(f"/api/activity/tasks/{t_old['id']}", json={"period_key": "2020-01-05"}).json()
    assert moved["original_period"] == "2020-01-01" and moved["postpone_count"] == 1
    # 提前不增加 postpone_count
    earlier = client.patch(f"/api/activity/tasks/{t_old['id']}", json={"period_key": "2020-01-03"}).json()
    assert earlier["postpone_count"] == 1

    # DailyReview 查詢：只回傳指定日期非 dropped 任務
    day_items = client.get("/api/activity/tasks?day=2020-01-03").json()["items"]
    assert [i["id"] for i in day_items] == [t_old["id"]]

    # 封存並重設為新計畫（帶走未完 todo；舊計畫保留 1 done + 1 dropped，不漏出逾期鬼任務）
    reset_res = client.post(f"/api/activity/plans/{pid}/reset", json={"carry_over_todos": True})
    assert reset_res.status_code == 200, reset_res.text
    body = reset_res.json()
    assert body["archived_plan"]["status"] == "archived"
    assert body["archived_plan"]["done_count"] == 1 and body["archived_plan"]["dropped_count"] == 1
    assert body["new_plan"]["status"] == "active" and body["new_plan"]["todo_count"] == 1
    assert body["carried_count"] == 1
    # 重複重設已封存計畫必須大聲報錯
    assert client.post(f"/api/activity/plans/{pid}/reset", json={"carry_over_todos": False}).status_code == 409

    # 整體重設：封存全部進行中計畫、未完標 dropped，但不抹除歷史 task_completed 事件
    all_res = client.post("/api/activity/plans/reset-all")
    assert all_res.status_code == 200
    assert all_res.json()["archived_plans"] == 1 and all_res.json()["dropped_tasks"] == 1
    assert _event_types(client).count("task_completed") == 1