"""頭腦風暴分支格、視覺連線、匯流點分岔、刪除清理 trigger、草稿轉入與雙端差異合併測試。"""
import uuid

from app.db import init_db

NOW = "2026-12-28T00:00:00Z"


def _board(client, name="測試白板", kind="board"):
    r = client.post("/api/boards", json={"name": name, "kind": kind})
    assert r.status_code in (200, 201), r.text
    return r.json()


def _card(client, title="測試卡片"):
    r = client.post("/api/cards", json={"title": title, "body": "內容"})
    assert r.status_code in (200, 201), r.text
    return r.json()


def _sketch_node(client, board_id, text="想法", **kw):
    payload = {"text": text, "x": 100, "y": 100, **kw}
    r = client.post(f"/api/boards/{board_id}/sketch-nodes", json=payload)
    assert r.status_code in (200, 201), r.text
    return r.json()


def test_sketch_migration_idempotent(tmp_path):
    import sqlite3

    db_path = tmp_path / "sketch.db"
    init_db(db_path)
    init_db(db_path)
    conn = sqlite3.connect(db_path)
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(boards)").fetchall()}
        assert "kind" in cols
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        assert "board_sketch_nodes" in tables
        assert "board_sketch_edges" in tables
    finally:
        conn.close()


def test_sketch_crud_validation_and_branching(client):
    b = _board(client)
    c1 = _card(client, "卡1")
    c2 = _card(client, "卡2")
    client.post(f"/api/boards/{b['id']}/cards", json={"card_id": c1["id"], "x": 400, "y": 100})
    client.post(f"/api/boards/{b['id']}/cards", json={"card_id": c2["id"], "x": 400, "y": 300})
    g = client.post(
        f"/api/boards/{b['id']}/groups", json={"label": "群組", "x": 600, "y": 100, "w": 300, "h": 200, "color": "slate"}
    ).json()

    n1 = _sketch_node(client, b["id"], "核心", role="goal", color="blue")
    n2 = _sketch_node(client, b["id"], "延伸", role="action", style="minimal", x=320)

    # 非法端點：card<->card、group<->group、self-loop
    bad_cc = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "card", "source_id": c1["id"], "target_kind": "card", "target_id": c2["id"]},
    )
    assert bad_cc.status_code == 422

    bad_gg = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "group", "source_id": g["id"], "target_kind": "group", "target_id": g["id"]},
    )
    assert bad_gg.status_code == 422

    bad_self = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "sketch", "target_id": n1["id"]},
    )
    assert bad_self.status_code == 422

    # 合法端點：sketch<->sketch、sketch<->card、sketch<->group
    e1 = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "sketch", "target_id": n2["id"]},
    )
    assert e1.status_code in (200, 201), e1.text
    e1_data = e1.json()
    e_dup = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n2["id"], "target_kind": "sketch", "target_id": n1["id"]},
    )
    assert e_dup.status_code in (200, 201)
    assert e_dup.json()["id"] == e1_data["id"]

    ec = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "card", "target_id": c1["id"]},
    )
    assert ec.status_code in (200, 201)
    eg = client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n2["id"], "target_kind": "group", "target_id": g["id"]},
    )
    assert eg.status_code in (200, 201)

    # 方案 1A：匯流點分岔
    br = client.post(
        f"/api/boards/{b['id']}/sketch-edges/{e1_data['id']}/branch",
        json={"jx": 220, "jy": 130, "cx": 200, "cy": 240, "text": "旁支"},
    )
    assert br.status_code in (200, 201), br.text
    br_data = br.json()
    assert br_data["junction"]["role"] == "junction"
    assert br_data["child"]["text"] == "旁支"
    assert br_data["edge_updated"]["target_id"] == br_data["junction"]["id"]
    assert len(br_data["edges_created"]) == 2

    # 行動待辦勾選
    patched = client.patch(f"/api/boards/{b['id']}/sketch-nodes/{n2['id']}", json={"done": 1})
    assert patched.status_code == 200
    assert patched.json()["done"] == 1


def test_sketch_edge_cleanup_triggers_including_card_cascade(client, db):
    b = _board(client)
    c1 = _card(client, "即將被刪除")
    c2 = _card(client, "將移出白板")
    client.post(f"/api/boards/{b['id']}/cards", json={"card_id": c1["id"], "x": 300, "y": 100})
    client.post(f"/api/boards/{b['id']}/cards", json={"card_id": c2["id"], "x": 300, "y": 250})
    g = client.post(
        f"/api/boards/{b['id']}/groups", json={"label": "群", "x": 500, "y": 100, "w": 240, "h": 180, "color": "blue"}
    ).json()
    n1 = _sketch_node(client, b["id"], "N1")
    n2 = _sketch_node(client, b["id"], "N2")

    client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "card", "target_id": c1["id"]},
    )
    client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "card", "target_id": c2["id"]},
    )
    client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "group", "target_id": g["id"]},
    )
    client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "sketch", "target_id": n2["id"]},
    )

    assert len(client.get(f"/api/boards/{b['id']}").json()["sketch_edges"]) == 4

    # 直接刪卡片（ON DELETE CASCADE 不會觸發 board_cards trigger，靠 trg_cards_drop_sketch_edges 清除）
    assert client.delete(f"/api/cards/{c1['id']}").status_code in (200, 204)
    assert len(client.get(f"/api/boards/{b['id']}").json()["sketch_edges"]) == 3

    # 從白板移除卡片
    assert client.delete(f"/api/boards/{b['id']}/cards/{c2['id']}").status_code in (200, 204)
    assert len(client.get(f"/api/boards/{b['id']}").json()["sketch_edges"]) == 2

    # 刪除分組框
    assert client.delete(f"/api/boards/{b['id']}/groups/{g['id']}").status_code in (200, 204)
    assert len(client.get(f"/api/boards/{b['id']}").json()["sketch_edges"]) == 1

    # 刪除分支格
    assert client.delete(f"/api/boards/{b['id']}/sketch-nodes/{n2['id']}").status_code in (200, 204)
    assert len(client.get(f"/api/boards/{b['id']}").json()["sketch_edges"]) == 0


def test_sketch_batch_and_transfer_draft(client, db):
    draft = _board(client, "網頁草稿", kind="sketch")
    target = _board(client, "電腦正式白板", kind="board")
    c = _card(client, "目標已有卡片")
    client.post(f"/api/boards/{target['id']}/cards", json={"card_id": c["id"], "x": 100, "y": 100})

    batch = client.post(
        f"/api/boards/{draft['id']}/sketch-batch",
        json={
            "nodes": [
                {"temp_id": "a", "text": "主題", "role": "goal", "x": 100, "y": 100},
                {"temp_id": "b", "text": "子項", "role": "idea", "x": 320, "y": 100},
            ],
            "edges": [{"source_id": "a", "target_id": "b", "line_style": "smoothstep"}],
        },
    )
    assert batch.status_code in (200, 201), batch.text
    client.post(
        f"/api/boards/{draft['id']}/groups", json={"label": "草稿群組", "x": 80, "y": 60, "w": 480, "h": 200, "color": "green"}
    )
    client.post(f"/api/boards/{draft['id']}/notes", json={"x": 80, "y": 280, "w": 220, "h": 140})

    draft_nodes_before = client.get(f"/api/boards/{draft['id']}").json()["sketch_nodes"]
    draft_edges_before = client.get(f"/api/boards/{draft['id']}").json()["sketch_edges"]
    draft_groups_before = client.get(f"/api/boards/{draft['id']}").json()["groups"]
    draft_notes_before = client.get(f"/api/boards/{draft['id']}").json()["notes"]
    old_node_ids = {n["id"] for n in draft_nodes_before}
    old_edge_ids = {e["id"] for e in draft_edges_before}
    old_group_ids = {g["id"] for g in draft_groups_before}
    old_note_ids = {nt["id"] for nt in draft_notes_before}

    # 補一條 sketch -> group 連線，驗證 group 端點也會跟著重對應
    client.post(
        f"/api/boards/{draft['id']}/sketch-edges",
        json={
            "source_kind": "sketch",
            "source_id": draft_nodes_before[0]["id"],
            "target_kind": "group",
            "target_id": draft_groups_before[0]["id"],
        },
    )

    tr = client.post(
        f"/api/boards/{draft['id']}/transfer-sketch",
        json={"mode": "transfer", "target_board_id": target["id"], "delete_source": True},
    )
    assert tr.status_code == 200, tr.text
    data = tr.json()
    assert data["moved_nodes"] == 2
    assert data["moved_edges"] == 2
    assert data["moved_groups"] == 1
    assert data["moved_notes"] == 1
    assert data["source_deleted"] is True

    # 來源草稿被刪後有留 board tombstone
    tb = db.execute("SELECT * FROM sync_tombstones WHERE entity_type='board' AND entity_key=?", (draft["id"],)).fetchone()
    assert tb is not None

    tb_board = client.get(f"/api/boards/{target['id']}").json()
    assert len(tb_board["cards"]) == 1
    assert len(tb_board["sketch_nodes"]) == 2
    assert len(tb_board["sketch_edges"]) == 2
    assert len(tb_board["groups"]) == 1
    assert len(tb_board["notes"]) == 1
    assert all(sn["y"] > 100 for sn in tb_board["sketch_nodes"])

    # 所有搬移項目都已重配新 ID，且連線端點皆指向新 ID
    new_node_ids = {n["id"] for n in tb_board["sketch_nodes"]}
    new_edge_ids = {e["id"] for e in tb_board["sketch_edges"]}
    new_group_ids = {g["id"] for g in tb_board["groups"]}
    new_note_ids = {nt["id"] for nt in tb_board["notes"]}
    assert old_node_ids.isdisjoint(new_node_ids)
    assert old_edge_ids.isdisjoint(new_edge_ids)
    assert old_group_ids.isdisjoint(new_group_ids)
    assert old_note_ids.isdisjoint(new_note_ids)
    for e in tb_board["sketch_edges"]:
        if e["source_kind"] == "sketch":
            assert e["source_id"] in new_node_ids
        if e["target_kind"] == "sketch":
            assert e["target_id"] in new_node_ids
        if e["target_kind"] == "group":
            assert e["target_id"] in new_group_ids


def test_sketch_sync_diff_review_invariants(client):
    """審查回歸測試：不含 kind、偵測草稿改名、is_newer 用嚴格大於且僅分組框／便利貼變動時為 False。"""
    draft = _board(client, "原草稿名", kind="sketch")
    _sketch_node(client, draft["id"], "節點A")
    base_export = client.get("/api/sync/export").json()

    # 1. 電腦端升格為 board，內容不變 -> 與 iPad 舊 kind='sketch' 封包不產生幽靈差異
    assert (
        client.post(f"/api/boards/{draft['id']}/transfer-sketch", json={"mode": "promote"}).status_code == 200
    )
    diff_after_promote = client.post("/api/sync/diff", json=base_export)
    assert diff_after_promote.status_code == 200, diff_after_promote.text
    assert all(d["board_id"] != draft["id"] for d in diff_after_promote.json()["sketch_boards_updated"])

    # 2. 兩邊皆為 sketch 且僅改草稿名 -> 必須偵測到差異，且 is_newer 為 False（無節點／連線變動）
    draft2 = _board(client, "舊名稱", kind="sketch")
    _sketch_node(client, draft2["id"], "節點B")
    exp2 = client.get("/api/sync/export").json()
    for b in exp2["boards"]:
        if b["id"] == draft2["id"]:
            b["name"] = "新名稱"
    diff_rename = client.post("/api/sync/diff", json=exp2).json()["sketch_boards_updated"]
    hit_rename = next(d for d in diff_rename if d["board_id"] == draft2["id"])
    assert hit_rename["is_newer"] is False

    # 3. 僅分組框／便利貼變動（分支格與連線變動數皆為 0）-> is_newer 一律為 False
    exp3 = client.get("/api/sync/export").json()
    exp3["board_groups"].append(
        {"id": str(uuid.uuid4()), "board_id": draft2["id"], "label": "新框", "x": 0, "y": 0, "w": 200, "h": 150, "color": "blue"}
    )
    diff_group_only = client.post("/api/sync/diff", json=exp3).json()["sketch_boards_updated"]
    hit_group = next(d for d in diff_group_only if d["board_id"] == draft2["id"])
    assert hit_group["groups_changed"] == 1
    assert hit_group["nodes_added"] + hit_group["nodes_updated"] + hit_group["nodes_removed"] == 0
    assert hit_group["is_newer"] is False

    # 4. 節點內容不同但 updated_at 完全相等 -> _iso_gt 嚴格大於，is_newer 必須為 False
    exp4 = client.get("/api/sync/export").json()
    for sn in exp4["board_sketch_nodes"]:
        if sn["board_id"] == draft2["id"]:
            sn["text"] = "同時間戳修改"
    diff_same_ts = client.post("/api/sync/diff", json=exp4).json()["sketch_boards_updated"]
    hit_same = next(d for d in diff_same_ts if d["board_id"] == draft2["id"])
    assert hit_same["nodes_updated"] == 1
    assert hit_same["is_newer"] is False


def test_sketch_sync_export_overwrite_and_atomic_diff_apply(client):
    b = _board(client, "既有白板")
    c = _card(client, "正式卡片")
    client.post(f"/api/boards/{b['id']}/cards", json={"card_id": c["id"], "x": 100, "y": 100})
    n1 = _sketch_node(client, b["id"], "原節點")
    client.post(
        f"/api/boards/{b['id']}/sketch-edges",
        json={"source_kind": "sketch", "source_id": n1["id"], "target_kind": "card", "target_id": c["id"]},
    )

    exported = client.get("/api/sync/export").json()
    assert len(exported["board_sketch_nodes"]) == 1
    assert len(exported["board_sketch_edges"]) == 1

    # 驗證 _sketch_pair：只給一半欄位回 422
    bad_pkg = dict(exported)
    bad_pkg.pop("board_sketch_edges", None)
    assert client.post("/api/sync/overwrite", json=bad_pkg).status_code == 422

    # 舊封包省略兩個欄位：保留本機分支格與連線
    legacy_pkg = dict(exported)
    legacy_pkg.pop("board_sketch_nodes", None)
    legacy_pkg.pop("board_sketch_edges", None)
    ow_legacy = client.post("/api/sync/overwrite", json=legacy_pkg)
    assert ow_legacy.status_code == 200, ow_legacy.text
    after_legacy = client.get(f"/api/boards/{b['id']}").json()
    assert len(after_legacy["sketch_nodes"]) == 1
    assert len(after_legacy["sketch_edges"]) == 1

    # 明確傳空陣列：清空
    empty_pkg = dict(exported)
    empty_pkg["board_sketch_nodes"] = []
    empty_pkg["board_sketch_edges"] = []
    ow_empty = client.post("/api/sync/overwrite", json=empty_pkg)
    assert ow_empty.status_code == 200, ow_empty.text
    after_empty = client.get(f"/api/boards/{b['id']}").json()
    assert len(after_empty["sketch_nodes"]) == 0
    assert len(after_empty["sketch_edges"]) == 0

    # sync_diff + sync_apply：原子合併既有白板＋新草稿＋樂觀鎖檢查
    new_draft_id = str(uuid.uuid4())
    sn_new = {
        "id": str(uuid.uuid4()),
        "board_id": b["id"],
        "text": "網頁新增節點",
        "role": "idea",
        "style": "box",
        "color": "blue",
        "done": 0,
        "x": 200,
        "y": 200,
        "w": 180,
        "h": 56,
        "created_at": NOW,
        "updated_at": NOW,
    }
    se_dangling = {
        "id": str(uuid.uuid4()),
        "board_id": b["id"],
        "source_kind": "sketch",
        "source_id": sn_new["id"],
        "target_kind": "card",
        "target_id": str(uuid.uuid4()),  # 不在電腦白板上 → 應被跳過並計數
        "line_style": "smoothstep",
        "label": "",
        "created_at": NOW,
        "updated_at": NOW,
    }
    sn_draft = {
        "id": str(uuid.uuid4()),
        "board_id": new_draft_id,
        "text": "草稿主題",
        "role": "goal",
        "style": "box",
        "color": "green",
        "done": 0,
        "x": 50,
        "y": 50,
        "w": 180,
        "h": 56,
        "created_at": NOW,
        "updated_at": NOW,
    }
    incoming_pkg = {
        "exported_at": NOW,
        "source_device": "ipad",
        "is_partial": True,
        "cards": [],
        "tags": [],
        "card_tags": [],
        "links": [],
        "boards": [
            {"id": b["id"], "name": b["name"], "kind": "board"},
            {"id": new_draft_id, "name": "iPad 草稿", "kind": "sketch"},
        ],
        "board_cards": [],
        "board_groups": [],
        "board_notes": [],
        "board_sketch_nodes": [sn_new, sn_draft],
        "board_sketch_edges": [se_dangling],
        "sketch_board_ids": [b["id"], new_draft_id],
    }

    diff_r = client.post("/api/sync/diff", json=incoming_pkg)
    assert diff_r.status_code == 200, diff_r.text
    diffs = {d["board_id"]: d for d in diff_r.json()["sketch_boards_updated"]}
    assert b["id"] in diffs and not diffs[b["id"]]["is_new_board"]
    assert new_draft_id in diffs and diffs[new_draft_id]["is_new_board"]

    # 樂觀鎖失敗（錯誤版本簽章）
    stale_r = client.post(
        "/api/sync/apply",
        json={
            "sketch_board_ids_to_apply": [b["id"]],
            "sketch_expected_versions": {b["id"]: "bad-version"},
            "package": incoming_pkg,
        },
    )
    assert stale_r.status_code == 409

    # 正確版本簽章套用
    apply_r = client.post(
        "/api/sync/apply",
        json={
            "sketch_board_ids_to_apply": [b["id"], new_draft_id],
            "sketch_expected_versions": {
                b["id"]: diffs[b["id"]]["old_version"],
                new_draft_id: diffs[new_draft_id]["old_version"],
            },
            "package": incoming_pkg,
        },
    )
    assert apply_r.status_code == 200, apply_r.text
    applied = apply_r.json()["applied"]
    assert applied["sketch_boards_applied"] == 2
    assert applied["sketch_edges_skipped"] == 1
    assert applied["boards_created"] == 1

    # 既有白板的正式卡片完全沒動
    final_b = client.get(f"/api/boards/{b['id']}").json()
    assert len(final_b["cards"]) == 1
    assert len(final_b["sketch_nodes"]) == 1
    assert final_b["sketch_nodes"][0]["text"] == "網頁新增節點"

    final_draft = client.get(f"/api/boards/{new_draft_id}").json()
    assert final_draft["kind"] == "sketch"
    assert len(final_draft["sketch_nodes"]) == 1


def test_list_boards_question_null_for_regular_and_sketch_boards(client):
    """回歸測試：boards.kind 與 board_questions.kind 撞名不得導致一般白板或草稿誤帶 question 物件。"""
    regular = _board(client, "一般白板", kind="board")
    sketch = _board(client, "自由草稿", kind="sketch")
    q_resp = client.post(
        f"/api/boards/{regular['id']}/questions",
        json={"name": "子問題", "kind": "question", "x": 80, "y": 80},
    )
    assert q_resp.status_code == 201, q_resp.text
    child_q = q_resp.json()

    listed = client.get("/api/boards")
    assert listed.status_code == 200, listed.text
    by_id = {b["id"]: b for b in listed.json()["boards"]}

    assert regular["id"] in by_id
    assert by_id[regular["id"]]["kind"] == "board"
    assert by_id[regular["id"]]["question"] is None

    assert sketch["id"] in by_id
    assert by_id[sketch["id"]]["kind"] == "sketch"
    assert by_id[sketch["id"]]["question"] is None

    assert child_q["id"] in by_id
    assert by_id[child_q["id"]]["kind"] == "board"
    assert by_id[child_q["id"]]["question"] is not None
    assert by_id[child_q["id"]]["question"]["parent_board_id"] == regular["id"]
    assert by_id[child_q["id"]]["question"]["kind"] == "question"

    # 單板查詢亦一致
    detail_regular = client.get(f"/api/boards/{regular['id']}").json()
    assert detail_regular["kind"] == "board"
    assert detail_regular["question"] is None

    detail_sketch = client.get(f"/api/boards/{sketch['id']}").json()
    assert detail_sketch["kind"] == "sketch"
    assert detail_sketch["question"] is None

    detail_child = client.get(f"/api/boards/{child_q['id']}").json()
    assert detail_child["question"] is not None
    assert detail_child["question"]["parent_board_id"] == regular["id"]
    assert detail_child["question"]["kind"] == "question"

    # patch 問題白板未傳 kind 時，仍應正確讀取 question_kind 並保留原值
    patched_q = client.patch(f"/api/boards/{child_q['id']}/question", json={"status": "splitting"})
    assert patched_q.status_code == 200, patched_q.text
    assert patched_q.json()["kind"] == "question"
    assert patched_q.json()["status"] == "splitting"
