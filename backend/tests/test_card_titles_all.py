# 提及偵測需要全部卡片標題；list_cards 上限 200 且沒有分頁，所以另開 /api/cards/titles/all。
# 這個測試要證明的是「超過 200 張時仍回全部」，這正是 list_cards 做不到的事。
LIST_CARDS_MAX = 200


def test_titles_all_returns_more_than_list_cards_limit(api, client):
    total = LIST_CARDS_MAX + 5
    created = {}
    for i in range(total):
        c = api.card(title=f"卡片{i}", body="內文不該出現在回應裡")
        created[c["id"]] = f"卡片{i}"

    # 對照組：list_cards 在上限就截斷，這是需要另開端點的原因
    capped = client.get("/api/cards", params={"limit": LIST_CARDS_MAX})
    assert capped.status_code == 200
    assert len(capped.json()["items"]) == LIST_CARDS_MAX

    r = client.get("/api/cards/titles/all")
    assert r.status_code == 200
    items = r.json()["items"]
    got = {i["id"]: i["title"] for i in items}
    assert len(got) == len(items)  # 沒有重複 id
    assert created.items() <= got.items()  # 每一張都在，連被 list_cards 截掉的也是
    assert all(set(i) == {"id", "title"} for i in items)  # 只回 id/title，不帶內文