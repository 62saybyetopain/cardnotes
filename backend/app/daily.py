# 今日總結（日誌）：主題串的「盲寫 → 解鎖對照 → 完成」流程。
# 日誌獨立於卡片：不進卡片列表／搜尋／白板；與卡片只有兩處耦合——綁定（FK）與轉卡片（單向寫入 cards）。
# @depends-on db.py::DAILY_TABLES_DDL（欄位與 CHECK；狀態不變量同時由 CHECK 與本檔把關）
# @depends-on cards.py::sync_export / sync_overwrite（日誌表要納入備份與還原；欄位變動時三處一起改）
# @depends-on cards 資料表欄位（convert 直接 INSERT cards，欄位清單須與 cards.create_card 同步，並多寫 sources）
# @depends-on schemas.py::DailyStatus（值須等於 DDL 的 status CHECK）
# @depends-on schemas.py::DailyStreamKind（值須等於 DDL 的 kind CHECK）
import json
from datetime import date, datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Query, Request

from .activity import ActivityEventType, parse_activity_context, record_event, record_threshold_event
from .db import clear_tombstone, new_id, record_tombstone, session, utc_now
from .errors import AppError, ErrorCode
from .schemas import (
    CardType,
    CurationStatus,
    DailyChangeKind,
    DailyStatus,
    DailyStreamCreate,
    DailyStreamFinish,
    DailyStreamKind,
    DailyStreamPatch,
    DailyStreamUnlock,
    DailyStreamVersion,
)

router = APIRouter(prefix="/api/daily")
MAX_CHANGES = 500
MAX_ARCHIVE = 300


def _parse_day(raw: str) -> str:
    try:
        return date.fromisoformat(raw).isoformat()  # 回傳正規化字串，DDL 的 GLOB CHECK 才會成立
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"日期格式錯誤（需為 YYYY-MM-DD）：{raw}")


def _utc_bound(raw: str, name: str) -> str:
    """區間端點一律轉成與 utc_now() 同格式的 UTC 字串，才能與 created_at／updated_at 做字串比較。
    網址裡未編碼的「+」會變成空白而解析失敗：這裡直接報錯，不猜。"""
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"{name} 不是有效的 ISO 時間：{raw}")
    if dt.tzinfo is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"{name} 必須帶時區（例如結尾 Z 或 +09:00）")
    return dt.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _detail(conn, stream_id: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM daily_streams WHERE id = ?", (stream_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "主題串不存在", {"stream_id": stream_id})
    cards = conn.execute(
        """SELECT c.id, c.title FROM daily_stream_cards b JOIN cards c ON c.id = b.card_id
           WHERE b.stream_id = ? ORDER BY b.created_at, c.id""",
        (stream_id,),
    ).fetchall()
    return {**dict(row), "cards": [dict(c) for c in cards]}


def _load(conn, stream_id: str, expected_updated_at: Optional[str] = None) -> dict[str, Any]:
    cur = _detail(conn, stream_id)
    if expected_updated_at is not None and cur["updated_at"] != expected_updated_at:
        raise AppError(
            ErrorCode.STALE_VERSION,
            "這個主題串已在別處被修改，請重新載入後再儲存",
            {"current": cur},
        )
    return cur


def _ensure(row: dict[str, Any], allowed: tuple[DailyStatus, ...], action: str) -> None:
    if row["converted_card_id"] is not None:
        raise AppError(ErrorCode.INVALID_STATE, f"此主題串已轉為卡片，內容唯讀，無法{action}", {"stream_id": row["id"]})
    if row["status"] not in {s.value for s in allowed}:
        raise AppError(
            ErrorCode.INVALID_STATE,
            f"目前狀態為 {row['status']}，無法{action}",
            {"stream_id": row["id"], "status": row["status"]},
        )


def _ensure_card_kind(row: dict[str, Any], action: str) -> None:
    if row["kind"] != DailyStreamKind.CARD.value:
        raise AppError(ErrorCode.INVALID_STATE, f"靈感日記不適用{action}", {"stream_id": row["id"]})


@router.get("/streams")
def list_streams(request: Request, day: str = Query(...)):
    day = _parse_day(day)
    with session(request, write=False) as conn:
        ids = [r["id"] for r in conn.execute("SELECT id FROM daily_streams WHERE day = ? ORDER BY position", (day,))]
        return {"items": [_detail(conn, i) for i in ids]}


@router.get("/streams/range")
def list_streams_range(
    request: Request,
    from_day: Optional[str] = Query(None),
    to_day: Optional[str] = Query(None),
    kind: Optional[DailyStreamKind] = Query(None),
    q: str = Query(""),
    limit: int = Query(MAX_ARCHIVE, ge=1, le=MAX_ARCHIVE),
):
    parsed_from = _parse_day(from_day) if from_day else None
    parsed_to = _parse_day(to_day) if to_day else None
    if parsed_from and parsed_to and parsed_from > parsed_to:
        raise AppError(ErrorCode.VALIDATION_ERROR, "from_day 不可晚於 to_day")
    clauses: list[str] = []
    params: list[Any] = []
    if parsed_from:
        clauses.append("day >= ?")
        params.append(parsed_from)
    if parsed_to:
        clauses.append("day <= ?")
        params.append(parsed_to)
    if kind is not None:
        clauses.append("kind = ?")
        params.append(kind.value)
    kw = q.strip()
    if kw:
        esc = kw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{esc}%"
        clauses.append("(title LIKE ? ESCAPE '\\' OR recall_text LIKE ? ESCAPE '\\' OR review_text LIKE ? ESCAPE '\\')")
        params.extend([like, like, like])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with session(request, write=False) as conn:
        rows = conn.execute(
            f"SELECT id FROM daily_streams {where} ORDER BY day DESC, position ASC LIMIT ?",
            (*params, limit + 1),
        ).fetchall()
        items = [_detail(conn, r["id"]) for r in rows[:limit]]
    return {"items": items, "truncated": len(rows) > limit}


@router.post("/streams", status_code=201)
def create_stream(payload: DailyStreamCreate, request: Request):
    act = parse_activity_context(request)
    day = _parse_day(payload.day)
    kind = payload.kind
    if kind == DailyStreamKind.CARD and payload.review_text:
        raise AppError(ErrorCode.VALIDATION_ERROR, "卡片總結建立時不可直接填入對照內容")
    status = DailyStatus.DONE.value if kind == DailyStreamKind.JOURNAL else DailyStatus.RECALLING.value
    title = payload.title
    review_text = payload.review_text
    with session(request, write=True) as conn:
        sid, now = new_id(), utc_now()
        pos = conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 AS p FROM daily_streams WHERE day = ?", (day,)
        ).fetchone()["p"]
        conn.execute(
            """INSERT INTO daily_streams (id, day, position, kind, title, status, review_text, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (sid, day, pos, kind.value, title, status, review_text, now, now),
        )
        if kind == DailyStreamKind.JOURNAL:
            record_threshold_event(
                conn,
                ActivityEventType.JOURNAL_CREATED,
                "daily_stream",
                sid,
                "",
                review_text,
                origin=act.origin,
                device_id=act.device_id,
                occurred_at=now,
                meta={"title": title, "day": day},
            )
        return _detail(conn, sid)


@router.patch("/streams/{stream_id}")
def patch_stream(stream_id: str, payload: DailyStreamPatch, request: Request):
    act = parse_activity_context(request)
    if payload.title is None and payload.recall_text is None and payload.review_text is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")
    with session(request, write=True) as conn:
        row = _load(conn, stream_id, payload.expected_updated_at)
        _ensure(row, tuple(DailyStatus), "修改")
        is_journal = row["kind"] == DailyStreamKind.JOURNAL.value
        if is_journal:
            if payload.recall_text is not None:
                raise AppError(ErrorCode.INVALID_STATE, "靈感日記不包含盲寫欄位", {"stream_id": stream_id})
        else:
            # 盲寫只能在 recalling 改：解鎖後凍結，否則看過答案還能改寫「當初記得什麼」，認知落差的軌跡就失效
            if payload.recall_text is not None and row["status"] != DailyStatus.RECALLING.value:
                raise AppError(ErrorCode.INVALID_STATE, "解鎖後盲寫內容已凍結，無法修改", {"stream_id": stream_id})
            # 對照文字只能在 comparing 改：done 要先 reopen，recalling 還沒有階段 2
            if payload.review_text is not None and row["status"] != DailyStatus.COMPARING.value:
                raise AppError(ErrorCode.INVALID_STATE, "只有在對照階段可以修改對照內容", {"stream_id": stream_id})
        new_title = payload.title if payload.title is not None else row["title"]
        new_review = payload.review_text if payload.review_text is not None else row["review_text"]
        conn.execute(
            "UPDATE daily_streams SET title = ?, recall_text = ?, review_text = ?, updated_at = ? WHERE id = ?",
            (
                new_title,
                payload.recall_text if payload.recall_text is not None else row["recall_text"],
                new_review,
                utc_now(),
                stream_id,
            ),
        )
        if is_journal and payload.review_text is not None:
            record_threshold_event(
                conn,
                ActivityEventType.JOURNAL_CREATED,
                "daily_stream",
                stream_id,
                row["review_text"],
                new_review,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": new_title, "day": row["day"]},
            )
        return _detail(conn, stream_id)


@router.post("/streams/{stream_id}/unlock")
def unlock_stream(stream_id: str, payload: DailyStreamUnlock, request: Request):
    """同一個請求提交最終盲寫文字並翻狀態：凍結的就是送出的這一份。"""
    with session(request, write=True) as conn:
        row = _load(conn, stream_id, payload.expected_updated_at)
        _ensure_card_kind(row, "解鎖")
        _ensure(row, (DailyStatus.RECALLING,), "解鎖")
        now = utc_now()
        conn.execute(
            "UPDATE daily_streams SET status = ?, recall_text = ?, unlocked_at = ?, updated_at = ? WHERE id = ?",
            (DailyStatus.COMPARING.value, payload.recall_text, now, now, stream_id),
        )
        return _detail(conn, stream_id)


@router.post("/streams/{stream_id}/finish")
def finish_stream(stream_id: str, payload: DailyStreamFinish, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        row = _load(conn, stream_id, payload.expected_updated_at)
        _ensure_card_kind(row, "完成")
        _ensure(row, (DailyStatus.COMPARING,), "完成")
        conn.execute(
            "UPDATE daily_streams SET status = ?, review_text = ?, updated_at = ? WHERE id = ?",
            (DailyStatus.DONE.value, payload.review_text, utc_now(), stream_id),
        )
        record_event(
            conn,
            ActivityEventType.DAILY_REVIEW_DONE,
            "daily_stream",
            stream_id,
            origin=act.origin,
            device_id=act.device_id,
            meta={
                "title": row["title"],
                "day": row["day"],
                "has_recall": bool((row["recall_text"] or "").strip()),
                "peeked": row["peeked_at"] is not None,
            },
        )
        return _detail(conn, stream_id)


@router.post("/streams/{stream_id}/reopen")
def reopen_stream(stream_id: str, payload: DailyStreamVersion, request: Request):
    with session(request, write=True) as conn:
        row = _load(conn, stream_id, payload.expected_updated_at)
        _ensure_card_kind(row, "重新開啟")
        _ensure(row, (DailyStatus.DONE,), "重新開啟")
        conn.execute(
            "UPDATE daily_streams SET status = ?, updated_at = ? WHERE id = ?",
            (DailyStatus.COMPARING.value, utc_now(), stream_id),
        )
        return _detail(conn, stream_id)


@router.post("/streams/{stream_id}/peek")
def peek_stream(stream_id: str, request: Request):
    """記錄盲寫期間用過提示。只寫稽核欄位、不動 updated_at，避免與文字自動儲存互相製造版本衝突。"""
    with session(request, write=True) as conn:
        row = _load(conn, stream_id)
        _ensure_card_kind(row, "標記提示")
        _ensure(row, (DailyStatus.RECALLING,), "標記提示")
        conn.execute("UPDATE daily_streams SET peeked_at = COALESCE(peeked_at, ?) WHERE id = ?", (utc_now(), stream_id))
        return _detail(conn, stream_id)


@router.put("/streams/{stream_id}/cards/{card_id}")
def bind_card(stream_id: str, card_id: str, request: Request):
    """綁定不動 updated_at（同 peek 的理由）。盲寫期間不可綁：綁定需要看到卡片標題，會破壞盲寫。"""
    with session(request, write=True) as conn:
        row = _load(conn, stream_id)
        _ensure(row, (DailyStatus.COMPARING, DailyStatus.DONE), "綁定卡片")
        if conn.execute("SELECT 1 FROM cards WHERE id = ?", (card_id,)).fetchone() is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        conn.execute(
            "INSERT OR IGNORE INTO daily_stream_cards (stream_id, card_id, created_at) VALUES (?, ?, ?)",
            (stream_id, card_id, utc_now()),
        )
        clear_tombstone(conn, "daily_stream_card", f"{stream_id}|{card_id}")
        return _detail(conn, stream_id)


@router.delete("/streams/{stream_id}/cards/{card_id}")
def unbind_card(stream_id: str, card_id: str, request: Request):
    with session(request, write=True) as conn:
        row = _load(conn, stream_id)
        _ensure(row, (DailyStatus.COMPARING, DailyStatus.DONE), "解除綁定")
        cur = conn.execute("DELETE FROM daily_stream_cards WHERE stream_id = ? AND card_id = ?", (stream_id, card_id))
        if cur.rowcount > 0:
            record_tombstone(conn, "daily_stream_card", f"{stream_id}|{card_id}", f"{row['day']} {row['title']}".strip())
        return _detail(conn, stream_id)


@router.post("/streams/{stream_id}/convert")
def convert_stream(stream_id: str, payload: DailyStreamVersion, request: Request):
    """主題串 → 新卡片。出處寫進新卡片的 sources（文字快照）；不建 links、不放 card: 引用。
    冪等：已轉換就直接回傳，且先於版本檢查——重送時帶的是舊版本號，不能被誤報成衝突而掩蓋已成功的事實。"""
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        row = _load(conn, stream_id)
        if row["converted_card_id"] is not None:
            return row
        if row["updated_at"] != payload.expected_updated_at:
            raise AppError(ErrorCode.STALE_VERSION, "這個主題串已在別處被修改，請重新載入後再儲存", {"current": row})
        _ensure(row, (DailyStatus.DONE,), "轉成卡片")
        title = row["title"].strip()
        if not title:
            raise AppError(ErrorCode.VALIDATION_ERROR, "請先為主題串命名，卡片標題會沿用它", {"stream_id": stream_id})
        is_journal = row["kind"] == DailyStreamKind.JOURNAL.value
        if is_journal:
            body_text = row["review_text"].strip()
            if not body_text:
                raise AppError(ErrorCode.VALIDATION_ERROR, "靈感日記沒有任何內容，無法轉成卡片", {"stream_id": stream_id})
            source_label = f"靈感日記 {row['day']}｜{title}"
        else:
            sections = []
            if row["recall_text"].strip():
                sections.append("## 憑記憶提取\n\n" + row["recall_text"].strip())
            if row["review_text"].strip():
                sections.append("## 對照後補充\n\n" + row["review_text"].strip())
            if not sections:
                raise AppError(ErrorCode.VALIDATION_ERROR, "主題串沒有任何內容，無法轉成卡片", {"stream_id": stream_id})
            body_text = "\n\n".join(sections)
            source_label = f"今日總結 {row['day']}｜{title}"
        cid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO cards (id, title, body, card_type, curation_status, sources, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                cid,
                title,
                body_text,
                CardType.UNTYPED.value,
                CurationStatus.INBOX.value,
                json.dumps([source_label], ensure_ascii=False),
                now,
                now,
            ),
        )
        conn.execute(
            "UPDATE daily_streams SET converted_card_id = ?, updated_at = ? WHERE id = ?", (cid, now, stream_id)
        )
        record_event(
            conn,
            ActivityEventType.CARD_CREATED,
            "card",
            cid,
            origin=act.origin,
            device_id=act.device_id,
            occurred_at=now,
            meta={"title": title, "via": "daily_convert", "stream_id": stream_id},
        )
        return _detail(conn, stream_id)


@router.delete("/streams/{stream_id}")
def delete_stream(stream_id: str, request: Request):
    with session(request, write=True) as conn:
        row = _load(conn, stream_id)
        conn.execute("DELETE FROM daily_streams WHERE id = ?", (stream_id,))  # 綁定由外鍵連鎖刪除；已轉出的卡片不受影響
        record_tombstone(conn, "daily_stream", stream_id, f"{row['day']} {row['title']}".strip())
        return {"deleted": True}


@router.get("/changes")
def list_changes(request: Request, from_: str = Query(..., alias="from"), to: str = Query(...)):
    """區間 [from, to) 內建立或最後更新的卡片。依 updated_at 推算：只記得最後一次更新，
    且任何欄位變動（含標記已整理）都算，所以 kind 叫 updated 而非「修改」。"""
    lo, hi = _utc_bound(from_, "from"), _utc_bound(to, "to")
    if lo >= hi:
        raise AppError(ErrorCode.VALIDATION_ERROR, "from 必須早於 to")
    with session(request, write=False) as conn:
        rows = conn.execute(
            """SELECT id, title, body, card_type, created_at, updated_at FROM cards
               WHERE (created_at >= ? AND created_at < ?) OR (updated_at >= ? AND updated_at < ?)
               ORDER BY updated_at DESC LIMIT ?""",
            (lo, hi, lo, hi, MAX_CHANGES + 1),
        ).fetchall()
    items = [
        {**dict(r), "kind": (DailyChangeKind.NEW if lo <= r["created_at"] < hi else DailyChangeKind.UPDATED).value}
        for r in rows[:MAX_CHANGES]
    ]
    return {"items": items, "truncated": len(rows) > MAX_CHANGES}