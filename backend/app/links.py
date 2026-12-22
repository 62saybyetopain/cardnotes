from typing import Optional

from fastapi import APIRouter, Request

from .activity import ActivityEventType, make_entity_key, parse_activity_context, record_event
from .db import clear_tombstone, record_tombstone, session, utc_now


def _link_key(src: str, dst: str, rel: str) -> str:
    return f"{src}|{dst}|{rel}"
from .errors import AppError, ErrorCode
from .relation_types import LEGACY_RELATION_MAP, SYMMETRIC_TYPES, canonical_endpoints
from .schemas import LinkPatch, LinkPut, RelationType

router = APIRouter(prefix="/api")


def _link_dict(row) -> dict:
    return {
        "source_id": row["source_id"],
        "target_id": row["target_id"],
        "card_a": row["source_id"],
        "card_b": row["target_id"],
        "relation_type": row["relation_type"],
        "status": row["status"],
        "reason": row["reason"] or "",
        "created_at": row["created_at"],
    }


def _parse_relation_type(value: str) -> str:
    """查詢參數沒有經過 pydantic 的舊值轉換，這裡補上；未知的值回 VALIDATION_ERROR。"""
    value = LEGACY_RELATION_MAP.get(value, value)
    try:
        return RelationType(value).value
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, "未知的關係類型", {"relation_type": value}) from None


@router.put("/links")
def put_link(payload: LinkPut, request: Request):
    act = parse_activity_context(request)
    src = payload.source_id or payload.card_id
    dst = payload.target_id or payload.other_id
    if not src or not dst:
        raise AppError(ErrorCode.VALIDATION_ERROR, "必須提供 source_id 與 target_id")
    if src == dst:
        raise AppError(ErrorCode.VALIDATION_ERROR, "不能把卡片連結到自己")
    rel = payload.relation_type.value
    src, dst = canonical_endpoints(rel, src, dst)  # 對稱類型固定成 source_id < target_id
    status = payload.status.value
    reason = payload.reason.strip()
    with session(request, write=True) as conn:
        for cid in (src, dst):
            if conn.execute("SELECT 1 FROM cards WHERE id = ?", (cid,)).fetchone() is None:
                raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": cid})
        existing = conn.execute(
            "SELECT * FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
            (src, dst, rel),
        ).fetchone()
        entity_id = make_entity_key(src, dst, rel)
        if existing is not None:
            new_status = status if "status" in payload.model_fields_set else existing["status"]
            new_reason = reason if "reason" in payload.model_fields_set else existing["reason"]
            conn.execute(
                "UPDATE links SET status = ?, reason = ? WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (new_status, new_reason, src, dst, rel),
            )
            clear_tombstone(conn, "link", _link_key(src, dst, rel))
            if existing["status"] == "hypothesis" and new_status == "confirmed":
                record_event(
                    conn,
                    ActivityEventType.LINK_CONFIRMED,
                    "link",
                    entity_id,
                    origin=act.origin,
                    device_id=act.device_id,
                    meta={"relation_type": rel},
                )
            if not (existing["reason"] or "").strip() and bool((new_reason or "").strip()):
                record_event(
                    conn,
                    ActivityEventType.LINK_REASON_ADDED,
                    "link",
                    entity_id,
                    origin=act.origin,
                    device_id=act.device_id,
                    meta={"relation_type": rel},
                )
            row = conn.execute(
                "SELECT * FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (src, dst, rel),
            ).fetchone()
            return {**_link_dict(row), "existed": True}
        conn.execute(
            """INSERT INTO links (source_id, target_id, relation_type, status, reason, created_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (src, dst, rel, status, reason, utc_now()),
        )
        clear_tombstone(conn, "link", _link_key(src, dst, rel))
        record_event(
            conn,
            ActivityEventType.LINK_CREATED,
            "link",
            entity_id,
            origin=act.origin,
            device_id=act.device_id,
            meta={"relation_type": rel},
        )
        if reason:
            record_event(
                conn,
                ActivityEventType.LINK_REASON_ADDED,
                "link",
                entity_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"relation_type": rel},
            )
        row = conn.execute(
            "SELECT * FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
            (src, dst, rel),
        ).fetchone()
        return {**_link_dict(row), "existed": False}


@router.patch("/links/{source_id}/{target_id}")
def patch_link(source_id: str, target_id: str, payload: LinkPatch, request: Request):
    act = parse_activity_context(request)
    if payload.relation_type is None and payload.status is None and payload.reason is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個要更新的欄位")
    with session(request, write=True) as conn:
        if payload.old_relation_type is not None:
            look_src, look_dst = canonical_endpoints(payload.old_relation_type.value, source_id, target_id)
            row = conn.execute(
                "SELECT * FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (look_src, look_dst, payload.old_relation_type.value),
            ).fetchone()
        else:
            sym = sorted(SYMMETRIC_TYPES)
            marks = ",".join("?" * len(sym))
            row = conn.execute(
                "SELECT * FROM links WHERE (source_id = ? AND target_id = ?) "
                f"OR (source_id = ? AND target_id = ? AND relation_type IN ({marks})) "
                "ORDER BY created_at LIMIT 1",
                (source_id, target_id, target_id, source_id, *sym),
            ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "連結不存在", {"source_id": source_id, "target_id": target_id})
        cur_src, cur_dst = row["source_id"], row["target_id"]
        old_rel = row["relation_type"]
        new_rel = payload.relation_type.value if payload.relation_type is not None else old_rel
        new_src, new_dst = canonical_endpoints(new_rel, cur_src, cur_dst)  # 改成對稱類型時可能要對調方向
        new_status = payload.status.value if payload.status is not None else row["status"]
        new_reason = payload.reason.strip() if payload.reason is not None else row["reason"]
        if (new_src, new_dst, new_rel) != (cur_src, cur_dst, old_rel):
            dup = conn.execute(
                "SELECT 1 FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (new_src, new_dst, new_rel),
            ).fetchone()
            if dup is not None:
                raise AppError(ErrorCode.NAME_CONFLICT, "該關係類型的連結已存在", {"relation_type": new_rel})
        conn.execute(
            """UPDATE links SET source_id = ?, target_id = ?, relation_type = ?, status = ?, reason = ?
               WHERE source_id = ? AND target_id = ? AND relation_type = ?""",
            (new_src, new_dst, new_rel, new_status, new_reason, cur_src, cur_dst, old_rel),
        )
        if (new_src, new_dst, new_rel) != (cur_src, cur_dst, old_rel):
            record_tombstone(conn, "link", _link_key(cur_src, cur_dst, old_rel), old_rel)
        clear_tombstone(conn, "link", _link_key(new_src, new_dst, new_rel))
        entity_id = make_entity_key(new_src, new_dst, new_rel)
        if row["status"] == "hypothesis" and new_status == "confirmed":
            record_event(
                conn,
                ActivityEventType.LINK_CONFIRMED,
                "link",
                entity_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"relation_type": new_rel},
            )
        if not (row["reason"] or "").strip() and bool((new_reason or "").strip()):
            record_event(
                conn,
                ActivityEventType.LINK_REASON_ADDED,
                "link",
                entity_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"relation_type": new_rel},
            )
        updated = conn.execute(
            "SELECT * FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
            (new_src, new_dst, new_rel),
        ).fetchone()
        return _link_dict(updated)


@router.delete("/links/{source_id}/{target_id}")
def delete_link(
    source_id: str,
    target_id: str,
    request: Request,
    relation_type: Optional[str] = None,
):
    with session(request, write=True) as conn:
        if relation_type is not None:
            rel = _parse_relation_type(relation_type)
            del_src, del_dst = canonical_endpoints(rel, source_id, target_id)
            rows = conn.execute(
                "SELECT source_id, target_id, relation_type FROM links "
                "WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (del_src, del_dst, rel),
            ).fetchall()
            cur = conn.execute(
                "DELETE FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (del_src, del_dst, rel),
            )
        else:
            rows = conn.execute(
                "SELECT source_id, target_id, relation_type FROM links "
                "WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)",
                (source_id, target_id, target_id, source_id),
            ).fetchall()
            cur = conn.execute(
                "DELETE FROM links WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)",
                (source_id, target_id, target_id, source_id),
            )
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "連結不存在", {"source_id": source_id, "target_id": target_id})
        for r in rows:
            record_tombstone(
                conn,
                "link",
                _link_key(r["source_id"], r["target_id"], r["relation_type"]),
                r["relation_type"],
            )
        return {"deleted": True}

