# @depends-on db.py::ACTIVITY_TABLES_DDL (activity_events, activity_edit_accum, daily_snapshots, activity_meta)
# @depends-on schemas.py::DedupScope, ActivityOrigin (列舉值必須與本檔同步)
import calendar
import json
import logging
import re
import sqlite3
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from typing import Any, Optional

from fastapi import APIRouter, Query, Request

from .db import new_id, session, utc_now
from .errors import AppError, ErrorCode
from .schemas import (
    ActivityOrigin,
    ActivityPlanCreate,
    ActivityPlanPatch,
    ActivityPlanReset,
    ActivityRoutineCreate,
    ActivityRoutinePatch,
    ActivityRoutineToggle,
    ActivityTaskCreate,
    ActivityTaskPatch,
    DedupScope,
    PlanHorizon,
    PlanStatus,
    TaskCadence,
    TaskStatus,
)

logger = logging.getLogger("cardboard.activity")

router = APIRouter(prefix="/api/activity")

TZ_TW = timezone(timedelta(hours=8))
LOGICAL_DAY_OFFSET = timedelta(hours=4)
TEXT_THRESHOLD = 20
QUESTION_TITLE_THRESHOLD = 4
SNAPSHOT_REFRESH_MINUTES = 15

_WS_RE = re.compile(r"\s+")


class ActivityEventType(str, Enum):
    # L1 捕捉與輸入
    CARD_CREATED = "card_created"
    LITERATURE_CREATED = "literature_created"
    JOURNAL_CREATED = "journal_created"
    QUESTION_CREATED = "question_created"
    ROUTINE_COMPLETED = "routine_completed"
    # L2 整理與消化
    CARD_EDITED = "card_edited"
    LITERATURE_EDITED = "literature_edited"
    CARD_CURATED = "card_curated"
    CARD_TAGGED = "card_tagged"
    LITERATURE_CITED = "literature_cited"
    MINDMAP_EDITED = "mindmap_edited"
    QUESTION_ARCHIVED = "question_archived"
    TASK_COMPLETED = "task_completed"
    # L3 思考與連結
    LINK_CREATED = "link_created"
    LINK_CONFIRMED = "link_confirmed"
    LINK_REASON_ADDED = "link_reason_added"
    CARD_RELATION_SET = "card_relation_set"
    QUESTION_RELATION_CREATED = "question_relation_created"
    QUESTION_SPLITTING = "question_splitting"
    QUESTION_CONCLUDED = "question_concluded"
    PLAN_COMPLETED = "plan_completed"
    # L4 主動回想
    DAILY_REVIEW_DONE = "daily_review_done"


class ActivityAction(str, Enum):
    NOTE_PROMOTE = "note_promote"


# 單一來源：每個事件類型對應的去重範圍與認知層級
EVENT_SCOPE: dict[ActivityEventType, DedupScope] = {
    ActivityEventType.CARD_CREATED: DedupScope.ONCE,
    ActivityEventType.LITERATURE_CREATED: DedupScope.ONCE,
    ActivityEventType.JOURNAL_CREATED: DedupScope.ONCE,
    ActivityEventType.QUESTION_CREATED: DedupScope.ONCE,
    ActivityEventType.ROUTINE_COMPLETED: DedupScope.DAILY,
    ActivityEventType.CARD_EDITED: DedupScope.DAILY,
    ActivityEventType.LITERATURE_EDITED: DedupScope.DAILY,
    ActivityEventType.CARD_CURATED: DedupScope.ONCE,
    ActivityEventType.CARD_TAGGED: DedupScope.DAILY,
    ActivityEventType.LITERATURE_CITED: DedupScope.ONCE,
    ActivityEventType.MINDMAP_EDITED: DedupScope.DAILY,
    ActivityEventType.QUESTION_ARCHIVED: DedupScope.ONCE,
    ActivityEventType.TASK_COMPLETED: DedupScope.ONCE,
    ActivityEventType.LINK_CREATED: DedupScope.ONCE,
    ActivityEventType.LINK_CONFIRMED: DedupScope.ONCE,
    ActivityEventType.LINK_REASON_ADDED: DedupScope.ONCE,
    ActivityEventType.CARD_RELATION_SET: DedupScope.ONCE,
    ActivityEventType.QUESTION_RELATION_CREATED: DedupScope.ONCE,
    ActivityEventType.QUESTION_SPLITTING: DedupScope.ONCE,
    ActivityEventType.QUESTION_CONCLUDED: DedupScope.ONCE,
    ActivityEventType.PLAN_COMPLETED: DedupScope.ONCE,
    ActivityEventType.DAILY_REVIEW_DONE: DedupScope.ONCE,
}

EVENT_LEVEL: dict[ActivityEventType, int] = {
    ActivityEventType.CARD_CREATED: 1,
    ActivityEventType.LITERATURE_CREATED: 1,
    ActivityEventType.JOURNAL_CREATED: 1,
    ActivityEventType.QUESTION_CREATED: 1,
    ActivityEventType.ROUTINE_COMPLETED: 1,
    ActivityEventType.CARD_EDITED: 2,
    ActivityEventType.LITERATURE_EDITED: 2,
    ActivityEventType.CARD_CURATED: 2,
    ActivityEventType.CARD_TAGGED: 2,
    ActivityEventType.LITERATURE_CITED: 2,
    ActivityEventType.MINDMAP_EDITED: 2,
    ActivityEventType.QUESTION_ARCHIVED: 2,
    ActivityEventType.TASK_COMPLETED: 2,
    ActivityEventType.LINK_CREATED: 3,
    ActivityEventType.LINK_CONFIRMED: 3,
    ActivityEventType.LINK_REASON_ADDED: 3,
    ActivityEventType.CARD_RELATION_SET: 3,
    ActivityEventType.QUESTION_RELATION_CREATED: 3,
    ActivityEventType.QUESTION_SPLITTING: 3,
    ActivityEventType.QUESTION_CONCLUDED: 3,
    ActivityEventType.PLAN_COMPLETED: 3,
    ActivityEventType.DAILY_REVIEW_DONE: 4,
}

assert set(EVENT_SCOPE.keys()) == set(ActivityEventType), "EVENT_SCOPE 必須覆蓋所有 ActivityEventType"
assert set(EVENT_LEVEL.keys()) == set(ActivityEventType), "EVENT_LEVEL 必須覆蓋所有 ActivityEventType"

ACTION_DAY_CAPTURE_EVENTS: frozenset[ActivityEventType] = frozenset(
    {
        ActivityEventType.CARD_CREATED,
        ActivityEventType.LITERATURE_CREATED,
        ActivityEventType.JOURNAL_CREATED,
    }
)

HTTP_ALLOWED_ORIGINS: frozenset[ActivityOrigin] = frozenset(
    {
        ActivityOrigin.USER,
        ActivityOrigin.CODE_SYNC,
    }
)


@dataclass(frozen=True)
class ActivityContext:
    origin: ActivityOrigin = ActivityOrigin.USER
    action: Optional[ActivityAction] = None
    device_id: str = "pc"


def parse_activity_context(request: Request) -> ActivityContext:
    """從 HTTP Header 解析並白名單驗證來源與動作；非法值一律回 422 暴露錯誤。"""
    raw_origin = (request.headers.get("X-Activity-Origin") or "").strip()
    if not raw_origin:
        origin = ActivityOrigin.USER
    else:
        try:
            origin = ActivityOrigin(raw_origin)
        except ValueError:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"無效的 X-Activity-Origin：{raw_origin}",
                {"origin": raw_origin},
            ) from None
        if origin not in HTTP_ALLOWED_ORIGINS:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"HTTP 請求不允許指定 X-Activity-Origin={raw_origin}",
                {"origin": raw_origin},
            )

    raw_action = (request.headers.get("X-Activity-Action") or "").strip()
    if not raw_action:
        action = None
    else:
        try:
            action = ActivityAction(raw_action)
        except ValueError:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                f"無效的 X-Activity-Action：{raw_action}",
                {"action": raw_action},
            ) from None

    raw_dev = (request.headers.get("X-Device-Id") or "").strip()
    if len(raw_dev) > 64:
        raise AppError(ErrorCode.VALIDATION_ERROR, "X-Device-Id 長度不可超過 64 字元")
    device_id = raw_dev or "pc"

    return ActivityContext(origin=origin, action=action, device_id=device_id)


def strip_ws(text: Optional[str]) -> str:
    return _WS_RE.sub("", text or "")


def clean_len(text: Optional[str]) -> int:
    return len(strip_ws(text))


def diff_chars(old_text: Optional[str], new_text: Optional[str]) -> int:
    """去除所有空白後比對共同前綴與共同後綴，取剩餘區段長度較大者（O(n)）。"""
    a = strip_ws(old_text)
    b = strip_ws(new_text)
    if a == b:
        return 0
    la, lb = len(a), len(b)
    limit = min(la, lb)
    prefix = 0
    while prefix < limit and a[prefix] == b[prefix]:
        prefix += 1
    suffix = 0
    max_suffix = limit - prefix
    while suffix < max_suffix and a[la - 1 - suffix] == b[lb - 1 - suffix]:
        suffix += 1
    return max(la - prefix - suffix, lb - prefix - suffix)


def make_entity_key(*parts: str) -> str:
    for p in parts:
        if not p or "|" in p:
            raise ValueError(f"複合鍵欄位不可為空或包含 '|'：{p!r}")
    return "|".join(parts)


def parse_utc_iso(raw: str) -> datetime:
    dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def midnight_day_tw(occurred_at_iso: str) -> str:
    return parse_utc_iso(occurred_at_iso).astimezone(TZ_TW).date().isoformat()


def logical_day_tw(occurred_at_iso: str) -> str:
    return (parse_utc_iso(occurred_at_iso).astimezone(TZ_TW) - LOGICAL_DAY_OFFSET).date().isoformat()


@contextmanager
def _activity_savepoint(conn: sqlite3.Connection, trace_id: str):
    sp = f"sp_act_{uuid.uuid4().hex[:12]}"
    conn.execute(f"SAVEPOINT {sp}")
    try:
        yield
    except Exception:
        try:
            conn.execute(f"ROLLBACK TO SAVEPOINT {sp}")
            conn.execute(f"RELEASE SAVEPOINT {sp}")
        except sqlite3.Error:
            logger.error("活動記錄 SAVEPOINT 回滾失敗 trace_id=%s", trace_id, exc_info=True)
        logger.error("活動軌跡寫入失敗，已隔離回滾不影響主交易 trace_id=%s", trace_id, exc_info=True)
    else:
        conn.execute(f"RELEASE SAVEPOINT {sp}")


def record_event(
    conn: sqlite3.Connection,
    event_type: ActivityEventType,
    entity_type: str,
    entity_id: str,
    *,
    origin: ActivityOrigin = ActivityOrigin.USER,
    device_id: str = "pc",
    occurred_at: Optional[str] = None,
    meta: Optional[dict[str, Any]] = None,
) -> bool:
    """寫入一筆不可變事件（INSERT OR IGNORE 交由部分唯一索引去重），包在 SAVEPOINT 內。"""
    scope = EVENT_SCOPE[event_type]
    ts = occurred_at or utc_now()
    day = midnight_day_tw(ts)
    meta_json = json.dumps(meta or {}, ensure_ascii=False)
    trace_id = f"{event_type.value}:{entity_type}:{entity_id}:{origin.value}"
    inserted = False
    with _activity_savepoint(conn, trace_id):
        cur = conn.execute(
            """INSERT OR IGNORE INTO activity_events
               (id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (new_id(), day, ts, event_type.value, scope.value, entity_type, entity_id, origin.value, device_id, meta_json),
        )
        inserted = cur.rowcount > 0
    return inserted


def record_threshold_event(
    conn: sqlite3.Connection,
    event_type: ActivityEventType,
    entity_type: str,
    entity_id: str,
    old_text: Optional[str],
    new_text: Optional[str],
    *,
    threshold: int = TEXT_THRESHOLD,
    origin: ActivityOrigin = ActivityOrigin.USER,
    device_id: str = "pc",
    occurred_at: Optional[str] = None,
    meta: Optional[dict[str, Any]] = None,
) -> bool:
    """跨越門檻判定：僅當舊長度 < threshold <= 新長度時寫入事件。"""
    if clean_len(old_text) < threshold <= clean_len(new_text):
        return record_event(
            conn,
            event_type,
            entity_type,
            entity_id,
            origin=origin,
            device_id=device_id,
            occurred_at=occurred_at,
            meta=meta,
        )
    return False


def record_accum_edit(
    conn: sqlite3.Connection,
    event_type: ActivityEventType,
    entity_type: str,
    entity_id: str,
    delta_chars: int,
    *,
    force_trigger: bool = False,
    threshold: int = TEXT_THRESHOLD,
    origin: ActivityOrigin = ActivityOrigin.USER,
    device_id: str = "pc",
    occurred_at: Optional[str] = None,
    meta: Optional[dict[str, Any]] = None,
) -> bool:
    """本機編輯累計：達門檻當次觸發並寫入 activity_events，當日不重複觸發。"""
    if delta_chars <= 0 and not force_trigger:
        return False
    scope = EVENT_SCOPE[event_type]
    ts = occurred_at or utc_now()
    day = midnight_day_tw(ts)
    meta_json = json.dumps(meta or {}, ensure_ascii=False)
    trace_id = f"{event_type.value}:{entity_type}:{entity_id}:{origin.value}"
    inserted = False
    with _activity_savepoint(conn, trace_id):
        row = conn.execute(
            "SELECT accum_chars, triggered FROM activity_edit_accum WHERE day = ? AND entity_type = ? AND entity_id = ?",
            (day, entity_type, entity_id),
        ).fetchone()
        prev_chars = row["accum_chars"] if row is not None else 0
        was_triggered = bool(row["triggered"]) if row is not None else False
        next_chars = prev_chars + max(0, delta_chars)
        should_trigger = (not was_triggered) and (force_trigger or next_chars >= threshold)
        next_triggered = 1 if (was_triggered or should_trigger) else 0
        conn.execute(
            """INSERT INTO activity_edit_accum (day, entity_type, entity_id, accum_chars, triggered, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(day, entity_type, entity_id) DO UPDATE SET
                   accum_chars = excluded.accum_chars,
                   triggered = excluded.triggered,
                   updated_at = excluded.updated_at""",
            (day, entity_type, entity_id, next_chars, next_triggered, ts),
        )
        if should_trigger:
            cur = conn.execute(
                """INSERT OR IGNORE INTO activity_events
                   (id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    new_id(),
                    day,
                    ts,
                    event_type.value,
                    scope.value,
                    entity_type,
                    entity_id,
                    origin.value,
                    device_id,
                    meta_json,
                ),
            )
            inserted = cur.rowcount > 0
    return inserted


def ensure_backfill(conn: sqlite3.Connection) -> dict[str, Any]:
    """一次性回填既有有真實時間戳的資料（origin='backfill'）；冪等且完成後寫入標記避免重複掃描。"""
    if conn.execute("SELECT 1 FROM activity_meta WHERE key = 'backfill_v1_done'").fetchone() is not None:
        return {"ran": False, "inserted": 0}

    inserted = 0

    def _ins(etype: ActivityEventType, ent_type: str, ent_id: str, ts: str, meta_obj: dict[str, Any]) -> None:
        nonlocal inserted
        if not ts:
            return
        cur = conn.execute(
            """INSERT OR IGNORE INTO activity_events
               (id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pc', ?)""",
            (
                new_id(),
                midnight_day_tw(ts),
                ts,
                etype.value,
                EVENT_SCOPE[etype].value,
                ent_type,
                ent_id,
                ActivityOrigin.BACKFILL.value,
                json.dumps(meta_obj, ensure_ascii=False),
            ),
        )
        inserted += cur.rowcount

    for r in conn.execute("SELECT id, title, body, created_at FROM cards"):
        if clean_len(r["body"]) >= TEXT_THRESHOLD:
            _ins(ActivityEventType.CARD_CREATED, "card", r["id"], r["created_at"], {"title": r["title"], "via": "backfill"})

    for r in conn.execute("SELECT id, title, body, created_at FROM literature"):
        if clean_len(r["body"]) >= TEXT_THRESHOLD:
            _ins(ActivityEventType.LITERATURE_CREATED, "literature", r["id"], r["created_at"], {"title": r["title"]})

    for r in conn.execute("SELECT id, title, review_text, created_at FROM daily_streams WHERE kind = 'journal'"):
        if clean_len(r["review_text"]) >= TEXT_THRESHOLD:
            _ins(ActivityEventType.JOURNAL_CREATED, "daily_stream", r["id"], r["created_at"], {"title": r["title"]})

    for r in conn.execute(
        "SELECT bq.board_id, b.name, bq.created_at FROM board_questions bq JOIN boards b ON b.id = bq.board_id"
    ):
        if clean_len(r["name"]) >= QUESTION_TITLE_THRESHOLD:
            _ins(ActivityEventType.QUESTION_CREATED, "board", r["board_id"], r["created_at"], {"title": r["name"]})

    for r in conn.execute(
        """SELECT l.source_id, l.target_id, l.relation_type, l.created_at, s.title AS src_title, t.title AS dst_title
           FROM links l
           LEFT JOIN cards s ON s.id = l.source_id
           LEFT JOIN cards t ON t.id = l.target_id"""
    ):
        _ins(
            ActivityEventType.LINK_CREATED,
            "link",
            make_entity_key(r["source_id"], r["target_id"], r["relation_type"]),
            r["created_at"],
            {
                "source_title": r["src_title"] or "",
                "target_title": r["dst_title"] or "",
                "relation_type": r["relation_type"],
            },
        )

    for r in conn.execute(
        "SELECT id, title, recall_text, peeked_at, updated_at FROM daily_streams WHERE kind = 'card' AND status = 'done'"
    ):
        _ins(
            ActivityEventType.DAILY_REVIEW_DONE,
            "daily_stream",
            r["id"],
            r["updated_at"],
            {
                "title": r["title"],
                "has_recall": bool((r["recall_text"] or "").strip()),
                "peeked": r["peeked_at"] is not None,
            },
        )

    conn.execute(
        "INSERT OR REPLACE INTO activity_meta (key, value) VALUES ('backfill_v1_done', ?)",
        (utc_now(),),
    )
    return {"ran": True, "inserted": inserted}


def compute_stock_snapshot(conn: sqlite3.Connection) -> dict[str, int]:
    """唯讀計算知識庫當前存量結構指標。"""
    return {
        "total_cards": conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0],
        "curated_cards": conn.execute("SELECT COUNT(*) FROM cards WHERE curation_status = 'curated'").fetchone()[0],
        "typed_cards": conn.execute("SELECT COUNT(*) FROM cards WHERE card_type <> 'untyped'").fetchone()[0],
        "sourced_cards": conn.execute("SELECT COUNT(*) FROM cards WHERE sources <> '[]' AND sources <> ''").fetchone()[0],
        "orphan_cards": conn.execute(
            "SELECT COUNT(*) FROM cards c WHERE NOT EXISTS (SELECT 1 FROM links l WHERE l.source_id = c.id OR l.target_id = c.id)"
        ).fetchone()[0],
        "total_links": conn.execute("SELECT COUNT(*) FROM links").fetchone()[0],
        "confirmed_links": conn.execute("SELECT COUNT(*) FROM links WHERE status = 'confirmed'").fetchone()[0],
        "hypothesis_links": conn.execute("SELECT COUNT(*) FROM links WHERE status = 'hypothesis'").fetchone()[0],
        "reasoned_links": conn.execute("SELECT COUNT(*) FROM links WHERE TRIM(reason) <> ''").fetchone()[0],
        "relation_cards": conn.execute("SELECT COUNT(*) FROM card_relations").fetchone()[0],
        "total_tags": conn.execute("SELECT COUNT(*) FROM tags").fetchone()[0],
        "defined_tags": conn.execute("SELECT COUNT(*) FROM tags WHERE TRIM(definition) <> ''").fetchone()[0],
        "total_literature": conn.execute("SELECT COUNT(*) FROM literature").fetchone()[0],
        "cited_literature": conn.execute("SELECT COUNT(DISTINCT literature_id) FROM card_literature").fetchone()[0],
        "total_questions": conn.execute("SELECT COUNT(*) FROM board_questions").fetchone()[0],
        "concluded_questions": conn.execute("SELECT COUNT(*) FROM board_questions WHERE status = 'concluded'").fetchone()[0],
        "total_mind_nodes": conn.execute("SELECT COUNT(*) FROM mind_nodes").fetchone()[0],
        "daily_reviews_done": conn.execute(
            "SELECT COUNT(*) FROM daily_streams WHERE kind = 'card' AND status = 'done'"
        ).fetchone()[0],
        "journals_count": conn.execute("SELECT COUNT(*) FROM daily_streams WHERE kind = 'journal'").fetchone()[0],
    }


def write_daily_snapshot(
    conn: sqlite3.Connection,
    stock: dict[str, int],
    target_day: Optional[str] = None,
    captured_at: Optional[str] = None,
) -> bool:
    """寫入每日快照：今日列可覆寫，過往列凍結（已存在則不覆寫）。"""
    ts = captured_at or utc_now()
    today = midnight_day_tw(ts)
    day = target_day or today
    if day != today:
        if conn.execute("SELECT 1 FROM daily_snapshots WHERE day = ?", (day,)).fetchone() is not None:
            return False
    conn.execute(
        """INSERT OR REPLACE INTO daily_snapshots (
               day, captured_at, total_cards, curated_cards, typed_cards, sourced_cards, orphan_cards,
               total_links, confirmed_links, hypothesis_links, reasoned_links, relation_cards,
               total_tags, defined_tags, total_literature, cited_literature,
               total_questions, concluded_questions, total_mind_nodes, daily_reviews_done, journals_count
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            day,
            ts,
            stock["total_cards"],
            stock["curated_cards"],
            stock["typed_cards"],
            stock["sourced_cards"],
            stock["orphan_cards"],
            stock["total_links"],
            stock["confirmed_links"],
            stock["hypothesis_links"],
            stock["reasoned_links"],
            stock["relation_cards"],
            stock["total_tags"],
            stock["defined_tags"],
            stock["total_literature"],
            stock["cited_literature"],
            stock["total_questions"],
            stock["concluded_questions"],
            stock["total_mind_nodes"],
            stock["daily_reviews_done"],
            stock["journals_count"],
        ),
    )
    return True


@router.get("/summary")
def get_activity_summary(
    request: Request,
    days: int = Query(365, ge=7, le=1825),
    include_code_sync: bool = Query(False),
):
    now_iso = utc_now()
    today_midnight = midnight_day_tw(now_iso)
    cur_logical_str = logical_day_tw(now_iso)
    cur_logical_date = datetime.strptime(cur_logical_str, "%Y-%m-%d").date()
    start_logical_date = cur_logical_date - timedelta(days=days - 1)
    start_logical_str = start_logical_date.isoformat()

    need_snapshot_write = False
    stock: dict[str, int] = {}

    with session(request, write=False) as conn:
        snap_row = conn.execute("SELECT captured_at FROM daily_snapshots WHERE day = ?", (today_midnight,)).fetchone()
        if snap_row is None:
            need_snapshot_write = True
        else:
            age = parse_utc_iso(now_iso) - parse_utc_iso(snap_row["captured_at"])
            if age >= timedelta(minutes=SNAPSHOT_REFRESH_MINUTES):
                need_snapshot_write = True

        stock = compute_stock_snapshot(conn)

        sql = """SELECT id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta
                 FROM activity_events"""
        params: list[Any] = []
        if not include_code_sync:
            sql += " WHERE origin <> ?"
            params.append(ActivityOrigin.CODE_SYNC.value)
        sql += " ORDER BY occurred_at ASC, id ASC"
        raw_rows = conn.execute(sql, params).fetchall()

        snapshots = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM daily_snapshots ORDER BY day ASC"
            ).fetchall()
        ]

    if need_snapshot_write:
        with session(request, write=True) as wconn:
            write_daily_snapshot(wconn, stock, today_midnight, now_iso)
        # 更新回傳清單中的今日快照
        today_entry = {"day": today_midnight, "captured_at": now_iso, **stock}
        if snapshots and snapshots[-1]["day"] == today_midnight:
            snapshots[-1] = today_entry
        else:
            snapshots.append(today_entry)

    # 讀取層換算邏輯日並依 (logical_day, event_type, entity_id) 去重（保留最早一筆）
    deduped: dict[tuple[str, str, str], dict[str, Any]] = {}
    for r in raw_rows:
        try:
            etype = ActivityEventType(r["event_type"])
        except ValueError:
            continue
        lday = logical_day_tw(r["occurred_at"])
        key = (lday, etype.value, r["entity_id"])
        if key not in deduped:
            try:
                meta_obj = json.loads(r["meta"]) if r["meta"] else {}
            except ValueError:
                meta_obj = {}
            deduped[key] = {
                "id": r["id"],
                "logical_day": lday,
                "occurred_at": r["occurred_at"],
                "event_type": etype.value,
                "level": EVENT_LEVEL[etype],
                "entity_type": r["entity_type"],
                "entity_id": r["entity_id"],
                "origin": r["origin"],
                "meta": meta_obj,
                "_enum": etype,
            }

    # 同邏輯日抑制：當日已有 card_created 的卡片，不重複計入 card_edited
    created_cards_by_day = {
        (lday, ev["entity_id"])
        for (lday, etype_val, _), ev in deduped.items()
        if etype_val == ActivityEventType.CARD_CREATED.value
    }

    by_day: dict[str, list[dict[str, Any]]] = {}
    for (lday, etype_val, _), ev in deduped.items():
        if etype_val == ActivityEventType.CARD_EDITED.value and (lday, ev["entity_id"]) in created_cards_by_day:
            continue
        by_day.setdefault(lday, []).append(ev)

    daily_list: list[dict[str, Any]] = []
    action_days_set: set[str] = set()
    for lday in sorted(by_day.keys()):
        evs = by_day[lday]
        l1 = sum(1 for e in evs if e["level"] == 1)
        l2 = sum(1 for e in evs if e["level"] == 2)
        l3 = sum(1 for e in evs if e["level"] == 3)
        l4 = sum(1 for e in evs if e["level"] == 4)
        is_action = any(e["level"] >= 2 or e["_enum"] in ACTION_DAY_CAPTURE_EVENTS for e in evs)
        if is_action:
            action_days_set.add(lday)
        if start_logical_str <= lday <= cur_logical_str:
            daily_list.append(
                {
                    "day": lday,
                    "l1_count": l1,
                    "l2_count": l2,
                    "l3_count": l3,
                    "l4_count": l4,
                    "total_count": len(evs),
                    "is_action_day": is_action,
                    "events": [{k: v for k, v in e.items() if k != "_enum"} for e in evs],
                }
            )

    # 週行動天數 N/7（週一至週日，以邏輯日計算）
    week_start = cur_logical_date - timedelta(days=cur_logical_date.weekday())
    weeks: list[dict[str, Any]] = []
    for w in range(7, -1, -1):
        ws = week_start - timedelta(weeks=w)
        we = ws + timedelta(days=6)
        active = sum(
            1
            for offset in range(7)
            if (ws + timedelta(days=offset)).isoformat() in action_days_set
        )
        weeks.append(
            {
                "week_start": ws.isoformat(),
                "week_end": we.isoformat(),
                "action_days": active,
                "target_days": 7,
            }
        )

    return {
        "current_logical_day": cur_logical_str,
        "days": daily_list,
        "current_week": weeks[-1],
        "recent_weeks": weeks,
        "snapshots": snapshots,
        "stock": stock,
    }


@router.get("/flashback")
def get_activity_flashback(request: Request, limit: int = Query(5, ge=1, le=20)):
    """回望：去年／往年同日軌跡與隨機重溫舊卡。"""
    now_iso = utc_now()
    cur_logical_str = logical_day_tw(now_iso)
    cur_year = cur_logical_str[:4]
    mm_dd = cur_logical_str[5:]

    with session(request, write=False) as conn:
        rows = conn.execute(
            """SELECT id, occurred_at, event_type, entity_type, entity_id, origin, meta
               FROM activity_events
               WHERE origin <> ?
               ORDER BY occurred_at ASC""",
            (ActivityOrigin.CODE_SYNC.value,),
        ).fetchall()

        on_this_day: list[dict[str, Any]] = []
        for r in rows:
            lday = logical_day_tw(r["occurred_at"])
            if lday[:4] < cur_year and lday[5:] == mm_dd:
                try:
                    meta_obj = json.loads(r["meta"]) if r["meta"] else {}
                except ValueError:
                    meta_obj = {}
                on_this_day.append(
                    {
                        "id": r["id"],
                        "logical_day": lday,
                        "occurred_at": r["occurred_at"],
                        "event_type": r["event_type"],
                        "entity_type": r["entity_type"],
                        "entity_id": r["entity_id"],
                        "meta": meta_obj,
                    }
                )

        cutoff_iso = (parse_utc_iso(now_iso) - timedelta(days=14)).isoformat(timespec="microseconds")
        old_cards = conn.execute(
            """SELECT id, title, substr(body, 1, 140) AS snippet, curation_status, created_at, updated_at
               FROM cards
               WHERE created_at <= ? AND LENGTH(TRIM(body)) >= ?
               ORDER BY RANDOM()
               LIMIT ?""",
            (cutoff_iso, TEXT_THRESHOLD, limit),
        ).fetchall()

    return {
        "current_logical_day": cur_logical_str,
        "on_this_day": on_this_day[: limit * 3],
        "revisit_cards": [dict(c) for c in old_cards],
    }


def _iso_week_key(day_str: str) -> str:
    iso = date.fromisoformat(day_str).isocalendar()
    return f"{iso.year:04d}-W{iso.week:02d}"


def _parse_optional_day(raw: str, field_name: str) -> str:
    val = raw.strip()
    if not val:
        return ""
    try:
        return date.fromisoformat(val).isoformat()
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"{field_name} 不是有效的日期（需 YYYY-MM-DD）：{raw}")


def _parse_period_key(cadence: TaskCadence, raw: str) -> str:
    val = raw.strip()
    if cadence == TaskCadence.DAY:
        try:
            return date.fromisoformat(val).isoformat()
        except ValueError:
            raise AppError(ErrorCode.VALIDATION_ERROR, f"日任務週期格式錯誤（需 YYYY-MM-DD）：{raw}")
    if cadence == TaskCadence.MONTH:
        m = re.fullmatch(r"(\d{4})-(\d{2})", val)
        if not m or not (1 <= int(m.group(2)) <= 12):
            raise AppError(ErrorCode.VALIDATION_ERROR, f"月任務週期格式錯誤（需 YYYY-MM）：{raw}")
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}"
    m = re.fullmatch(r"(\d{4})-W(\d{2})", val)
    if not m:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"週任務週期格式錯誤（需 YYYY-Www）：{raw}")
    year, week = int(m.group(1)), int(m.group(2))
    try:
        date.fromisocalendar(year, week, 1)
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"週任務週次無效：{raw}")
    return f"{year:04d}-W{week:02d}"


_PLAN_SELECT = """
    SELECT p.id, p.title, p.horizon, p.status, p.target_day, p.created_at, p.closed_at,
           (SELECT COUNT(*) FROM activity_tasks t WHERE t.plan_id = p.id AND t.status = 'todo') AS todo_count,
           (SELECT COUNT(*) FROM activity_tasks t WHERE t.plan_id = p.id AND t.status = 'done') AS done_count,
           (SELECT COUNT(*) FROM activity_tasks t WHERE t.plan_id = p.id AND t.status = 'dropped') AS dropped_count
    FROM activity_plans p
"""

def _parse_remind_at(raw: str, field_name: str) -> str:
    val = raw.strip()
    try:
        dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
    except ValueError:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"{field_name} 不是有效的 ISO 時間：{raw}")
    if dt.tzinfo is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"{field_name} 必須包含時區資訊（如 Z 或 +08:00）：{raw}")
    return dt.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _shift_remind_at(remind_at_iso: str, cadence: TaskCadence, old_period: str, new_period: str) -> str:
    old_local = parse_utc_iso(remind_at_iso).astimezone(TZ_TW)
    if cadence == TaskCadence.DAY:
        delta_days = (date.fromisoformat(new_period) - date.fromisoformat(old_period)).days
        shifted = old_local + timedelta(days=delta_days)
    elif cadence == TaskCadence.WEEK:
        y1, w1 = int(old_period[:4]), int(old_period[6:8])
        y2, w2 = int(new_period[:4]), int(new_period[6:8])
        delta_days = (date.fromisocalendar(y2, w2, 1) - date.fromisocalendar(y1, w1, 1)).days
        shifted = old_local + timedelta(days=delta_days)
    else:
        y1, m1 = int(old_period[:4]), int(old_period[5:7])
        y2, m2 = int(new_period[:4]), int(new_period[5:7])
        delta_months = (y2 - y1) * 12 + (m2 - m1)
        total_m = (old_local.year * 12 + (old_local.month - 1)) + delta_months
        ty, tm = divmod(total_m, 12)
        tm += 1
        max_day = calendar.monthrange(ty, tm)[1]
        shifted = old_local.replace(year=ty, month=tm, day=min(old_local.day, max_day))
    return shifted.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _routine_scheduled_utc(logical_day: str, remind_time: str) -> datetime:
    hh, mm = map(int, remind_time.split(":"))
    d = date.fromisoformat(logical_day)
    if hh < 4:
        d = d + timedelta(days=1)
    return datetime(d.year, d.month, d.day, hh, mm, tzinfo=TZ_TW).astimezone(timezone.utc)


_TASK_SELECT = """
    SELECT t.id, t.plan_id, t.title, t.cadence, t.period_key, t.original_period,
           t.postpone_count, t.status, t.created_at, t.completed_at,
           t.remind_at, t.remind_acked_at,
           p.title AS plan_title, p.horizon AS plan_horizon, p.status AS plan_status
    FROM activity_tasks t
    LEFT JOIN activity_plans p ON p.id = t.plan_id
"""


def _plan_detail(conn: sqlite3.Connection, plan_id: str) -> dict[str, Any]:
    row = conn.execute(_PLAN_SELECT + " WHERE p.id = ?", (plan_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "計畫不存在", {"plan_id": plan_id})
    return dict(row)


def _task_detail(conn: sqlite3.Connection, task_id: str) -> dict[str, Any]:
    row = conn.execute(_TASK_SELECT + " WHERE t.id = ?", (task_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "任務不存在", {"task_id": task_id})
    return dict(row)


def _require_active_plan(conn: sqlite3.Connection, plan_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM activity_plans WHERE id = ?", (plan_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "計畫不存在", {"plan_id": plan_id})
    if row["status"] != PlanStatus.ACTIVE.value:
        raise AppError(ErrorCode.INVALID_STATE, "只能將任務掛在進行中的計畫底下", {"plan_id": plan_id, "status": row["status"]})
    return row


_ROUTINE_SELECT = """
    SELECT r.id, r.plan_id, r.title, r.created_at, r.archived_at,
           r.remind_time, r.remind_acked_day, r.remind_snooze_until,
           p.title AS plan_title, p.horizon AS plan_horizon, p.status AS plan_status
    FROM activity_routines r
    JOIN activity_plans p ON p.id = r.plan_id
"""


@router.get("/reminders/due")
def list_due_activity_reminders(request: Request):
    now_iso = utc_now()
    now_dt = parse_utc_iso(now_iso)
    cur_logical = logical_day_tw(now_iso)
    items: list[dict[str, Any]] = []
    with session(request, write=False) as conn:
        task_rows = conn.execute(
            _TASK_SELECT
            + """ WHERE t.status = 'todo'
                    AND t.remind_at IS NOT NULL
                    AND t.remind_acked_at IS NULL
                    AND (p.status IS NULL OR p.status <> 'archived')"""
        ).fetchall()
        for t in task_rows:
            due_dt = parse_utc_iso(t["remind_at"])
            if due_dt <= now_dt:
                items.append(
                    {
                        "kind": "task",
                        "id": t["id"],
                        "title": t["title"],
                        "plan_title": t["plan_title"],
                        "cadence": t["cadence"],
                        "period_key": t["period_key"],
                        "scheduled_at": t["remind_at"],
                        "effective_due_at": t["remind_at"],
                        "remind_time": None,
                    }
                )

        routine_rows = conn.execute(
            _ROUTINE_SELECT
            + """ WHERE r.archived_at IS NULL
                    AND p.status = 'active'
                    AND r.remind_time IS NOT NULL
                    AND (r.remind_acked_day IS NULL OR r.remind_acked_day <> ?)
                    AND NOT EXISTS (
                        SELECT 1 FROM activity_routine_logs l
                        WHERE l.routine_id = r.id AND l.day = ?
                    )""",
            (cur_logical, cur_logical),
        ).fetchall()
        for r in routine_rows:
            sched_dt = _routine_scheduled_utc(cur_logical, r["remind_time"])
            effective_dt = sched_dt
            if r["remind_snooze_until"]:
                snooze_dt = parse_utc_iso(r["remind_snooze_until"])
                if snooze_dt > effective_dt:
                    effective_dt = snooze_dt
            if effective_dt <= now_dt:
                items.append(
                    {
                        "kind": "routine",
                        "id": r["id"],
                        "title": r["title"],
                        "plan_title": r["plan_title"],
                        "cadence": None,
                        "period_key": cur_logical,
                        "scheduled_at": sched_dt.isoformat(timespec="microseconds"),
                        "effective_due_at": effective_dt.isoformat(timespec="microseconds"),
                        "remind_time": r["remind_time"],
                    }
                )
    items.sort(key=lambda it: (it["effective_due_at"], it["kind"], it["id"]))
    return {
        "server_now": now_iso,
        "current_logical_day": cur_logical,
        "items": items,
    }


def _week_bounds(day_str: str) -> tuple[str, str]:
    d = date.fromisoformat(day_str)
    mon = d - timedelta(days=d.weekday())
    sun = mon + timedelta(days=6)
    return mon.isoformat(), sun.isoformat()


def _hydrate_routines(
    conn: sqlite3.Connection,
    rows: list[sqlite3.Row],
    target_day: str,
) -> list[dict[str, Any]]:
    if not rows:
        return []
    wk_start, wk_end = _week_bounds(target_day)
    rids = [r["id"] for r in rows]
    placeholders = ",".join("?" for _ in rids)
    log_rows = conn.execute(
        f"""SELECT routine_id, day FROM activity_routine_logs
            WHERE routine_id IN ({placeholders}) AND day BETWEEN ? AND ?""",
        (*rids, wk_start, wk_end),
    ).fetchall()
    logs_by_rid: dict[str, set[str]] = {}
    for lr in log_rows:
        logs_by_rid.setdefault(lr["routine_id"], set()).add(lr["day"])
    out: list[dict[str, Any]] = []
    for r in rows:
        logged = logs_by_rid.get(r["id"], set())
        out.append(
            {
                **dict(r),
                "done_today": target_day in logged,
                "week_done_days": len(logged),
            }
        )
    return out


def _routine_detail(conn: sqlite3.Connection, routine_id: str, target_day: str) -> dict[str, Any]:
    row = conn.execute(_ROUTINE_SELECT + " WHERE r.id = ?", (routine_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "每日維持項不存在", {"routine_id": routine_id})
    return _hydrate_routines(conn, [row], target_day)[0]


@router.get("/plans")
def list_activity_plans(request: Request):
    cur_logical = logical_day_tw(utc_now())
    with session(request, write=False) as conn:
        plans = [
            dict(r)
            for r in conn.execute(
                _PLAN_SELECT
                + """ ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,
                               CASE p.horizon WHEN 'short' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END,
                               p.created_at DESC"""
            ).fetchall()
        ]
        tasks = [
            dict(r)
            for r in conn.execute(
                _TASK_SELECT
                + " ORDER BY CASE t.status WHEN 'todo' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, t.period_key ASC, t.created_at ASC"
            ).fetchall()
        ]
        routine_rows = conn.execute(
            _ROUTINE_SELECT
            + " ORDER BY CASE WHEN r.archived_at IS NULL THEN 0 ELSE 1 END, r.created_at ASC"
        ).fetchall()
        routines = _hydrate_routines(conn, routine_rows, cur_logical)
    overdue_day_tasks = [
        t
        for t in tasks
        if t["cadence"] == TaskCadence.DAY.value
        and t["status"] == TaskStatus.TODO.value
        and t["period_key"] < cur_logical
        and t["plan_status"] != PlanStatus.ARCHIVED.value
    ]
    return {
        "current_logical_day": cur_logical,
        "current_week": _iso_week_key(cur_logical),
        "current_month": cur_logical[:7],
        "plans": plans,
        "tasks": tasks,
        "overdue_day_tasks": overdue_day_tasks,
        "routines": routines,
    }


@router.post("/plans", status_code=201)
def create_activity_plan(payload: ActivityPlanCreate, request: Request):
    parse_activity_context(request)
    target_day = _parse_optional_day(payload.target_day, "target_day")
    with session(request, write=True) as conn:
        pid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO activity_plans (id, title, horizon, status, target_day, created_at, closed_at)
               VALUES (?, ?, ?, 'active', ?, ?, NULL)""",
            (pid, payload.title, payload.horizon.value, target_day, now),
        )
        return _plan_detail(conn, pid)


@router.patch("/plans/{plan_id}")
def patch_activity_plan(plan_id: str, payload: ActivityPlanPatch, request: Request):
    act = parse_activity_context(request)
    if payload.title is None and payload.horizon is None and payload.target_day is None and payload.status is None:
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")
    target_day_clean = _parse_optional_day(payload.target_day, "target_day") if payload.target_day is not None else None
    with session(request, write=True) as conn:
        row = conn.execute("SELECT * FROM activity_plans WHERE id = ?", (plan_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "計畫不存在", {"plan_id": plan_id})
        new_title = payload.title if payload.title is not None else row["title"]
        new_horizon = payload.horizon.value if payload.horizon is not None else row["horizon"]
        new_target_day = target_day_clean if target_day_clean is not None else row["target_day"]
        new_status = payload.status.value if payload.status is not None else row["status"]
        now = utc_now()
        if new_status == PlanStatus.ACTIVE.value:
            new_closed_at = None
        elif row["status"] == new_status:
            new_closed_at = row["closed_at"]
        else:
            new_closed_at = now
        conn.execute(
            """UPDATE activity_plans SET title = ?, horizon = ?, target_day = ?, status = ?, closed_at = ?
               WHERE id = ?""",
            (new_title, new_horizon, new_target_day, new_status, new_closed_at, plan_id),
        )
        if row["status"] != PlanStatus.ARCHIVED.value and new_status == PlanStatus.ARCHIVED.value:
            conn.execute(
                "UPDATE activity_tasks SET status = 'dropped' WHERE plan_id = ? AND status = 'todo'",
                (plan_id,),
            )
        if row["status"] == PlanStatus.ACTIVE.value and new_status != PlanStatus.ACTIVE.value:
            conn.execute(
                "UPDATE activity_routines SET archived_at = ? WHERE plan_id = ? AND archived_at IS NULL",
                (now, plan_id),
            )
        if row["status"] != PlanStatus.COMPLETED.value and new_status == PlanStatus.COMPLETED.value:
            record_event(
                conn,
                ActivityEventType.PLAN_COMPLETED,
                "plan",
                plan_id,
                origin=act.origin,
                device_id=act.device_id,
                occurred_at=now,
                meta={"title": new_title, "horizon": new_horizon},
            )
        return _plan_detail(conn, plan_id)


@router.post("/plans/{plan_id}/reset")
def reset_activity_plan(plan_id: str, payload: ActivityPlanReset, request: Request):
    parse_activity_context(request)
    target_day_clean = _parse_optional_day(payload.target_day, "target_day") if payload.target_day is not None else None
    with session(request, write=True) as conn:
        old = conn.execute("SELECT * FROM activity_plans WHERE id = ?", (plan_id,)).fetchone()
        if old is None:
            raise AppError(ErrorCode.NOT_FOUND, "計畫不存在", {"plan_id": plan_id})
        if old["status"] != PlanStatus.ACTIVE.value:
            raise AppError(ErrorCode.INVALID_STATE, "只有進行中的計畫可以封存並重設", {"plan_id": plan_id, "status": old["status"]})
        now = utc_now()
        new_pid = new_id()
        new_title = payload.title if payload.title is not None else old["title"]
        new_horizon = payload.horizon.value if payload.horizon is not None else old["horizon"]
        new_target_day = target_day_clean if target_day_clean is not None else old["target_day"]

        conn.execute(
            "UPDATE activity_plans SET status = 'archived', closed_at = ? WHERE id = ?",
            (now, plan_id),
        )
        conn.execute(
            """INSERT INTO activity_plans (id, title, horizon, status, target_day, created_at, closed_at)
               VALUES (?, ?, ?, 'active', ?, ?, NULL)""",
            (new_pid, new_title, new_horizon, new_target_day, now),
        )
        old_todos = conn.execute(
            "SELECT title, cadence, period_key, remind_at FROM activity_tasks WHERE plan_id = ? AND status = 'todo' ORDER BY created_at ASC",
            (plan_id,),
        ).fetchall()
        conn.execute(
            "UPDATE activity_tasks SET status = 'dropped' WHERE plan_id = ? AND status = 'todo'",
            (plan_id,),
        )
        old_routines = conn.execute(
            "SELECT title, remind_time FROM activity_routines WHERE plan_id = ? AND archived_at IS NULL ORDER BY created_at ASC",
            (plan_id,),
        ).fetchall()
        conn.execute(
            "UPDATE activity_routines SET archived_at = ? WHERE plan_id = ? AND archived_at IS NULL",
            (now, plan_id),
        )
        carried = 0
        carried_routines = 0
        if payload.carry_over_todos:
            for t in old_todos:
                conn.execute(
                    """INSERT INTO activity_tasks
                       (id, plan_id, title, cadence, period_key, original_period, postpone_count, status, created_at, completed_at, remind_at, remind_acked_at)
                       VALUES (?, ?, ?, ?, ?, ?, 0, 'todo', ?, NULL, ?, NULL)""",
                    (new_id(), new_pid, t["title"], t["cadence"], t["period_key"], t["period_key"], now, t["remind_at"]),
                )
                carried += 1
            if new_horizon in (PlanHorizon.MID.value, PlanHorizon.LONG.value):
                for rt in old_routines:
                    conn.execute(
                        """INSERT INTO activity_routines
                           (id, plan_id, title, created_at, archived_at, remind_time, remind_acked_day, remind_snooze_until)
                           VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL)""",
                        (new_id(), new_pid, rt["title"], now, rt["remind_time"]),
                    )
                    carried_routines += 1
        return {
            "archived_plan": _plan_detail(conn, plan_id),
            "new_plan": _plan_detail(conn, new_pid),
            "carried_count": carried,
            "carried_routines": carried_routines,
        }


@router.post("/plans/reset-all")
def reset_all_activity_plans(request: Request):
    parse_activity_context(request)
    with session(request, write=True) as conn:
        now = utc_now()
        cur_p = conn.execute(
            "UPDATE activity_plans SET status = 'archived', closed_at = ? WHERE status = 'active'",
            (now,),
        )
        cur_t = conn.execute(
            "UPDATE activity_tasks SET status = 'dropped' WHERE status = 'todo'"
        )
        cur_r = conn.execute(
            "UPDATE activity_routines SET archived_at = ? WHERE archived_at IS NULL",
            (now,),
        )
        return {
            "archived_plans": cur_p.rowcount,
            "dropped_tasks": cur_t.rowcount,
            "archived_routines": cur_r.rowcount,
        }


@router.delete("/plans/{plan_id}")
def delete_activity_plan(plan_id: str, request: Request):
    parse_activity_context(request)
    with session(request, write=True) as conn:
        cur = conn.execute("DELETE FROM activity_plans WHERE id = ?", (plan_id,))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "計畫不存在", {"plan_id": plan_id})
        return {"deleted": True}


@router.get("/tasks")
def list_activity_tasks(
    request: Request,
    day: Optional[str] = Query(None),
    include_dropped: bool = Query(False),
):
    clauses: list[str] = []
    params: list[Any] = []
    parsed_day: Optional[str] = None
    if day is not None:
        parsed_day = _parse_period_key(TaskCadence.DAY, day)
        clauses.append("t.cadence = 'day' AND t.period_key = ?")
        params.append(parsed_day)
    if not include_dropped:
        clauses.append("t.status <> 'dropped'")
    where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
    routines_for_day: list[dict[str, Any]] = []
    with session(request, write=False) as conn:
        rows = conn.execute(
            _TASK_SELECT
            + where
            + " ORDER BY CASE t.status WHEN 'todo' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, t.created_at ASC",
            params,
        ).fetchall()
        if parsed_day is not None:
            all_r = conn.execute(_ROUTINE_SELECT + " ORDER BY r.created_at ASC").fetchall()
            hydrated = _hydrate_routines(conn, all_r, parsed_day)
            for rt in hydrated:
                created_day = logical_day_tw(rt["created_at"])
                archived_day = logical_day_tw(rt["archived_at"]) if rt["archived_at"] else None
                existed_on_day = created_day <= parsed_day and (archived_day is None or archived_day >= parsed_day)
                if existed_on_day or rt["done_today"]:
                    routines_for_day.append(rt)
    return {"day": parsed_day, "items": [dict(r) for r in rows], "routines": routines_for_day}


@router.post("/tasks", status_code=201)
def create_activity_task(payload: ActivityTaskCreate, request: Request):
    parse_activity_context(request)
    period = _parse_period_key(payload.cadence, payload.period_key)
    remind_at = _parse_remind_at(payload.remind_at, "remind_at") if payload.remind_at is not None else None
    with session(request, write=True) as conn:
        if payload.plan_id is not None:
            _require_active_plan(conn, payload.plan_id)
        tid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO activity_tasks
               (id, plan_id, title, cadence, period_key, original_period, postpone_count, status, created_at, completed_at, remind_at, remind_acked_at)
               VALUES (?, ?, ?, ?, ?, ?, 0, 'todo', ?, NULL, ?, NULL)""",
            (tid, payload.plan_id, payload.title, payload.cadence.value, period, period, now, remind_at),
        )
        return _task_detail(conn, tid)


@router.patch("/tasks/{task_id}")
def patch_activity_task(task_id: str, payload: ActivityTaskPatch, request: Request):
    act = parse_activity_context(request)
    changing_plan = "plan_id" in payload.model_fields_set
    changing_remind = "remind_at" in payload.model_fields_set
    if (
        payload.title is None
        and not changing_plan
        and payload.period_key is None
        and payload.status is None
        and not changing_remind
        and payload.remind_acked is None
    ):
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")
    parsed_remind = (
        _parse_remind_at(payload.remind_at, "remind_at")
        if (changing_remind and payload.remind_at is not None)
        else None
    )
    with session(request, write=True) as conn:
        row = conn.execute("SELECT * FROM activity_tasks WHERE id = ?", (task_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "任務不存在", {"task_id": task_id})
        cadence = TaskCadence(row["cadence"])
        new_title = payload.title if payload.title is not None else row["title"]
        new_plan_id = payload.plan_id if changing_plan else row["plan_id"]
        if changing_plan and new_plan_id is not None:
            _require_active_plan(conn, new_plan_id)
        new_period = _parse_period_key(cadence, payload.period_key) if payload.period_key is not None else row["period_key"]
        new_postpone = row["postpone_count"] + (1 if new_period > row["period_key"] else 0)
        new_status = payload.status.value if payload.status is not None else row["status"]
        now = utc_now()
        if new_status == TaskStatus.DONE.value:
            new_completed_at = row["completed_at"] if row["status"] == TaskStatus.DONE.value else now
        else:
            new_completed_at = None

        new_remind_at = row["remind_at"]
        new_remind_acked_at = row["remind_acked_at"]
        if changing_remind:
            if payload.remind_at is None:
                new_remind_at = None
                new_remind_acked_at = None
            else:
                new_remind_at = parsed_remind
                if new_remind_at != row["remind_at"]:
                    new_remind_acked_at = None
        elif new_period != row["period_key"] and row["remind_at"] is not None:
            new_remind_at = _shift_remind_at(row["remind_at"], cadence, row["period_key"], new_period)
            new_remind_acked_at = None

        if payload.remind_acked is not None:
            new_remind_acked_at = now if (payload.remind_acked and new_remind_at is not None) else None

        conn.execute(
            """UPDATE activity_tasks
               SET title = ?, plan_id = ?, period_key = ?, postpone_count = ?, status = ?, completed_at = ?,
                   remind_at = ?, remind_acked_at = ?
               WHERE id = ?""",
            (
                new_title,
                new_plan_id,
                new_period,
                new_postpone,
                new_status,
                new_completed_at,
                new_remind_at,
                new_remind_acked_at,
                task_id,
            ),
        )
        if row["status"] != TaskStatus.DONE.value and new_status == TaskStatus.DONE.value:
            record_event(
                conn,
                ActivityEventType.TASK_COMPLETED,
                "task",
                task_id,
                origin=act.origin,
                device_id=act.device_id,
                occurred_at=now,
                meta={"title": new_title, "cadence": cadence.value, "plan_id": new_plan_id},
            )
        return _task_detail(conn, task_id)


@router.delete("/tasks/{task_id}")
def delete_activity_task(task_id: str, request: Request):
    parse_activity_context(request)
    with session(request, write=True) as conn:
        cur = conn.execute("DELETE FROM activity_tasks WHERE id = ?", (task_id,))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "任務不存在", {"task_id": task_id})
        return {"deleted": True}


@router.post("/routines", status_code=201)
def create_activity_routine(payload: ActivityRoutineCreate, request: Request):
    parse_activity_context(request)
    with session(request, write=True) as conn:
        plan = _require_active_plan(conn, payload.plan_id)
        if plan["horizon"] not in (PlanHorizon.MID.value, PlanHorizon.LONG.value):
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "每日維持項僅能建立於中期或長期計畫底下",
                {"plan_id": payload.plan_id, "horizon": plan["horizon"]},
            )
        rid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO activity_routines
               (id, plan_id, title, created_at, archived_at, remind_time, remind_acked_day, remind_snooze_until)
               VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL)""",
            (rid, payload.plan_id, payload.title, now, payload.remind_time),
        )
        return _routine_detail(conn, rid, logical_day_tw(now))


@router.patch("/routines/{routine_id}")
def patch_activity_routine(routine_id: str, payload: ActivityRoutinePatch, request: Request):
    parse_activity_context(request)
    changing_remind_time = "remind_time" in payload.model_fields_set
    changing_acked_day = "remind_acked_day" in payload.model_fields_set
    changing_snooze = "remind_snooze_until" in payload.model_fields_set
    if (
        payload.title is None
        and payload.archived is None
        and not changing_remind_time
        and not changing_acked_day
        and not changing_snooze
    ):
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")
    parsed_acked_day = (
        _parse_period_key(TaskCadence.DAY, payload.remind_acked_day)
        if (changing_acked_day and payload.remind_acked_day is not None)
        else None
    )
    parsed_snooze = (
        _parse_remind_at(payload.remind_snooze_until, "remind_snooze_until")
        if (changing_snooze and payload.remind_snooze_until is not None)
        else None
    )
    with session(request, write=True) as conn:
        row = conn.execute("SELECT * FROM activity_routines WHERE id = ?", (routine_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "每日維持項不存在", {"routine_id": routine_id})
        new_title = payload.title if payload.title is not None else row["title"]
        now = utc_now()
        if payload.archived is None:
            new_archived_at = row["archived_at"]
        elif payload.archived:
            new_archived_at = row["archived_at"] or now
        else:
            _require_active_plan(conn, row["plan_id"])
            new_archived_at = None

        new_remind_time = row["remind_time"]
        new_remind_acked_day = row["remind_acked_day"]
        new_remind_snooze_until = row["remind_snooze_until"]

        if changing_remind_time:
            new_remind_time = payload.remind_time
            if new_remind_time != row["remind_time"]:
                new_remind_acked_day = None
                new_remind_snooze_until = None
        if changing_acked_day:
            new_remind_acked_day = parsed_acked_day
            if new_remind_acked_day is not None and not changing_snooze:
                new_remind_snooze_until = None
        if changing_snooze:
            new_remind_snooze_until = parsed_snooze
            if new_remind_snooze_until is not None and not changing_acked_day:
                new_remind_acked_day = None

        conn.execute(
            """UPDATE activity_routines
               SET title = ?, archived_at = ?, remind_time = ?, remind_acked_day = ?, remind_snooze_until = ?
               WHERE id = ?""",
            (
                new_title,
                new_archived_at,
                new_remind_time,
                new_remind_acked_day,
                new_remind_snooze_until,
                routine_id,
            ),
        )
        return _routine_detail(conn, routine_id, logical_day_tw(now))


@router.post("/routines/{routine_id}/toggle")
def toggle_activity_routine(routine_id: str, payload: ActivityRoutineToggle, request: Request):
    act = parse_activity_context(request)
    target_day = _parse_period_key(TaskCadence.DAY, payload.day)
    with session(request, write=True) as conn:
        row = conn.execute("SELECT * FROM activity_routines WHERE id = ?", (routine_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "每日維持項不存在", {"routine_id": routine_id})
        now = utc_now()
        if payload.done:
            conn.execute(
                "INSERT OR IGNORE INTO activity_routine_logs (routine_id, day, completed_at) VALUES (?, ?, ?)",
                (routine_id, target_day, now),
            )
            if target_day == logical_day_tw(now):
                conn.execute(
                    "UPDATE activity_routines SET remind_snooze_until = NULL WHERE id = ?",
                    (routine_id,),
                )
            record_event(
                conn,
                ActivityEventType.ROUTINE_COMPLETED,
                "routine",
                routine_id,
                origin=act.origin,
                device_id=act.device_id,
                occurred_at=now,
                meta={"title": row["title"], "day": target_day, "plan_id": row["plan_id"]},
            )
        else:
            conn.execute(
                "DELETE FROM activity_routine_logs WHERE routine_id = ? AND day = ?",
                (routine_id, target_day),
            )
        return _routine_detail(conn, routine_id, target_day)


@router.delete("/routines/{routine_id}")
def delete_activity_routine(routine_id: str, request: Request):
    parse_activity_context(request)
    with session(request, write=True) as conn:
        cur = conn.execute("DELETE FROM activity_routines WHERE id = ?", (routine_id,))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "每日維持項不存在", {"routine_id": routine_id})
        return {"deleted": True}