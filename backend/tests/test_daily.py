from datetime import datetime, timedelta

DAY = "2026-10-29"


def _stream(client):
    return client.post("/api/daily/streams", json={"day": DAY}).json()


def _post(client, s, action, **body):
    return client.post(f"/api/daily/streams/{s['id']}/{action}", json={"expected_updated_at": s["updated_at"], **body})


def _done(client, title="T"):
    s = _stream(client)
    s = client.patch(f"/api/daily/streams/{s['id']}", json={"title": title, "expected_updated_at": s["updated_at"]}).json()
    s = _post(client, s, "unlock", recall_text="blind").json()
    return _post(client, s, "finish", review_text="fix").json()


def _get(client, sid):
    return next(i for i in client.get(f"/api/daily/streams?day={DAY}").json()["items"] if i["id"] == sid)


def test_recall_frozen_after_unlock(client):
    s = _post(client, _stream(client), "unlock", recall_text="blind").json()
    r = client.patch(f"/api/daily/streams/{s['id']}", json={"recall_text": "after peek", "expected_updated_at": s["updated_at"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "INVALID_STATE"
    assert _get(client, s["id"])["recall_text"] == "blind"  # 凍結的是解鎖當下送出的那份


def test_bind_and_review_need_the_right_stage(client):
    s = _stream(client)
    card = client.post("/api/cards", json={"title": "c"}).json()
    assert client.put(f"/api/daily/streams/{s['id']}/cards/{card['id']}").status_code == 409  # 盲寫中不可綁
    r = client.patch(f"/api/daily/streams/{s['id']}", json={"review_text": "x", "expected_updated_at": s["updated_at"]})
    assert r.status_code == 409  # 階段 2 還不存在


def test_convert_is_idempotent_and_stamps_source(client):
    s = _done(client, "肩胛力偶")
    first = _post(client, s, "convert").json()
    again = _post(client, s, "convert")  # 帶舊版本號重送
    assert again.status_code == 200 and again.json()["converted_card_id"] == first["converted_card_id"]
    card = client.get(f"/api/cards/{first['converted_card_id']}").json()
    assert card["sources"] == [f"今日總結 {DAY}｜肩胛力偶"] and "憑記憶提取" in card["body"]
    assert card["links"] == []  # 不替人決定關係語意
    r = client.patch(f"/api/daily/streams/{s['id']}", json={"title": "x", "expected_updated_at": first["updated_at"]})
    assert r.status_code == 409  # 轉換後唯讀


def test_overwrite_roundtrip_and_package_without_daily(client):
    s = _done(client)
    card = client.post("/api/cards", json={"title": "bound"}).json()
    client.put(f"/api/daily/streams/{s['id']}/cards/{card['id']}")
    s = _post(client, _get(client, s["id"]), "convert").json()
    before = _get(client, s["id"])
    pkg = client.get("/api/sync/export").json()
    assert client.post("/api/sync/overwrite", json=pkg).status_code == 200
    assert _get(client, s["id"]) == before  # 含綁定與 converted_card_id
    for k in ("daily_streams", "daily_stream_cards"):
        pkg.pop(k)  # 模擬 iPad 封包／舊備份
    r = client.post("/api/sync/overwrite", json=pkg)
    assert r.status_code == 200 and r.json()["daily_pruned"] == {"bindings": 0, "converted_refs": 0}
    assert _get(client, s["id"]) == before  # 沒帶日誌＝保留，而不是清空


def test_changes_new_vs_updated(client):
    c = client.post("/api/cards", json={"title": "t"}).json()
    created = datetime.fromisoformat(c["created_at"])
    hour = timedelta(hours=1)

    def kinds(lo, hi):
        r = client.get("/api/daily/changes", params={"from": lo.isoformat(), "to": hi.isoformat()}).json()
        return {i["id"]: i["kind"] for i in r["items"]}

    assert kinds(created - hour, created + hour)[c["id"]] == "new"
    after = created + timedelta(milliseconds=1)
    client.patch(f"/api/cards/{c['id']}", json={"title": "t2", "expected_updated_at": c["updated_at"]})
    assert kinds(after, after + hour)[c["id"]] == "updated"
    assert client.get("/api/daily/changes", params={"from": "2026-10-29T00:00:00", "to": "2026-10-30T00:00:00"}).status_code == 422