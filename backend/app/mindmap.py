import sqlite3
from typing import Any, Optional

from fastapi import APIRouter, Query, Request

from .activity import ActivityEventType, diff_chars, parse_activity_context, record_accum_edit
from .boards import _board, _writable_board
from .db import new_id, session, utc_now
from .errors import AppError, ErrorCode
from .schemas import (
    MindMapTitlePatch,
    MindNodeChildrenMode,
    MindNodeCreate,
    MindNodeMove,
    MindNodePatch,
    MindNodesCollapsedPatch,
    MindNodeType,
)

router = APIRouter(prefix="/api")


def _normalize_siblings(conn: sqlite3.Connection, board_id: str, parent_id: Optional[str]) -> None:
    if parent_id is None:
        rows = conn.execute(
            "SELECT id, sort_order FROM mind_nodes WHERE board_id = ? AND parent_id IS NULL "
            "ORDER BY sort_order ASC, created_at ASC, id ASC",
            (board_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, sort_order FROM mind_nodes WHERE board_id = ? AND parent_id = ? "
            "ORDER BY sort_order ASC, created_at ASC, id ASC",
            (board_id, parent_id),
        ).fetchall()
    for idx, r in enumerate(rows):
        if r["sort_order"] != idx:
            conn.execute("UPDATE mind_nodes SET sort_order = ? WHERE id = ?", (idx, r["id"]))


def _node_descendants(conn: sqlite3.Connection, board_id: str, node_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        """WITH RECURSIVE sub(id) AS (
               SELECT ?
               UNION
               SELECT mn.id FROM mind_nodes mn JOIN sub s ON mn.parent_id = s.id
               WHERE mn.board_id = ?
           )
           SELECT mn.id, mn.parent_id
           FROM sub JOIN mind_nodes mn ON mn.id = sub.id
           WHERE mn.board_id = ? AND mn.id <> ?""",
        (node_id, board_id, board_id, node_id),
    ).fetchall()
    parent_of = {r["id"]: r["parent_id"] for r in rows}
    out: list[dict[str, Any]] = []
    for r in rows:
        depth, cur = 1, r["parent_id"]
        seen = {r["id"]}
        while cur is not None and cur != node_id:
            if cur in seen:
                raise AppError(ErrorCode.CYCLE_DETECTED, "心智圖節點父子關係出現循環", {"node_id": node_id})
            seen.add(cur)
            depth += 1
            cur = parent_of.get(cur)
        out.append({"id": r["id"], "parent_id": r["parent_id"], "depth": depth})
    return sorted(out, key=lambda d: d["depth"])


def _build_mindmap(conn: sqlite3.Connection, board_id: str) -> dict[str, Any]:
    board = _board(conn, board_id)
    rows = conn.execute(
        """SELECT mn.id, mn.board_id, mn.parent_id, mn.sort_order, mn.type, mn.text, mn.edge_label,
                  mn.ref_id, mn.ref_title_snapshot, mn.collapsed, mn.created_at, mn.updated_at,
                  c.id AS card_exists, c.title AS card_title,
                  b.id AS ref_board_exists, b.name AS ref_board_name, bq.archived_at AS ref_board_archived_at
           FROM mind_nodes mn
           LEFT JOIN cards c ON mn.type = 'card' AND c.id = mn.ref_id
           LEFT JOIN boards b ON mn.type = 'board' AND b.id = mn.ref_id
           LEFT JOIN board_questions bq ON mn.type = 'board' AND bq.board_id = mn.ref_id
           WHERE mn.board_id = ?
           ORDER BY mn.sort_order ASC, mn.created_at ASC, mn.id ASC""",
        (board_id,),
    ).fetchall()

    nodes: list[dict[str, Any]] = []
    for r in rows:
        ntype = r["type"]
        ref_status: Optional[str] = None
        ref_title: Optional[str] = None
        if ntype == MindNodeType.CARD.value:
            if r["card_exists"] is not None:
                ref_status = "ok"
                ref_title = r["card_title"]
            else:
                ref_status = "missing"
                ref_title = r["ref_title_snapshot"]
        elif ntype == MindNodeType.BOARD.value:
            if r["ref_board_exists"] is None:
                ref_status = "missing"
                ref_title = r["ref_title_snapshot"]
            elif r["ref_board_archived_at"] is not None:
                ref_status = "archived"
                ref_title = r["ref_board_name"]
            else:
                ref_status = "ok"
                ref_title = r["ref_board_name"]

        nodes.append(
            {
                "id": r["id"],
                "board_id": r["board_id"],
                "parent_id": r["parent_id"],
                "sort_order": r["sort_order"],
                "type": ntype,
                "text": r["text"],
                "edge_label": r["edge_label"],
                "ref_id": r["ref_id"],
                "ref_title_snapshot": r["ref_title_snapshot"],
                "collapsed": r["collapsed"],
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
                "ref_status": ref_status,
                "ref_title": ref_title,
            }
        )

    mindmap_title = board["mindmap_title"] or ""
    return {
        "board_id": board["id"],
        "board_name": board["name"],
        "mindmap_title": mindmap_title,
        "display_title": mindmap_title.strip() or board["name"],
        "nodes": nodes,
    }


@router.get("/boards/{board_id}/mindmap")
def get_mindmap(board_id: str, request: Request):
    with session(request, write=False) as conn:
        return _build_mindmap(conn, board_id)


@router.patch("/boards/{board_id}/mindmap")
def patch_mindmap_title(board_id: str, payload: MindMapTitlePatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        conn.execute(
            "UPDATE boards SET mindmap_title = ?, updated_at = ? WHERE id = ?",
            (payload.mindmap_title.strip(), utc_now(), board_id),
        )
        return _build_mindmap(conn, board_id)


@router.post("/boards/{board_id}/mindmap/nodes", status_code=201)
def create_mind_node(board_id: str, payload: MindNodeCreate, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        if payload.parent_id is not None:
            parent_row = conn.execute(
                "SELECT id FROM mind_nodes WHERE id = ? AND board_id = ?",
                (payload.parent_id, board_id),
            ).fetchone()
            if parent_row is None:
                raise AppError(ErrorCode.NOT_FOUND, "父節點不存在於此白板的心智圖", {"parent_id": payload.parent_id})

        snapshot = ""
        if payload.type == MindNodeType.CARD:
            card_row = conn.execute("SELECT title FROM cards WHERE id = ?", (payload.ref_id,)).fetchone()
            if card_row is None:
                raise AppError(ErrorCode.NOT_FOUND, "參照的卡片不存在", {"card_id": payload.ref_id})
            snapshot = card_row["title"]
        elif payload.type == MindNodeType.BOARD:
            ref_board = conn.execute("SELECT name FROM boards WHERE id = ?", (payload.ref_id,)).fetchone()
            if ref_board is None:
                raise AppError(ErrorCode.NOT_FOUND, "參照的白板不存在", {"board_id": payload.ref_id})
            snapshot = ref_board["name"]

        if payload.parent_id is None:
            siblings = conn.execute(
                "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id IS NULL "
                "ORDER BY sort_order ASC, created_at ASC, id ASC",
                (board_id,),
            ).fetchall()
        else:
            siblings = conn.execute(
                "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id = ? "
                "ORDER BY sort_order ASC, created_at ASC, id ASC",
                (board_id, payload.parent_id),
            ).fetchall()

        insert_pos = len(siblings) if payload.position is None else min(payload.position, len(siblings))
        nid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO mind_nodes (id, board_id, parent_id, sort_order, type, text, edge_label,
                                       ref_id, ref_title_snapshot, collapsed, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)""",
            (
                nid,
                board_id,
                payload.parent_id,
                insert_pos,
                payload.type.value,
                payload.text,
                payload.edge_label.strip(),
                payload.ref_id,
                snapshot,
                now,
                now,
            ),
        )

        ordered_ids = [r["id"] for r in siblings]
        ordered_ids.insert(insert_pos, nid)
        for idx, sid in enumerate(ordered_ids):
            conn.execute("UPDATE mind_nodes SET sort_order = ? WHERE id = ?", (idx, sid))

        if payload.type in (MindNodeType.CARD, MindNodeType.BOARD):
            record_accum_edit(
                conn,
                ActivityEventType.MINDMAP_EDITED,
                "board",
                board_id,
                0,
                force_trigger=True,
                origin=act.origin,
                device_id=act.device_id,
            )
        else:
            delta = diff_chars("", payload.text) + diff_chars("", payload.edge_label.strip())
            if delta > 0:
                record_accum_edit(
                    conn,
                    ActivityEventType.MINDMAP_EDITED,
                    "board",
                    board_id,
                    delta,
                    origin=act.origin,
                    device_id=act.device_id,
                )

        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return _build_mindmap(conn, board_id)


@router.patch("/boards/{board_id}/mindmap/nodes/collapsed")
def patch_mind_nodes_collapsed(board_id: str, payload: MindNodesCollapsedPatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        now = utc_now()
        for item in payload.items:
            # 原因：折疊／展開只是畫面狀態，改 updated_at 會讓同步比對把節點判成「已更新」而產生雜訊
            cur = conn.execute(
                "UPDATE mind_nodes SET collapsed = ? WHERE id = ? AND board_id = ?",
                (item.collapsed, item.id, board_id),
            )

            if cur.rowcount == 0:
                raise AppError(ErrorCode.NOT_FOUND, "心智圖節點不存在", {"node_id": item.id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return _build_mindmap(conn, board_id)


@router.patch("/boards/{board_id}/mindmap/nodes/{node_id}")
def patch_mind_node(board_id: str, node_id: str, payload: MindNodePatch, request: Request):
    act = parse_activity_context(request)
    if payload.text is None and payload.edge_label is None and payload.collapsed is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")

    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT * FROM mind_nodes WHERE id = ? AND board_id = ?",
            (node_id, board_id),
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "心智圖節點不存在", {"node_id": node_id})

        text = payload.text if payload.text is not None else row["text"]
        edge_label = payload.edge_label.strip() if payload.edge_label is not None else row["edge_label"]
        collapsed = payload.collapsed if payload.collapsed is not None else row["collapsed"]
        now = utc_now()
        # 原因：只改折疊狀態時不算內容變更，不動 updated_at；改到文字或連線標籤才更新
        if payload.text is None and payload.edge_label is None:
            conn.execute("UPDATE mind_nodes SET collapsed = ? WHERE id = ?", (collapsed, node_id))
        else:
            conn.execute(
                "UPDATE mind_nodes SET text = ?, edge_label = ?, collapsed = ?, updated_at = ? WHERE id = ?",
                (text, edge_label, collapsed, now, node_id),
            )
            delta = diff_chars(row["text"], text) + diff_chars(row["edge_label"], edge_label)
            if delta > 0:
                record_accum_edit(
                    conn,
                    ActivityEventType.MINDMAP_EDITED,
                    "board",
                    board_id,
                    delta,
                    origin=act.origin,
                    device_id=act.device_id,
                )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return _build_mindmap(conn, board_id)


@router.post("/boards/{board_id}/mindmap/nodes/{node_id}/move")
def move_mind_node(board_id: str, node_id: str, payload: MindNodeMove, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT id, parent_id FROM mind_nodes WHERE id = ? AND board_id = ?",
            (node_id, board_id),
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "心智圖節點不存在", {"node_id": node_id})

        new_parent_id = payload.parent_id
        if new_parent_id is not None:
            if new_parent_id == node_id:
                raise AppError(ErrorCode.CYCLE_DETECTED, "不能將節點移到自己底下", {"node_id": node_id})
            target_parent = conn.execute(
                "SELECT id FROM mind_nodes WHERE id = ? AND board_id = ?",
                (new_parent_id, board_id),
            ).fetchone()
            if target_parent is None:
                raise AppError(ErrorCode.NOT_FOUND, "目標父節點不存在於此白板的心智圖", {"parent_id": new_parent_id})
            desc_ids = {d["id"] for d in _node_descendants(conn, board_id, node_id)}
            if new_parent_id in desc_ids:
                raise AppError(
                    ErrorCode.CYCLE_DETECTED,
                    "不能將節點移到自己的後代底下",
                    {"node_id": node_id, "parent_id": new_parent_id},
                )

        old_parent_id = row["parent_id"]
        now = utc_now()
        if old_parent_id != new_parent_id:
            conn.execute(
                "UPDATE mind_nodes SET parent_id = ?, updated_at = ? WHERE id = ?",
                (new_parent_id, now, node_id),
            )
            _normalize_siblings(conn, board_id, old_parent_id)
            record_accum_edit(
                conn,
                ActivityEventType.MINDMAP_EDITED,
                "board",
                board_id,
                0,
                force_trigger=True,
                origin=act.origin,
                device_id=act.device_id,
            )
        else:
            conn.execute("UPDATE mind_nodes SET updated_at = ? WHERE id = ?", (now, node_id))

        if new_parent_id is None:
            target_siblings = conn.execute(
                "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id IS NULL AND id <> ? "
                "ORDER BY sort_order ASC, created_at ASC, id ASC",
                (board_id, node_id),
            ).fetchall()
        else:
            target_siblings = conn.execute(
                "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id = ? AND id <> ? "
                "ORDER BY sort_order ASC, created_at ASC, id ASC",
                (board_id, new_parent_id, node_id),
            ).fetchall()

        ordered_ids = [r["id"] for r in target_siblings]
        insert_pos = min(payload.position, len(ordered_ids))
        ordered_ids.insert(insert_pos, node_id)
        for idx, sid in enumerate(ordered_ids):
            conn.execute("UPDATE mind_nodes SET sort_order = ? WHERE id = ?", (idx, sid))

        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return _build_mindmap(conn, board_id)


@router.delete("/boards/{board_id}/mindmap/nodes/{node_id}")
def delete_mind_node(
    board_id: str,
    node_id: str,
    request: Request,
    children: MindNodeChildrenMode = Query(MindNodeChildrenMode.BLOCK),
):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT id, parent_id, sort_order FROM mind_nodes WHERE id = ? AND board_id = ?",
            (node_id, board_id),
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "心智圖節點不存在", {"node_id": node_id})

        desc = _node_descendants(conn, board_id, node_id)
        direct = [d for d in desc if d["depth"] == 1]

        if desc and children == MindNodeChildrenMode.BLOCK:
            raise AppError(
                ErrorCode.IN_USE,
                f"此節點底下還有 {len(desc)} 個子節點，請選擇連同子樹刪除或將子節點上提一級",
                {"child_count": len(desc), "direct_child_count": len(direct)},
            )

        parent_id = row["parent_id"]
        now = utc_now()

        if desc and children == MindNodeChildrenMode.PROMOTE:
            if parent_id is None:
                siblings = conn.execute(
                    "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id IS NULL "
                    "ORDER BY sort_order ASC, created_at ASC, id ASC",
                    (board_id,),
                ).fetchall()
            else:
                siblings = conn.execute(
                    "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id = ? "
                    "ORDER BY sort_order ASC, created_at ASC, id ASC",
                    (board_id, parent_id),
                ).fetchall()

            direct_rows = conn.execute(
                "SELECT id FROM mind_nodes WHERE board_id = ? AND parent_id = ? "
                "ORDER BY sort_order ASC, created_at ASC, id ASC",
                (board_id, node_id),
            ).fetchall()
            direct_ids = [r["id"] for r in direct_rows]

            conn.execute(
                "UPDATE mind_nodes SET parent_id = ?, updated_at = ? WHERE board_id = ? AND parent_id = ?",
                (parent_id, now, board_id, node_id),
            )
            conn.execute("DELETE FROM mind_nodes WHERE id = ? AND board_id = ?", (node_id, board_id))

            merged_ids: list[str] = []
            for r in siblings:
                if r["id"] == node_id:
                    merged_ids.extend(direct_ids)
                else:
                    merged_ids.append(r["id"])
            for idx, sid in enumerate(merged_ids):
                conn.execute("UPDATE mind_nodes SET sort_order = ? WHERE id = ?", (idx, sid))
        else:
            to_delete = [node_id, *(d["id"] for d in desc)]
            marks = ",".join("?" * len(to_delete))
            # CONTRACT: 刪除多層子樹前必須先清除 parent_id，避免 SQLite 逐列 DELETE 誤觸發自我參照 ON DELETE RESTRICT。來源: db.py::MIND_NODES_DDL；守護: mindmap.py::delete_mind_node
            conn.execute(
                f"UPDATE mind_nodes SET parent_id = NULL WHERE board_id = ? AND id IN ({marks})",
                [board_id, *to_delete],
            )
            conn.execute(
                f"DELETE FROM mind_nodes WHERE board_id = ? AND id IN ({marks})",
                [board_id, *to_delete],
            )
            _normalize_siblings(conn, board_id, parent_id)

        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return _build_mindmap(conn, board_id)