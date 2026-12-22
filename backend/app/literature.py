from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Query, Request

# @depends-on cards.py (like_pattern, missing_media：文獻詳情的「遺失媒體」警告沿用卡片的判定)
from .activity import (
    ActivityEventType,
    diff_chars,
    make_entity_key,
    parse_activity_context,
    record_accum_edit,
    record_event,
    record_threshold_event,
)
from .cards import like_pattern, missing_media
from .db import new_id, session, utc_now
from .errors import AppError, ErrorCode
from .schemas import (
    CardLiteraturePut,
    LiteratureCitationPatch,
    LiteratureCollectionCreate,
    LiteratureCollectionPatch,
    LiteratureCreate,
    LiteraturePatch,
)

router = APIRouter(prefix="/api")


def _check_date(value: Optional[str]) -> None:
    """schemas 只擋格式；2026-13-45 這種不存在的日期在這裡擋，不讓它存進資料庫。"""
    if not value:
        return
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, "擷取日期不是有效的日期", {"captured_on": value})


def _literature(conn, literature_id: str):
    row = conn.execute("SELECT * FROM literature WHERE id = ?", (literature_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "文獻不存在", {"literature_id": literature_id})
    return row


def _collection(conn, collection_id: str):
    row = conn.execute("SELECT * FROM literature_collections WHERE id = ?", (collection_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "收藏夾不存在", {"collection_id": collection_id})
    return row


def _card_must_exist(conn, card_id: str) -> None:
    if conn.execute("SELECT 1 FROM cards WHERE id = ?", (card_id,)).fetchone() is None:
        raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})


def _collection_with_count(conn, collection_id: str) -> dict[str, Any]:
    row = conn.execute(
        """SELECT c.id, c.name, COUNT(i.literature_id) AS item_count
           FROM literature_collections c
           LEFT JOIN literature_collection_items i ON i.collection_id = c.id
           WHERE c.id = ? GROUP BY c.id""",
        (collection_id,),
    ).fetchone()
    return dict(row)


def _name_taken(conn, name: str, except_id: Optional[str] = None) -> bool:
    row = conn.execute(
        "SELECT id FROM literature_collections WHERE name = ?", (name,)
    ).fetchone()
    return row is not None and row["id"] != except_id


def literature_detail(conn, literature_id: str) -> dict[str, Any]:
    row = _literature(conn, literature_id)
    citations = conn.execute(
        """SELECT cl.id, cl.card_id, c.title AS card_title, cl.locator
           FROM card_literature cl JOIN cards c ON c.id = cl.card_id
           WHERE cl.literature_id = ? ORDER BY c.title, cl.locator""",
        (literature_id,),
    ).fetchall()
    collections = conn.execute(
        """SELECT lc.id, lc.name FROM literature_collections lc
           JOIN literature_collection_items i ON i.collection_id = lc.id
           WHERE i.literature_id = ? ORDER BY lc.name""",
        (literature_id,),
    ).fetchall()
    missing = missing_media(conn, row["body"])
    return {
        **dict(row),
        "citations": [dict(c) for c in citations],
        "collections": [dict(c) for c in collections],
        "warnings": [{"code": "MISSING_MEDIA", "ids": missing}] if missing else [],
    }


# ---- 文獻本體 ----


@router.get("/literature")
def list_literature(
    request: Request,
    q: Optional[str] = None,
    collection_id: Optional[str] = None,
    uncited: bool = False,
    limit: int = Query(50, ge=1, le=200),
):
    q = q.strip() if q else None
    where: list[str] = []
    params: list[Any] = []
    with session(request, write=False) as conn:
        if q:
            pat = like_pattern(q)
            where.append(
                """(l.title LIKE ? ESCAPE '\\' OR l.body LIKE ? ESCAPE '\\'
                    OR l.author LIKE ? ESCAPE '\\' OR l.url LIKE ? ESCAPE '\\')"""
            )
            params += [pat] * 4
        if collection_id:
            _collection(conn, collection_id)
            where.append("l.id IN (SELECT literature_id FROM literature_collection_items WHERE collection_id = ?)")
            params.append(collection_id)
        if uncited:  # 還沒被任何卡片引用＝待消化清單
            where.append("NOT EXISTS (SELECT 1 FROM card_literature cl WHERE cl.literature_id = l.id)")
        sql = (
            "SELECT l.id, l.title, l.author, l.url, l.captured_on, l.updated_at, "
            "substr(l.body, 1, 160) AS snippet, "
            "(SELECT COUNT(DISTINCT cl.card_id) FROM card_literature cl WHERE cl.literature_id = l.id) AS cited_card_count "
            "FROM literature l"
        )
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY l.updated_at DESC LIMIT ?"
        rows = conn.execute(sql, params + [limit]).fetchall()
        return {"items": [dict(r) for r in rows]}


@router.post("/literature", status_code=201)
def create_literature(payload: LiteratureCreate, request: Request):
    act = parse_activity_context(request)
    _check_date(payload.captured_on)
    with session(request, write=True) as conn:
        if payload.collection_id:
            _collection(conn, payload.collection_id)
        lid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO literature (id, title, body, author, url, captured_on, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (lid, payload.title, payload.body, payload.author, payload.url, payload.captured_on, now, now),
        )
        if payload.collection_id:
            conn.execute(
                "INSERT INTO literature_collection_items (collection_id, literature_id) VALUES (?, ?)",
                (payload.collection_id, lid),
            )
        record_threshold_event(
            conn,
            ActivityEventType.LITERATURE_CREATED,
            "literature",
            lid,
            "",
            payload.body,
            origin=act.origin,
            device_id=act.device_id,
            occurred_at=now,
            meta={"title": payload.title},
        )
        return literature_detail(conn, lid)


@router.get("/literature/{literature_id}")
def get_literature(literature_id: str, request: Request):
    with session(request, write=False) as conn:
        return literature_detail(conn, literature_id)


@router.patch("/literature/{literature_id}")
def patch_literature(literature_id: str, payload: LiteraturePatch, request: Request):
    act = parse_activity_context(request)
    if all(getattr(payload, f) is None for f in ("title", "body", "author", "url", "captured_on")):
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")
    _check_date(payload.captured_on)
    with session(request, write=True) as conn:
        row = _literature(conn, literature_id)
        if row["updated_at"] != payload.expected_updated_at:
            raise AppError(
                ErrorCode.STALE_VERSION,
                "這份文獻已在別處被修改，請重新載入後再儲存",
                {"current": literature_detail(conn, literature_id)},
            )
        new_title = payload.title if payload.title is not None else row["title"]
        new_body = payload.body if payload.body is not None else row["body"]
        conn.execute(
            """UPDATE literature SET title = ?, body = ?, author = ?, url = ?, captured_on = ?, updated_at = ?
               WHERE id = ?""",
            (
                new_title,
                new_body,
                payload.author if payload.author is not None else row["author"],
                payload.url if payload.url is not None else row["url"],
                payload.captured_on if payload.captured_on is not None else row["captured_on"],
                utc_now(),
                literature_id,
            ),
        )
        created_now = record_threshold_event(
            conn,
            ActivityEventType.LITERATURE_CREATED,
            "literature",
            literature_id,
            row["body"],
            new_body,
            origin=act.origin,
            device_id=act.device_id,
            meta={"title": new_title},
        )
        if not created_now:
            delta = diff_chars(row["body"], new_body)
            if delta > 0:
                record_accum_edit(
                    conn,
                    ActivityEventType.LITERATURE_EDITED,
                    "literature",
                    literature_id,
                    delta,
                    origin=act.origin,
                    device_id=act.device_id,
                    meta={"title": new_title},
                )
        return literature_detail(conn, literature_id)


def _delete_impact(conn, literature_id: str) -> dict[str, int]:
    _literature(conn, literature_id)
    row = conn.execute(
        "SELECT COUNT(DISTINCT card_id) AS cards, COUNT(*) AS citations FROM card_literature WHERE literature_id = ?",
        (literature_id,),
    ).fetchone()
    boards = conn.execute(
        """SELECT b.name FROM boards b JOIN board_literatures bl ON bl.board_id = b.id
           WHERE bl.literature_id = ? ORDER BY b.name""",
        (literature_id,),
    ).fetchall()
    return {
        "card_count": row["cards"],
        "citation_count": row["citations"],
        "board_count": len(boards),
        "board_names": [b["name"] for b in boards],
    }


@router.get("/literature/{literature_id}/delete-preview")
def literature_delete_preview(literature_id: str, request: Request):
    with session(request, write=False) as conn:
        return _delete_impact(conn, literature_id)


@router.delete("/literature/{literature_id}")
def delete_literature(literature_id: str, request: Request):
    with session(request, write=True) as conn:
        impact = _delete_impact(conn, literature_id)
        conn.execute("DELETE FROM literature WHERE id = ?", (literature_id,))  # 外鍵連鎖刪除引用與收藏夾成員，卡片不動
        return {"deleted": True, **impact}


# ---- 收藏夾（平面、可複選；文獻可以不在任何收藏夾）----


@router.get("/literature-collections")
def list_literature_collections(request: Request):
    with session(request, write=False) as conn:
        rows = conn.execute(
            """SELECT c.id, c.name, COUNT(i.literature_id) AS item_count
               FROM literature_collections c
               LEFT JOIN literature_collection_items i ON i.collection_id = c.id
               GROUP BY c.id ORDER BY c.name"""
        ).fetchall()
        return {"collections": [dict(r) for r in rows]}


@router.post("/literature-collections", status_code=201)
def create_literature_collection(payload: LiteratureCollectionCreate, request: Request):
    with session(request, write=True) as conn:
        if _name_taken(conn, payload.name):
            raise AppError(ErrorCode.VALIDATION_ERROR, f"已有名為「{payload.name}」的收藏夾", {"name": payload.name})
        cid = new_id()
        conn.execute(
            "INSERT INTO literature_collections (id, name, created_at) VALUES (?, ?, ?)",
            (cid, payload.name, utc_now()),
        )
        return _collection_with_count(conn, cid)


@router.patch("/literature-collections/{collection_id}")
def rename_literature_collection(collection_id: str, payload: LiteratureCollectionPatch, request: Request):
    with session(request, write=True) as conn:
        _collection(conn, collection_id)
        if _name_taken(conn, payload.name, except_id=collection_id):
            raise AppError(ErrorCode.VALIDATION_ERROR, f"已有名為「{payload.name}」的收藏夾", {"name": payload.name})
        conn.execute("UPDATE literature_collections SET name = ? WHERE id = ?", (payload.name, collection_id))
        return _collection_with_count(conn, collection_id)


@router.delete("/literature-collections/{collection_id}")
def delete_literature_collection(collection_id: str, request: Request):
    with session(request, write=True) as conn:
        _collection(conn, collection_id)
        n = _collection_with_count(conn, collection_id)["item_count"]
        conn.execute("DELETE FROM literature_collections WHERE id = ?", (collection_id,))  # 只移除成員關係，文獻本身不動
        return {"deleted": True, "item_count": n}


@router.put("/literature-collections/{collection_id}/items/{literature_id}")
def add_literature_to_collection(collection_id: str, literature_id: str, request: Request):
    with session(request, write=True) as conn:
        _collection(conn, collection_id)
        _literature(conn, literature_id)
        cur = conn.execute(
            "INSERT OR IGNORE INTO literature_collection_items (collection_id, literature_id) VALUES (?, ?)",
            (collection_id, literature_id),
        )
        return {"existed": cur.rowcount == 0}


@router.delete("/literature-collections/{collection_id}/items/{literature_id}")
def remove_literature_from_collection(collection_id: str, literature_id: str, request: Request):
    with session(request, write=True) as conn:
        cur = conn.execute(
            "DELETE FROM literature_collection_items WHERE collection_id = ? AND literature_id = ?",
            (collection_id, literature_id),
        )
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "這份文獻不在這個收藏夾裡", {"literature_id": literature_id})
        return {"removed": True}


# ---- 卡片引用文獻（同一張卡片可對同一份文獻引用多個位置，每個位置一列）----


@router.get("/cards/{card_id}/literature")
def list_card_literature(card_id: str, request: Request):
    with session(request, write=False) as conn:
        _card_must_exist(conn, card_id)
        rows = conn.execute(
            """SELECT cl.id, cl.literature_id, l.title, l.author, cl.locator
               FROM card_literature cl JOIN literature l ON l.id = cl.literature_id
               WHERE cl.card_id = ? ORDER BY l.title, cl.locator""",
            (card_id,),
        ).fetchall()
        return {"citations": [dict(r) for r in rows]}


@router.put("/cards/{card_id}/literature")
def put_card_literature(card_id: str, payload: CardLiteraturePut, request: Request):
    act = parse_activity_context(request)
    locator = payload.locator.strip()
    with session(request, write=True) as conn:
        _card_must_exist(conn, card_id)
        _literature(conn, payload.literature_id)
        row = conn.execute(
            "SELECT id FROM card_literature WHERE card_id = ? AND literature_id = ? AND locator = ?",
            (card_id, payload.literature_id, locator),
        ).fetchone()
        if row is not None:  # 同卡片、同文獻、同位置已存在：重送不重複建立
            return {
                "id": row["id"],
                "card_id": card_id,
                "literature_id": payload.literature_id,
                "locator": locator,
                "existed": True,
            }
        cid = new_id()
        conn.execute(
            "INSERT INTO card_literature (id, card_id, literature_id, locator, created_at) VALUES (?, ?, ?, ?, ?)",
            (cid, card_id, payload.literature_id, locator, utc_now()),
        )
        c_row = conn.execute("SELECT title FROM cards WHERE id = ?", (card_id,)).fetchone()
        l_row = conn.execute("SELECT title FROM literature WHERE id = ?", (payload.literature_id,)).fetchone()
        record_event(
            conn,
            ActivityEventType.LITERATURE_CITED,
            "citation",
            make_entity_key(card_id, payload.literature_id),
            origin=act.origin,
            device_id=act.device_id,
            meta={
                "card_title": c_row["title"] if c_row else "",
                "literature_title": l_row["title"] if l_row else "",
            },
        )
        return {
            "id": cid,
            "card_id": card_id,
            "literature_id": payload.literature_id,
            "locator": locator,
            "existed": False,
        }


@router.patch("/literature-citations/{citation_id}")
def patch_literature_citation(citation_id: str, payload: LiteratureCitationPatch, request: Request):
    locator = payload.locator.strip()
    with session(request, write=True) as conn:
        row = conn.execute("SELECT * FROM card_literature WHERE id = ?", (citation_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "引用不存在", {"citation_id": citation_id})
        dup = conn.execute(
            """SELECT 1 FROM card_literature
               WHERE card_id = ? AND literature_id = ? AND locator = ? AND id <> ?""",
            (row["card_id"], row["literature_id"], locator, citation_id),
        ).fetchone()
        if dup is not None:
            raise AppError(ErrorCode.VALIDATION_ERROR, "這張卡片已經有引用同一份文獻的相同位置")
        conn.execute("UPDATE card_literature SET locator = ? WHERE id = ?", (locator, citation_id))
        return {
            "id": citation_id,
            "card_id": row["card_id"],
            "literature_id": row["literature_id"],
            "locator": locator,
        }


@router.delete("/literature-citations/{citation_id}")
def delete_literature_citation(citation_id: str, request: Request):
    with session(request, write=True) as conn:
        cur = conn.execute("DELETE FROM card_literature WHERE id = ?", (citation_id,))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "引用不存在", {"citation_id": citation_id})
        return {"removed": True}