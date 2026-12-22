"""
3D 解剖標記點（激痛點／Stecco CC 點／穴道）API。
@depends-on db.py::ANATOMY_TABLES_DDL、session、utc_now
@depends-on schemas.py::AnatomyPinUpsert、AnatomyPinsImportRequest
@depends-on frontend src/api.ts::listAnatomyPins、upsertAnatomyPin、deleteAnatomyPin、importAnatomyPins
"""

import json
import logging
import sqlite3
from typing import Any

from fastapi import APIRouter, Request

from .db import session, utc_now
from .errors import AppError, ErrorCode
from .schemas import AnatomyPinImportItem, AnatomyPinUpsert, AnatomyPinsImportRequest

logger = logging.getLogger("cardboard.anatomy")
router = APIRouter(prefix="/api/anatomy", tags=["anatomy"])


def _parse_json_field(raw: str | None, field_name: str, pin_id: str, default: Any) -> Any:
    if raw is None or raw == "":
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        logger.error("anatomy_pins.%s JSON 損毀 pin_id=%s", field_name, pin_id, exc_info=True)
        raise AppError(
            ErrorCode.INTERNAL_ERROR,
            f"標記點資料欄位 {field_name} 格式損毀",
            {"pin_id": pin_id, "field": field_name},
        ) from exc


def _row_to_pin_dict(row: sqlite3.Row, card_ids: list[str]) -> dict[str, Any]:
    pin_id = row["id"]
    position = (
        [row["pos_x"], row["pos_y"], row["pos_z"]]
        if row["pos_x"] is not None
        else None
    )
    normal = (
        [row["normal_x"], row["normal_y"], row["normal_z"]]
        if row["normal_x"] is not None
        else None
    )
    return {
        "id": pin_id,
        "seed_code": row["seed_code"],
        "layer_type": row["layer_type"],
        "label": row["label"],
        "side": row["side"],
        "status": row["status"],
        "position": position,
        "normal": normal,
        "anchor_system": row["anchor_system"],
        "mesh_name": row["mesh_name"],
        "sequence_codes": _parse_json_field(row["sequence_codes"], "sequence_codes", pin_id, []),
        "referred_zones": _parse_json_field(row["referred_zones"], "referred_zones", pin_id, []),
        "cun_ref": _parse_json_field(row["cun_ref"], "cun_ref", pin_id, None),
        "localization_note": row["localization_note"],
        "card_ids": card_ids,
        "updated_at": row["updated_at"],
    }


def _load_card_ids_map(conn: sqlite3.Connection) -> dict[str, list[str]]:
    rows = conn.execute(
        "SELECT pin_id, card_id FROM anatomy_pin_cards ORDER BY created_at ASC, card_id ASC"
    ).fetchall()
    mapping: dict[str, list[str]] = {}
    for r in rows:
        mapping.setdefault(r["pin_id"], []).append(r["card_id"])
    return mapping


def _load_single_pin(conn: sqlite3.Connection, pin_id: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM anatomy_pins WHERE id = ?", (pin_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "找不到指定標記點", {"pin_id": pin_id})
    card_rows = conn.execute(
        "SELECT card_id FROM anatomy_pin_cards WHERE pin_id = ? ORDER BY created_at ASC, card_id ASC",
        (pin_id,),
    ).fetchall()
    return _row_to_pin_dict(row, [r["card_id"] for r in card_rows])


def _upsert_pin_row(
    conn: sqlite3.Connection,
    pin_id: str,
    body: AnatomyPinUpsert,
    updated_at: str,
) -> None:
    pos_x, pos_y, pos_z = body.position if body.position is not None else (None, None, None)
    norm_x, norm_y, norm_z = body.normal if body.normal is not None else (None, None, None)
    seq_json = json.dumps(body.sequence_codes, ensure_ascii=False)
    ref_json = json.dumps([s.model_dump(mode="json") for s in body.referred_zones], ensure_ascii=False)
    cun_json = (
        json.dumps(body.cun_ref.model_dump(mode="json"), ensure_ascii=False)
        if body.cun_ref is not None
        else None
    )

    conn.execute(
        """
        INSERT INTO anatomy_pins (
            id, seed_code, layer_type, label, side, status,
            pos_x, pos_y, pos_z, normal_x, normal_y, normal_z,
            anchor_system, mesh_name, sequence_codes, referred_zones,
            cun_ref, localization_note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            seed_code = excluded.seed_code,
            layer_type = excluded.layer_type,
            label = excluded.label,
            side = excluded.side,
            status = excluded.status,
            pos_x = excluded.pos_x,
            pos_y = excluded.pos_y,
            pos_z = excluded.pos_z,
            normal_x = excluded.normal_x,
            normal_y = excluded.normal_y,
            normal_z = excluded.normal_z,
            anchor_system = excluded.anchor_system,
            mesh_name = excluded.mesh_name,
            sequence_codes = excluded.sequence_codes,
            referred_zones = excluded.referred_zones,
            cun_ref = excluded.cun_ref,
            localization_note = excluded.localization_note,
            updated_at = excluded.updated_at
        """,
        (
            pin_id,
            body.seed_code,
            body.layer_type.value,
            body.label,
            body.side.value,
            body.status.value,
            pos_x,
            pos_y,
            pos_z,
            norm_x,
            norm_y,
            norm_z,
            body.anchor_system.value,
            body.mesh_name,
            seq_json,
            ref_json,
            cun_json,
            body.localization_note,
            updated_at,
        ),
    )


def _existing_card_id_set(conn: sqlite3.Connection, candidate_ids: list[str]) -> set[str]:
    unique_ids = list(dict.fromkeys(candidate_ids))
    if not unique_ids:
        return set()
    placeholders = ",".join("?" for _ in unique_ids)
    rows = conn.execute(
        f"SELECT id FROM cards WHERE id IN ({placeholders})",
        unique_ids,
    ).fetchall()
    return {r["id"] for r in rows}


@router.get("/pins")
def list_anatomy_pins(request: Request) -> dict[str, Any]:
    with session(request, write=False) as conn:
        rows = conn.execute(
            "SELECT * FROM anatomy_pins ORDER BY updated_at DESC, id ASC"
        ).fetchall()
        card_map = _load_card_ids_map(conn)
        items = [_row_to_pin_dict(r, card_map.get(r["id"], [])) for r in rows]
        return {"items": items}


@router.put("/pins/{pin_id}")
def upsert_anatomy_pin(pin_id: str, body: AnatomyPinUpsert, request: Request) -> dict[str, Any]:
    clean_id = pin_id.strip()
    if not clean_id or len(clean_id) > 128:
        raise AppError(ErrorCode.VALIDATION_ERROR, "無效的標記點 ID", {"pin_id": pin_id})

    now = utc_now()
    with session(request, write=True) as conn:
        if body.card_ids is not None:
            unique_card_ids = list(dict.fromkeys(body.card_ids))
            existing = _existing_card_id_set(conn, unique_card_ids)
            missing = [cid for cid in unique_card_ids if cid not in existing]
            if missing:
                raise AppError(
                    ErrorCode.NOT_FOUND,
                    "要綁定的卡片不存在",
                    {"missing_card_ids": missing},
                )

        _upsert_pin_row(conn, clean_id, body, now)

        if body.card_ids is not None:
            conn.execute("DELETE FROM anatomy_pin_cards WHERE pin_id = ?", (clean_id,))
            for cid in dict.fromkeys(body.card_ids):
                conn.execute(
                    "INSERT INTO anatomy_pin_cards (pin_id, card_id, created_at) VALUES (?, ?, ?)",
                    (clean_id, cid, now),
                )

        return _load_single_pin(conn, clean_id)


@router.delete("/pins/{pin_id}")
def delete_anatomy_pin(pin_id: str, request: Request) -> dict[str, bool]:
    with session(request, write=True) as conn:
        cur = conn.execute("DELETE FROM anatomy_pins WHERE id = ?", (pin_id,))
        return {"deleted": cur.rowcount > 0}


@router.post("/pins/import")
def import_anatomy_pins(body: AnatomyPinsImportRequest, request: Request) -> dict[str, Any]:
    now = utc_now()
    missing_card_bindings = 0

    with session(request, write=True) as conn:
        all_requested_cards: list[str] = []
        for item in body.pins:
            if item.card_ids:
                all_requested_cards.extend(item.card_ids)
        existing_cards = _existing_card_id_set(conn, all_requested_cards)

        for item in body.pins:
            item_updated = item.updated_at or now
            _upsert_pin_row(conn, item.id, item, item_updated)
            if item.card_ids is not None:
                conn.execute("DELETE FROM anatomy_pin_cards WHERE pin_id = ?", (item.id,))
                for cid in dict.fromkeys(item.card_ids):
                    if cid in existing_cards:
                        conn.execute(
                            "INSERT INTO anatomy_pin_cards (pin_id, card_id, created_at) VALUES (?, ?, ?)",
                            (item.id, cid, now),
                        )
                    else:
                        missing_card_bindings += 1

        rows = conn.execute(
            "SELECT * FROM anatomy_pins ORDER BY updated_at DESC, id ASC"
        ).fetchall()
        card_map = _load_card_ids_map(conn)
        items = [_row_to_pin_dict(r, card_map.get(r["id"], [])) for r in rows]

    return {
        "imported": len(body.pins),
        "missing_card_bindings": missing_card_bindings,
        "items": items,
    }