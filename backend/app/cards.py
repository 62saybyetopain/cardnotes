import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Query, Request

from .activity import (
    ActivityAction,
    ActivityEventType,
    ActivityOrigin,
    TEXT_THRESHOLD,
    clean_len,
    diff_chars,
    parse_activity_context,
    record_accum_edit,
    record_event,
    record_threshold_event,
)
from .db import clear_tombstone, descendant_ids, new_id, record_tombstone, session, utc_now
from .relation_types import canonical_endpoints
from .errors import AppError, ErrorCode
from .schemas import CardFileWriteRequest
from .schemas import (
    CardCreate,
    CardPatch,
    CardType,
    CurationStatus,
    NOTE_DEFAULT_H,
    SyncApplyRequest,
    SyncPackage,
)

router = APIRouter(prefix="/api")
DEFAULT_CARD_WIDTH = 280.0
# assumption: 卡片為自動高度（h 為 NULL）時用此值估算占用範圍；估太小會讓新方陣壓到上方既有卡片
FALLBACK_CARD_HEIGHT = 220.0
GRID_GAP = 32.0
BOARD_ORIGIN = 100.0

MEDIA_REF = re.compile(r"!\[[^\]]*\]\(media:([0-9a-fA-F-]{36})\)")
CARD_REF = re.compile(r"(?<!!)\[(?:\\.|[^\[\]\\])*\]\(card:([0-9a-fA-F-]{36})\)")
MAX_FILE_SIZE = 2 * 1024 * 1024  # 2MB
MAX_BACKUP_FILES = 3
# 本機固定路徑的整庫備份（/sync/save-file）：內容有變動才留舊版；最新幾份一律保留，另外每天最新一份保留這麼多天
AUTO_BACKUP_KEEP_RECENT = 3
AUTO_BACKUP_KEEP_DAYS = 14


def compute_file_hash(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def find_code_blocks(body: str) -> list[dict[str, Any]]:
    """以動態長度圍欄解析 Markdown 代碼塊，支援任意長度反引號或波浪號。"""
    pattern = re.compile(
r"^(?P<indent>[ \t]*)(?P<fence>`{3,}|~{3,})(?P<info>[^\n]*)\n(?:(?P<code>[\s\S]*?)\r?\n)?(?P=indent)(?P=fence)[ \t]*\r?$",
        re.MULTILINE,
    )
    blocks = []
    for m in pattern.finditer(body):
        code_val = m.group("code") or ""
        blocks.append({
            "start": m.start(),
            "end": m.end(),
            "fence": m.group("fence"),
            "info": m.group("info").strip(),
            "code": code_val,
        })
    return blocks


def block_label_name(block: dict[str, Any]) -> str:
    """代碼塊標籤的檔名（```tsx:Board.tsx → board.tsx）；沒有「:」標籤則回傳空字串。"""
    info = block["info"]
    if ":" not in info:
        return ""
    return Path(info.split(":", 1)[1].strip()).name.lower()


def select_block(blocks: list[dict[str, Any]], target_filename: str) -> dict[str, Any]:
    """標籤檔名完全相等優先；唯一且未標檔名的代碼塊才可使用；其餘一律報錯，不猜。"""
    want = target_filename.lower()
    matched = [b for b in blocks if block_label_name(b) == want]
    if len(matched) == 1:
        return matched[0]
    if len(matched) > 1:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"有多個代碼塊都標註為「{target_filename}」，無法判定")
    if len(blocks) == 1 and not block_label_name(blocks[0]):
        return blocks[0]
    labels = [b["info"] or "（未標記）" for b in blocks]
    raise AppError(
        ErrorCode.VALIDATION_ERROR,
        f"找不到標註為「{target_filename}」的代碼塊；請在代碼塊標籤註明檔名（例如 python:{target_filename}）",
        {"available_labels": labels},
    )


def extract_target_code(body: str, target_filename: str) -> tuple[str, bool]:
    """從卡片提取代碼：優先匹配標籤包含目標檔名的代碼塊；無代碼塊或空代碼塊則拒絕寫入。"""
    blocks = find_code_blocks(body)
    if not blocks:
        raise AppError(ErrorCode.VALIDATION_ERROR, "卡片內沒有找到 Markdown 代碼塊，拒絕覆寫檔案")

    chosen = select_block(blocks, target_filename)

    code = chosen["code"]
    if not code.strip():
        raise AppError(ErrorCode.VALIDATION_ERROR, "選定的代碼塊為空，拒絕寫入空檔案")
    return code, True


def inject_target_code(original_body: str, target_filename: str, new_code: str) -> str:
    """將檔案內容安全注入卡片中匹配的代碼塊，動態擴增圍欄長度避免破壞 Markdown 結構。"""
    blocks = find_code_blocks(original_body)
    if not blocks:
        # 原卡片無代碼塊：保留原內文，把檔案內容以帶檔名標籤的代碼塊附在最後，不丟失任何原有文字
        backticks = "```"
        while backticks in new_code:
            backticks += "`"
        lang = Path(target_filename).suffix.lstrip(".") or "text"
        sep = "\n\n" if original_body.strip() else ""
        return f"{original_body.rstrip()}{sep}{backticks}{lang}:{target_filename}\n{new_code}\n{backticks}\n"

    chosen = select_block(blocks, target_filename)

    fence_char = chosen["fence"][0]
    max_consecutive = 0
    cur_count = 0
    for ch in new_code:
        if ch == fence_char:
            cur_count += 1
            if cur_count > max_consecutive:
                max_consecutive = cur_count
        else:
            cur_count = 0

    needed_len = max(len(chosen["fence"]), max_consecutive + 1, 3)
    new_fence = fence_char * needed_len
    new_block = f"{new_fence}{chosen['info']}\n{new_code}\n{new_fence}"
    return original_body[:chosen["start"]] + new_block + original_body[chosen["end"]:]


# 系統目錄黑名單：這是防手滑，不是安全邊界；真正的邊界是伺服器只綁 127.0.0.1、CORS 設白名單
_BLOCKED_DIRS: list[Path] = [
    Path(p) for p in ("/etc", "/proc", "/sys", "/dev", "/boot", "/bin", "/sbin", "/usr", "/lib", "/lib64")
]
for _env in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"):
    _val = os.environ.get(_env)
    if _val:
        _BLOCKED_DIRS.append(Path(_val))


def resolve_safe_path(raw_path: str) -> Path:
    """解析並驗證路徑：必須是絕對路徑（可用 ~）、上層目錄已存在、不在系統目錄、不是磁碟根目錄下的檔案。"""
    try:
        expanded = Path(os.path.expanduser(raw_path.strip()))
        # 先判斷再 resolve：resolve 會把相對路徑以伺服器工作目錄補成絕對路徑，之後再檢查就永遠為真
        if not expanded.is_absolute():
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "檔案路徑必須是絕對路徑（例如 C:\\project\\app.py，或 ~/project/app.py）",
            )
        p = expanded.resolve()
    except (OSError, ValueError, RuntimeError) as e:
        raise AppError(ErrorCode.VALIDATION_ERROR, f"檔案路徑無效：{e}")
    if p.is_dir():
        raise AppError(ErrorCode.VALIDATION_ERROR, "指定路徑為目錄，必須是檔案路徑")
    if not p.parent.is_dir():
        raise AppError(ErrorCode.VALIDATION_ERROR, f"目標檔案的上層目錄不存在：{p.parent}")
    if p.parent == Path(p.anchor):
        raise AppError(ErrorCode.VALIDATION_ERROR, "禁止綁定磁碟根目錄下的檔案")
    if any(p == d or d in p.parents for d in _BLOCKED_DIRS):
        raise AppError(ErrorCode.VALIDATION_ERROR, "禁止綁定系統目錄內的檔案")
    return p


def list_backups(target: Path) -> list[Path]:
    """列出此檔案的備份，新到舊。
    依檔名內的時間戳排序（不用 mtime：copy2 會保留來源檔的 mtime）；
    不用 glob（檔名含 [ ] 會被當成萬用字元）。"""
    backup_dir = target.parent / "cardboard_backups"
    if not backup_dir.is_dir():
        return []
    pat = re.compile(rf"^{re.escape(target.name)}\.\d{{8}}_\d{{6}}_\d{{6}}\.bak$")
    found = [f for f in backup_dir.iterdir() if pat.match(f.name) and f.is_file()]
    return sorted(found, key=lambda f: f.name, reverse=True)


def rotate_backups(target: Path) -> Path:
    """在 cardboard_backups/ 建立帶微秒時間戳的備份，最多保留 MAX_BACKUP_FILES 份。"""
    backup_dir = target.parent / "cardboard_backups"
    backup_dir.mkdir(exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    backup_file = backup_dir / f"{target.name}.{ts}.bak"
    shutil.copy2(target, backup_file)
    for old_bak in list_backups(target)[MAX_BACKUP_FILES:]:
        try:
            old_bak.unlink()  # 清舊備份失敗只會多留檔案，不影響本次操作
        except OSError:
            pass
    return backup_file


def parse_backup_time(bak_name: str) -> str:
    """從檔名 target.YYYYMMDD_HHMMSS_ffffff.bak 解析出可讀時間。"""
    try:
        parts = bak_name.rsplit(".", 2)
        if len(parts) >= 3:
            ts_str = parts[-2]
            dt = datetime.strptime(ts_str, "%Y%m%d_%H%M%S_%f")
            return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        pass
    return "未知時間"


def get_latest_backup(target: Path) -> Optional[Path]:
    baks = list_backups(target)
    return baks[0] if baks else None


def decode_text_file(raw: bytes) -> str:
    """檔案位元組 → 卡片用文字：去 BOM、CRLF 轉 LF、去掉結尾的一個換行（寫入時再依原檔補回），讓讀入與寫出對稱。"""
    text = raw[3:].decode("utf-8") if raw.startswith(b"\xef\xbb\xbf") else raw.decode("utf-8")
    text = text.replace("\r\n", "\n")
    return text[:-1] if text.endswith("\n") else text


def save_file_state(conn: sqlite3.Connection, card_id: str, file_hash: Optional[str], file_mtime: float) -> None:
    conn.execute(
        "UPDATE cards SET file_hash = ?, file_mtime = ? WHERE id = ?",
        (file_hash, file_mtime, card_id),
    )


def apply_file_to_card(
    conn: sqlite3.Connection,
    card_id: str,
    base_updated_at: str,
    new_body: str,
    new_hash: str,
    new_mtime: float,
) -> None:
    """把檔案內容寫回卡片；只有卡片版本沒變才更新。
    否則代表檔案 I/O 期間 Editor 已自動儲存，丟出 STALE_VERSION，而不是蓋掉它。"""
    cur = conn.execute(
        """UPDATE cards SET body = ?, file_hash = ?, file_mtime = ?, updated_at = ?
           WHERE id = ? AND updated_at = ?""",
        (new_body, new_hash, new_mtime, utc_now(), card_id, base_updated_at),
    )
    if cur.rowcount == 0:
        raise AppError(
            ErrorCode.STALE_VERSION,
            "卡片在處理檔案期間被修改，請重新載入後再試",
            {"current": card_detail(conn, card_id)},
        )


def parse_sources(raw: Optional[str]) -> list[str]:
    """cards.sources 存 JSON 陣列字串；空值視為沒有出處。內容損壞時讓 json 例外往上拋，不默默當成空。"""
    return json.loads(raw) if raw else []

def media_refs(body: str) -> list[str]:
    return list(dict.fromkeys(m.lower() for m in MEDIA_REF.findall(body)))


def missing_media(conn: sqlite3.Connection, body: str) -> list[str]:
    ids = media_refs(body)
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    found = {r["id"] for r in conn.execute(f"SELECT id FROM media WHERE id IN ({marks})", ids)}
    return [i for i in ids if i not in found]


def card_refs(body: str) -> list[str]:
    return list(dict.fromkeys(m.lower() for m in CARD_REF.findall(body)))


def missing_cards(conn: sqlite3.Connection, body: str) -> list[str]:
    ids = card_refs(body)
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    found = {r["id"] for r in conn.execute(f"SELECT id FROM cards WHERE id IN ({marks})", ids)}
    return [i for i in ids if i not in found]


def card_detail(conn: sqlite3.Connection, card_id: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
    tag_rows = conn.execute(
        """SELECT t.id, t.name, t.axis, t.facet, t.definition, t.parent_id FROM tags t
           JOIN card_tags ct ON ct.tag_id = t.id WHERE ct.card_id = ? ORDER BY t.axis, t.name""",
        (card_id,),
    ).fetchall()
    tag_ids = [t["id"] for t in tag_rows]
    by_tag: dict[str, list[str]] = {}
    if tag_ids:
        marks = ",".join("?" * len(tag_ids))
        for ar in conn.execute(
            f"SELECT tag_id, alias FROM tag_aliases WHERE tag_id IN ({marks}) ORDER BY alias", tag_ids
        ):
            by_tag.setdefault(ar["tag_id"], []).append(ar["alias"])
    tags = [
        {
            "id": t["id"],
            "name": t["name"],
            "axis": t["axis"],
            "facet": t["facet"],
            "definition": t["definition"] or "",
            "parent_id": t["parent_id"],
            "aliases": by_tag.get(t["id"], []),
        }
        for t in tag_rows
    ]
    link_rows = conn.execute(
        """SELECT c.id, c.title, l.source_id, l.target_id, l.relation_type, l.status, l.reason
           FROM links l
           JOIN cards c ON (l.source_id = ? AND c.id = l.target_id)
                        OR (l.target_id = ? AND c.id = l.source_id)
           ORDER BY c.title, l.relation_type""",
        (card_id, card_id),
    ).fetchall()
    links = [
        {
            "id": r["id"],
            "title": r["title"],
            "source_id": r["source_id"],
            "target_id": r["target_id"],
            "direction": "outgoing" if r["source_id"] == card_id else "incoming",
            "relation_type": r["relation_type"],
            "status": r["status"],
            "reason": r["reason"] or "",
        }
        for r in link_rows
    ]
    boards = conn.execute(
        """SELECT b.id, b.name FROM boards b JOIN board_cards bc ON bc.board_id = b.id
           WHERE bc.card_id = ? ORDER BY b.name""",
        (card_id,),
    ).fetchall()
    missing_m = missing_media(conn, row["body"])
    missing_c = missing_cards(conn, row["body"])
    warnings = []
    if missing_m:
        warnings.append({"code": "MISSING_MEDIA", "ids": missing_m})
    if missing_c:
        warnings.append({"code": "MISSING_CARD", "ids": missing_c})
    row_dict = dict(row)
    return {
        **row_dict,
        "file_path": row_dict.get("file_path") or None,
        "file_hash": row_dict.get("file_hash") or None,
        "file_mtime": row_dict.get("file_mtime"),
        "sources": parse_sources(row_dict.get("sources")),
        "tags": tags,
        "links": links,
        "boards": [dict(r) for r in boards],
        "warnings": warnings,
    }


def _impact(conn: sqlite3.Connection, card_id: str) -> dict[str, Any]:
    if conn.execute("SELECT 1 FROM cards WHERE id = ?", (card_id,)).fetchone() is None:
        raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
    boards = conn.execute(
        """SELECT b.name FROM boards b JOIN board_cards bc ON bc.board_id = b.id
           WHERE bc.card_id = ? ORDER BY b.name""",
        (card_id,),
    ).fetchall()
    links = conn.execute(
        "SELECT COUNT(*) AS n FROM links WHERE source_id = ? OR target_id = ?", (card_id, card_id)
    ).fetchone()["n"]
    return {"board_count": len(boards), "board_names": [b["name"] for b in boards], "link_count": links}


def like_pattern(q: str) -> str:
    esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{esc}%"


def _snippet(body: str, q: Optional[str]) -> str:
    if q:
        idx = body.lower().find(q.lower())
        if idx >= 0:
            start = max(0, idx - 40)
            return ("…" if start else "") + body[start : idx + 120]
    return body[:160]


@router.post("/cards", status_code=201)
def create_card(payload: CardCreate, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        for tid in payload.tag_ids:
            if conn.execute("SELECT 1 FROM tags WHERE id = ?", (tid,)).fetchone() is None:
                raise AppError(ErrorCode.NOT_FOUND, "標籤不存在", {"tag_id": tid})
        cid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO cards (id, title, body, card_type, curation_status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (cid, payload.title, payload.body, payload.card_type.value, payload.curation_status.value, now, now),
        )
        conn.executemany(
            "INSERT OR IGNORE INTO card_tags (card_id, tag_id) VALUES (?, ?)",
            [(cid, tid) for tid in payload.tag_ids],
        )
        if act.action == ActivityAction.NOTE_PROMOTE:
            record_event(
                conn,
                ActivityEventType.CARD_CREATED,
                "card",
                cid,
                origin=act.origin,
                device_id=act.device_id,
                occurred_at=now,
                meta={"title": payload.title, "via": "note_promote"},
            )
        else:
            record_threshold_event(
                conn,
                ActivityEventType.CARD_CREATED,
                "card",
                cid,
                "",
                payload.body,
                origin=act.origin,
                device_id=act.device_id,
                occurred_at=now,
                meta={"title": payload.title, "via": "manual"},
            )
        return card_detail(conn, cid)


@router.get("/cards/titles")
def get_card_titles(request: Request, ids: str = Query("")):
    raw_ids = [i.strip() for i in ids.split(",") if i.strip()]
    unique_ids = list(dict.fromkeys(raw_ids))[:200]
    if not unique_ids:
        return {"titles": {}}
    marks = ",".join("?" * len(unique_ids))
    with session(request, write=False) as conn:
        rows = conn.execute(f"SELECT id, title FROM cards WHERE id IN ({marks})", unique_ids).fetchall()
        return {"titles": {r["id"]: r["title"] for r in rows}}


# 提及偵測需要全部卡片標題；list_cards 上限 200 且無分頁，不能拿來湊，所以另開唯讀端點，只回 id/title、不帶內文。
@router.get("/cards/titles/all")
def list_all_card_titles(request: Request):
    with session(request, write=False) as conn:
        rows = conn.execute("SELECT id, title FROM cards").fetchall()
        return {"items": [{"id": r["id"], "title": r["title"]} for r in rows]}


@router.get("/cards/{card_id}/title")
def get_card_title(card_id: str, request: Request):
    with session(request, write=False) as conn:
        row = conn.execute("SELECT id, title FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        return {"id": row["id"], "title": row["title"]}


@router.get("/cards/{card_id}")
def get_card(card_id: str, request: Request):
    with session(request, write=False) as conn:
        return card_detail(conn, card_id)


@router.patch("/cards/{card_id}")
def patch_card(card_id: str, payload: CardPatch, request: Request):
    act = parse_activity_context(request)
    if (
        payload.title is None
        and payload.body is None
        and payload.card_type is None
        and payload.curation_status is None
        and payload.sources is None
        and payload.file_path is None
    ):
        raise AppError(ErrorCode.VALIDATION_ERROR, "至少要提供一個更新欄位")

    with session(request, write=True) as conn:
        row = conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        if row["updated_at"] != payload.expected_updated_at:
            raise AppError(
                ErrorCode.STALE_VERSION,
                "這張卡片已在別處被修改，請重新載入後再儲存",
                {"current": card_detail(conn, card_id)},
            )

        title = payload.title if payload.title is not None else row["title"]
        body = payload.body if payload.body is not None else row["body"]
        card_type = payload.card_type.value if payload.card_type is not None else row["card_type"]
        curation_status = (
            payload.curation_status.value if payload.curation_status is not None else row["curation_status"]
        )
        sources = json.dumps(payload.sources, ensure_ascii=False) if payload.sources is not None else row["sources"]

        new_file_path = row["file_path"]
        new_file_hash = row["file_hash"]
        new_file_mtime = row["file_mtime"]

        if payload.file_path is not None:
            clean_path = payload.file_path.strip()
            if not clean_path:
                new_file_path = None
                new_file_hash = None
                new_file_mtime = None
            else:
                target_p = resolve_safe_path(clean_path)
                str_path = str(target_p)
                dup = conn.execute(
                    "SELECT id, title FROM cards WHERE file_path = ? AND id <> ?", (str_path, card_id)
                ).fetchone()
                if dup:
                    raise AppError(
                        ErrorCode.VALIDATION_ERROR,
                        f"該檔案已被卡片「{dup['title'] or dup['id']}」綁定，不可重複綁定",
                        {"conflict_card_id": dup["id"]},
                    )
                new_file_path = str_path
                # 綁定不等於同步：路徑有變才清空 hash/mtime，第一次寫入時若檔案已存在就會觸發 FILE_CONFLICT
                if str_path != row["file_path"]:
                    new_file_hash = None
                    new_file_mtime = None

        conn.execute(
            """UPDATE cards SET title = ?, body = ?, card_type = ?, curation_status = ?, sources = ?,
               file_path = ?, file_hash = ?, file_mtime = ?, updated_at = ?
               WHERE id = ?""",
            (title, body, card_type, curation_status, sources, new_file_path, new_file_hash, new_file_mtime, utc_now(), card_id),
        )
        if act.action == ActivityAction.NOTE_PROMOTE:
            record_event(
                conn,
                ActivityEventType.CARD_CREATED,
                "card",
                card_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": title, "via": "note_promote"},
            )
        else:
            created_now = record_threshold_event(
                conn,
                ActivityEventType.CARD_CREATED,
                "card",
                card_id,
                row["body"],
                body,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": title, "via": "manual"},
            )
            if not created_now:
                delta = diff_chars(row["body"], body)
                if delta > 0:
                    record_accum_edit(
                        conn,
                        ActivityEventType.CARD_EDITED,
                        "card",
                        card_id,
                        delta,
                        origin=act.origin,
                        device_id=act.device_id,
                        meta={"title": title},
                    )
        if row["curation_status"] == CurationStatus.INBOX.value and curation_status == CurationStatus.CURATED.value:
            record_event(
                conn,
                ActivityEventType.CARD_CURATED,
                "card",
                card_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": title},
            )
        return card_detail(conn, card_id)


@router.post("/cards/{card_id}/file/write")
def write_card_file(card_id: str, payload: CardFileWriteRequest, request: Request):
    """提取卡片匹配之代碼塊並安全寫入實體檔案。包含樂觀鎖、雜湊防呆、滾動備份與權限保留。"""
    with session(request, write=False) as conn:
        row = conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        if row["updated_at"] != payload.expected_updated_at:
            raise AppError(
                ErrorCode.STALE_VERSION,
                "卡片已有更新內容尚未儲存，請先儲存卡片再寫入檔案",
                {"current": card_detail(conn, card_id)},
            )
        raw_path = row["file_path"]
        if not raw_path:
            raise AppError(ErrorCode.VALIDATION_ERROR, "此卡片尚未綁定本機檔案路徑")
        db_hash = row["file_hash"]
        body = row["body"]

    target = resolve_safe_path(raw_path)
    code_text, _ = extract_target_code(body, target.name)

    temp_file_path: Optional[Path] = None
    try:
        current_disk_bytes: Optional[bytes] = None
        current_disk_hash: Optional[str] = None
        if target.exists():
            if not target.is_file():
                raise AppError(ErrorCode.VALIDATION_ERROR, "目標路徑已存在但不是普通檔案")
            if target.stat().st_size > MAX_FILE_SIZE:
                raise AppError(ErrorCode.VALIDATION_ERROR, "目標檔案過大（超過 2MB），拒絕覆寫")
            current_disk_bytes = target.read_bytes()
            current_disk_hash = compute_file_hash(current_disk_bytes)

        # 保留原檔的 BOM、換行風格與「結尾有沒有換行」；新檔預設 LF、結尾有換行
        has_bom = bool(current_disk_bytes) and current_disk_bytes.startswith(b"\xef\xbb\xbf")
        use_crlf = bool(current_disk_bytes) and b"\r\n" in current_disk_bytes
        ends_with_eol = (not current_disk_bytes) or current_disk_bytes.endswith(b"\n")
        code_text = code_text.replace("\r\n", "\n")
        if ends_with_eol:
            code_text += "\n"
        if use_crlf:
            code_text = code_text.replace("\n", "\r\n")
        out_bytes = (b"\xef\xbb\xbf" if has_bom else b"") + code_text.encode("utf-8")

        # 內容完全相同：不寫檔、不建備份、不問衝突，只記下目前的同步狀態
        if current_disk_bytes is not None and current_disk_bytes == out_bytes:
            same_mtime = target.stat().st_mtime
            with session(request, write=True) as conn:
                save_file_state(conn, card_id, current_disk_hash, same_mtime)
            return {
                "success": True,
                "file_path": str(target),
                "file_hash": current_disk_hash,
                "mtime": same_mtime,
                "has_backup": False,
                "message": "檔案內容與卡片相同，無需寫入",
            }

        if current_disk_bytes is not None and not payload.force:
            if db_hash is None:
                raise AppError(
                    ErrorCode.FILE_CONFLICT,
                    "目標檔案已存在但卡片從未同步過，寫入將會覆蓋現有內容",
                    {"file_path": str(target)},
                )
            if current_disk_hash != db_hash:
                raise AppError(
                    ErrorCode.FILE_CONFLICT,
                    "目標檔案自上次同步後已被外部修改過，繼續寫入將覆蓋外部改動",
                    {"file_path": str(target)},
                )

        has_backup = False
        if target.exists() and current_disk_bytes is not None:
            latest_bak = get_latest_backup(target)
            need_backup = True
            if latest_bak and latest_bak.is_file():
                if compute_file_hash(latest_bak.read_bytes()) == current_disk_hash:
                    need_backup = False
            if need_backup:
                rotate_backups(target)
                has_backup = True

        with tempfile.NamedTemporaryFile("wb", dir=str(target.parent), delete=False) as tf:
            temp_file_path = Path(tf.name)
            tf.write(out_bytes)
            tf.flush()
            os.fsync(tf.fileno())

        if target.exists():
            try:
                shutil.copymode(target, temp_file_path)
            except OSError:
                pass
        else:
            try:
                os.chmod(temp_file_path, 0o644)  # 臨時檔預設 0600；新檔給一般原始碼檔的權限
            except OSError:
                pass

        os.replace(temp_file_path, target)
        temp_file_path = None

        new_hash = compute_file_hash(out_bytes)
        new_mtime = target.stat().st_mtime
    except (UnicodeEncodeError, UnicodeDecodeError) as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"檔案編碼處理失敗：{e}")
    except PermissionError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"存取檔案權限不足：{e}")
    except OSError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"檔案操作系統錯誤：{e}")
    finally:
        if temp_file_path and temp_file_path.exists():
            try:
                temp_file_path.unlink()
            except OSError:
                pass

    with session(request, write=True) as conn:
        conn.execute(
            "UPDATE cards SET file_hash = ?, file_mtime = ? WHERE id = ?",
            (new_hash, new_mtime, card_id),
        )

    return {
        "success": True,
        "file_path": str(target),
        "file_hash": new_hash,
        "mtime": new_mtime,
        "has_backup": has_backup,
        "message": "已成功寫入實體檔案",
    }


@router.post("/cards/{card_id}/file/read")
def read_card_file(card_id: str, request: Request):
    """從本機檔案讀取內容並更新至卡片匹配之代碼塊。"""
    act = parse_activity_context(request)
    with session(request, write=False) as conn:
        row = conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        raw_path = row["file_path"]
        if not raw_path:
            raise AppError(ErrorCode.VALIDATION_ERROR, "此卡片尚未綁定本機檔案路徑")
        body = row["body"]
        base_updated_at = row["updated_at"]

    target = resolve_safe_path(raw_path)
    if not target.is_file():
        raise AppError(ErrorCode.NOT_FOUND, f"本機檔案不存在：{target}")

    try:
        st = target.stat()
        if st.st_size > MAX_FILE_SIZE:
            raise AppError(ErrorCode.VALIDATION_ERROR, "檔案過大（超過 2MB），拒絕讀入卡片")
        content_bytes = target.read_bytes()
        if b"\x00" in content_bytes:
            raise AppError(ErrorCode.VALIDATION_ERROR, "偵測到二進位字元，此檔案不是純文字程式碼")

        file_text = decode_text_file(content_bytes)

        new_hash = compute_file_hash(content_bytes)
        new_mtime = st.st_mtime
    except UnicodeDecodeError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"檔案解碼失敗（非 UTF-8 編碼）：{e}")
    except PermissionError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"無權限讀取檔案：{e}")
    except OSError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"讀取檔案失敗：{e}")

    new_body = inject_target_code(body, target.name, file_text)

    with session(request, write=True) as conn:
        apply_file_to_card(conn, card_id, base_updated_at, new_body, new_hash, new_mtime)
        delta = diff_chars(body, new_body)
        if delta > 0:
            record_accum_edit(
                conn,
                ActivityEventType.CARD_EDITED,
                "card",
                card_id,
                delta,
                origin=ActivityOrigin.CODE_SYNC,
                device_id=act.device_id,
                meta={"title": row["title"]},
            )
        return {
            "card": card_detail(conn, card_id),
            "mtime": new_mtime,
            "message": "已從檔案載入最新代碼",
        }


from .schemas import CardFileRestoreRequest


@router.get("/cards/{card_id}/file/backups")
def list_card_file_backups(card_id: str, request: Request):
    """列出該綁定檔案現有的滾動備份（最多 3 份），附帶格式化時間戳。"""
    with session(request, write=False) as conn:
        row = conn.execute("SELECT file_path FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        raw_path = row["file_path"]
        if not raw_path:
            return {"backups": []}

    target = resolve_safe_path(raw_path)
    baks = list_backups(target)[:MAX_BACKUP_FILES]
    return {
        "backups": [
            {
                "filename": f.name,
                "time": parse_backup_time(f.name),
            }
            for f in baks
        ]
    }


@router.post("/cards/{card_id}/file/restore")
def restore_card_file_backup(card_id: str, request: Request, payload: Optional[CardFileRestoreRequest] = None):
    """還原指定或最新一份備份檔，還原前自動留存當前檔案快照以確保雙向可逆。"""
    with session(request, write=False) as conn:
        row = conn.execute("SELECT * FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": card_id})
        raw_path = row["file_path"]
        if not raw_path:
            raise AppError(ErrorCode.VALIDATION_ERROR, "此卡片尚未綁定本機檔案路徑")

    target = resolve_safe_path(raw_path)
    chosen_bak: Optional[Path] = None
    if payload and payload.backup_filename:
        candidate = target.parent / "cardboard_backups" / Path(payload.backup_filename).name
        if candidate.is_file():
            chosen_bak = candidate
    if not chosen_bak:
        chosen_bak = get_latest_backup(target)

    if not chosen_bak or not chosen_bak.is_file():
        raise AppError(ErrorCode.NOT_FOUND, "找不到可用的上一版備份檔案")

    temp_file_path: Optional[Path] = None
    try:
        backup_bytes = chosen_bak.read_bytes()
        # 原因：卡片沒有歷史，連卡片一起覆蓋會讓「已存入資料庫、尚未寫入檔案」的內文永久消失；還原因此只動檔案，
        # 也不再解析代碼塊，多代碼塊的卡片一樣能還原檔案。
        if target.exists():
            rotate_backups(target)

        with tempfile.NamedTemporaryFile("wb", dir=str(target.parent), delete=False) as tf:
            temp_file_path = Path(tf.name)
            tf.write(backup_bytes)
            tf.flush()
            os.fsync(tf.fileno())

        if target.exists():
            try:
                shutil.copymode(target, temp_file_path)
            except OSError:
                pass
        os.replace(temp_file_path, target)
        temp_file_path = None

        new_hash = compute_file_hash(backup_bytes)
        new_mtime = target.stat().st_mtime
    except PermissionError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"還原檔案權限不足：{e}")
    except OSError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"還原操作失敗：{e}")
    finally:
        if temp_file_path and temp_file_path.exists():
            try:
                temp_file_path.unlink()
            except OSError:
                pass

    # 原因：只更新同步基準（hash/mtime），不碰 body 與 updated_at，所以沒有 STALE_VERSION 窗口，Editor 也不必重建。
    # 還原後卡片與檔案刻意分歧；要讓卡片跟上時，使用者再按「讀入」。
    with session(request, write=True) as conn:
        save_file_state(conn, card_id, new_hash, new_mtime)
        return {
            "card": card_detail(conn, card_id),
            "mtime": new_mtime,
            "message": "已還原檔案的上一版備份（卡片內文未變動）",
        }


@router.get("/cards/{card_id}/impact")
def card_impact(card_id: str, request: Request):
    with session(request, write=False) as conn:
        return _impact(conn, card_id)


@router.delete("/cards/{card_id}")
def delete_card(card_id: str, request: Request):
    with session(request, write=True) as conn:
        impact = _impact(conn, card_id)
        card_row = conn.execute("SELECT title FROM cards WHERE id = ?", (card_id,)).fetchone()
        if card_row is not None:
            conn.execute(
                "UPDATE mind_nodes SET ref_title_snapshot = ? WHERE type = 'card' AND ref_id = ?",
                (card_row["title"], card_id),
            )
        conn.execute("DELETE FROM cards WHERE id = ?", (card_id,))  # 外鍵連鎖刪除白板位置、連結、標籤歸屬
        record_tombstone(conn, "card", card_id, card_row["title"] if card_row is not None else "")
        return {"deleted": True, **impact}


@router.get("/cards")
def list_cards(
    request: Request,
    q: Optional[str] = None,
    tag_id: Optional[str] = None,
    unclassified: bool = False,
    curation_status: Optional[CurationStatus] = None,
    card_type: Optional[CardType] = None,
    limit: int = Query(50, ge=1, le=200),
):
    if tag_id and unclassified:
        raise AppError(ErrorCode.VALIDATION_ERROR, "tag_id 與 unclassified 不能同時使用")
    q = q.strip() if q else None
    where, params = [], []
    with session(request, write=False) as conn:
        if q:
            pat = like_pattern(q)
            where.append(
                """(c.title LIKE ? ESCAPE '\\' OR c.body LIKE ? ESCAPE '\\'
                    OR EXISTS (
                        SELECT 1 FROM card_tags ct
                        JOIN tags t ON t.id = ct.tag_id
                        LEFT JOIN tag_aliases a ON a.tag_id = t.id
                        WHERE ct.card_id = c.id
                          AND (t.name LIKE ? ESCAPE '\\' OR a.alias LIKE ? ESCAPE '\\')
                    ))"""
            )
            params += [pat, pat, pat, pat]
        if tag_id:
            if conn.execute("SELECT 1 FROM tags WHERE id = ?", (tag_id,)).fetchone() is None:
                raise AppError(ErrorCode.NOT_FOUND, "標籤不存在", {"tag_id": tag_id})
            ids = descendant_ids(conn, tag_id)
            marks = ",".join("?" * len(ids))
            where.append(f"c.id IN (SELECT card_id FROM card_tags WHERE tag_id IN ({marks}))")
            params += ids
        if unclassified:
            where.append(
                """NOT EXISTS (SELECT 1 FROM card_tags ct JOIN tags t ON t.id = ct.tag_id
                               WHERE ct.card_id = c.id AND t.axis IN ('location', 'domain'))"""
            )
        if curation_status is not None:
            where.append("c.curation_status = ?")
            params.append(curation_status.value)
        if card_type is not None:
            where.append("c.card_type = ?")
            params.append(card_type.value)
        sql = "SELECT c.id, c.title, c.body, c.card_type, c.curation_status, c.updated_at FROM cards c"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY c.updated_at DESC LIMIT ?"
        rows = conn.execute(sql, params + [limit]).fetchall()
        card_ids = [r["id"] for r in rows]
        tags_by_card: dict[str, list[dict[str, Any]]] = {}
        if card_ids:
            c_marks = ",".join("?" * len(card_ids))
            for tr in conn.execute(
                f"""SELECT ct.card_id, t.id, t.name, t.axis, t.facet
                    FROM card_tags ct JOIN tags t ON t.id = ct.tag_id
                    WHERE ct.card_id IN ({c_marks})
                    ORDER BY t.axis, t.name""",
                card_ids,
            ):
                tags_by_card.setdefault(tr["card_id"], []).append(
                    {"id": tr["id"], "name": tr["name"], "axis": tr["axis"], "facet": tr["facet"]}
                )
        return {
            "items": [
                {
                    "id": r["id"],
                    "title": r["title"],
                    "body": r["body"],
                    "snippet": _snippet(r["body"], q),
                    "card_type": r["card_type"],
                    "curation_status": r["curation_status"],
                    "tags": tags_by_card.get(r["id"], []),
                    "updated_at": r["updated_at"],
                }
                for r in rows
            ]
        }


# 文獻資料的匯出查詢（sync_export 與 sync_overwrite 共用，欄位變動時一起改）
# @depends-on db.py::LITERATURE_TABLES_DDL / db.py::BOARD_LITERATURE_DDL / schemas.SyncLiteratureBundle（鍵名 items／collections／collection_items／citations／board_placements 必須一致）
LITERATURE_EXPORT_SQL = {
    "items": "SELECT id, title, body, author, url, captured_on, created_at, updated_at FROM literature",
    "collections": "SELECT id, name, created_at FROM literature_collections",
    "collection_items": "SELECT collection_id, literature_id FROM literature_collection_items",
    "citations": "SELECT id, card_id, literature_id, locator, created_at FROM card_literature",
    "board_placements": "SELECT board_id, literature_id, x, y, w, h, z FROM board_literatures",
}

# 問題白板結構的匯出查詢（sync_export 與 sync_overwrite 共用，欄位變動時一起改）
# @depends-on db.py::BOARD_QUESTIONS_DDL / schemas.SyncBoardQuestionItem / boards.py::_QUESTION_KEYS
BOARD_QUESTIONS_EXPORT_SQL = (
    "SELECT board_id, parent_board_id, kind, status, reason, x, y, w, h, archived_at, archive_reason, archive_path, "
    "created_at FROM board_questions"
)


# 問題關聯的匯出查詢（sync_export 與 sync_overwrite 共用，欄位變動時一起改）
# @depends-on db.py::QUESTION_RELATIONS_DDL / schemas.SyncQuestionRelationItem
QUESTION_RELATIONS_EXPORT_SQL = "SELECT id, board_a, board_b, relation_type, created_at FROM question_relations"

# 白板圖片與圖片連線的匯出查詢（sync_export 與 sync_overwrite 共用，欄位變動時一起改）
# @depends-on db.py::BOARD_IMAGES_DDL / schemas.SyncBoardImageItem／SyncBoardImageLinkItem / boards.py::BOARD_IMAGES_SELECT
BOARD_IMAGES_EXPORT_SQL = (
    "SELECT id, board_id, media_id, x, y, w, h, crop_x, crop_y, crop_w, crop_h, created_at FROM board_images"
)
BOARD_IMAGE_LINKS_EXPORT_SQL = "SELECT image_id, card_id, created_at FROM board_image_links"

# 3D 解剖標記點與卡片綁定的匯出查詢（sync_export 與 sync_overwrite 共用，欄位變動時一起改）
# @depends-on db.py::ANATOMY_TABLES_DDL / schemas.SyncAnatomyPinItem／SyncAnatomyPinCardItem
ANATOMY_PINS_EXPORT_SQL = (
    "SELECT id, seed_code, layer_type, label, side, status, pos_x, pos_y, pos_z, "
    "normal_x, normal_y, normal_z, anchor_system, mesh_name, sequence_codes, "
    "referred_zones, cun_ref, localization_note, updated_at "
    "FROM anatomy_pins ORDER BY updated_at DESC, id ASC"
)
ANATOMY_PIN_CARDS_EXPORT_SQL = (
    "SELECT pin_id, card_id, created_at FROM anatomy_pin_cards ORDER BY created_at ASC, card_id ASC"
)

# 行動計畫、任務、每日維持項與打卡紀錄的匯出查詢（sync_export 使用，欄位變動時一起改）
# @depends-on db.py::ACTIVITY_TABLES_DDL / schemas.SyncActivityPlanItem／SyncActivityTaskItem／SyncActivityRoutineItem／SyncActivityRoutineLogItem
ACTIVITY_PLANS_EXPORT_SQL = (
    "SELECT id, title, horizon, status, target_day, created_at, closed_at "
    "FROM activity_plans ORDER BY created_at ASC, id ASC"
)
ACTIVITY_TASKS_EXPORT_SQL = (
    "SELECT id, plan_id, title, cadence, period_key, original_period, postpone_count, "
    "status, created_at, completed_at, remind_at, remind_acked_at "
    "FROM activity_tasks ORDER BY created_at ASC, id ASC"
)
ACTIVITY_ROUTINES_EXPORT_SQL = (
    "SELECT id, plan_id, title, created_at, archived_at, remind_time, remind_acked_day, remind_snooze_until "
    "FROM activity_routines ORDER BY created_at ASC, id ASC"
)
ACTIVITY_ROUTINE_LOGS_EXPORT_SQL = (
    "SELECT routine_id, day, completed_at "
    "FROM activity_routine_logs ORDER BY day ASC, routine_id ASC"
)


# 頭腦風暴分支格與視覺連線的匯出查詢（sync_export 與 sync_overwrite 共用，欄位變動時一起改）
# @depends-on db.py::BOARD_SKETCH_DDL / schemas.SyncBoardSketchNodeItem／SyncBoardSketchEdgeItem
BOARD_SKETCH_NODES_EXPORT_SQL = (
    "SELECT id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at "
    "FROM board_sketch_nodes ORDER BY board_id, created_at, id"
)
BOARD_SKETCH_EDGES_EXPORT_SQL = (
    "SELECT id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at "
    "FROM board_sketch_edges ORDER BY board_id, created_at, id"
)


def _sketch_bundle_fingerprint(
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    groups: list[dict[str, Any]],
    notes: list[dict[str, Any]],
) -> str:
    """決定性雜湊：同一端（sync_diff 與 sync_apply）以此比對單一白板的分支格＋連線＋分組框＋便利貼內容是否變更（不含 kind，避免升格後產生幽靈差異）。"""
    payload = {
        "nodes": sorted(
            (
                {
                    "id": n["id"],
                    "text": n.get("text", ""),
                    "role": n.get("role", "idea"),
                    "style": n.get("style", "box"),
                    "color": n.get("color", "slate"),
                    "done": int(n.get("done", 0)),
                    "x": round(float(n["x"]), 4),
                    "y": round(float(n["y"]), 4),
                    "w": round(float(n["w"]), 4),
                    "h": round(float(n["h"]), 4),
                }
                for n in nodes
            ),
            key=lambda r: r["id"],
        ),
        "edges": sorted(
            (
                {
                    "id": e["id"],
                    "source_kind": e["source_kind"],
                    "source_id": e["source_id"],
                    "target_kind": e["target_kind"],
                    "target_id": e["target_id"],
                    "line_style": e.get("line_style", "smoothstep"),
                    "label": e.get("label", ""),
                }
                for e in edges
            ),
            key=lambda r: r["id"],
        ),
        "groups": sorted(
            (
                {
                    "id": g["id"],
                    "label": g.get("label", ""),
                    "x": round(float(g["x"]), 4),
                    "y": round(float(g["y"]), 4),
                    "w": round(float(g["w"]), 4),
                    "h": round(float(g["h"]), 4),
                    "color": g.get("color", "slate"),
                }
                for g in groups
            ),
            key=lambda r: r["id"],
        ),
        "notes": sorted(
            (
                {
                    "id": n["id"],
                    "text": n.get("text", ""),
                    "x": round(float(n["x"]), 4),
                    "y": round(float(n["y"]), 4),
                    "w": round(float(n["w"]), 4),
                    "h": round(float(n["h"] if n.get("h") is not None else NOTE_DEFAULT_H), 4),
                    "color": n.get("color", "amber"),
                }
                for n in notes
            ),
            key=lambda r: r["id"],
        ),
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


@router.get("/sync/export")
def sync_export(request: Request):
    with session(request, write=False) as conn:
        cards = conn.execute("SELECT * FROM cards ORDER BY updated_at DESC").fetchall()
        tags = conn.execute("SELECT * FROM tags ORDER BY axis, name").fetchall()
        alias_rows = conn.execute("SELECT tag_id, alias FROM tag_aliases ORDER BY alias").fetchall()
        by_tag: dict[str, list[str]] = {}
        for ar in alias_rows:
            by_tag.setdefault(ar["tag_id"], []).append(ar["alias"])

        card_tags = conn.execute("SELECT card_id, tag_id FROM card_tags").fetchall()
        links = conn.execute("SELECT source_id, target_id, relation_type, status, reason, created_at FROM links").fetchall()
        boards = conn.execute("SELECT id, name, kind, mindmap_title, created_at, updated_at FROM boards ORDER BY name").fetchall()
        mind_nodes = conn.execute(
            """SELECT id, board_id, parent_id, sort_order, type, text, edge_label,
                      ref_id, ref_title_snapshot, collapsed, created_at, updated_at
               FROM mind_nodes ORDER BY board_id, sort_order, created_at"""
        ).fetchall()
        board_cards = conn.execute("SELECT board_id, card_id, x, y, w, h, z FROM board_cards").fetchall()
        board_groups = conn.execute("SELECT id, board_id, label, x, y, w, h, color, created_at FROM board_groups").fetchall()
        # @depends-on db.py::BOARD_NOTES_DDL / schemas.SyncBoardNoteItem / 前端 types.ts::BoardNote（欄位變動時一起改）
        board_notes = conn.execute(
            "SELECT id, board_id, text, x, y, w, h, color, created_at FROM board_notes"
        ).fetchall()
        board_sketch_nodes = conn.execute(BOARD_SKETCH_NODES_EXPORT_SQL).fetchall()
        board_sketch_edges = conn.execute(BOARD_SKETCH_EDGES_EXPORT_SQL).fetchall()
        relation_patterns = conn.execute("SELECT id, label, template, bridge_tag_id, note, family, created_at FROM relation_patterns").fetchall()
        card_relations = conn.execute("SELECT card_id, pattern_id, role_a, role_b, result, free_sentence, updated_at FROM card_relations").fetchall()
        # @depends-on daily.py / db.py::DAILY_TABLES_DDL（日誌欄位變動時，這裡、sync_overwrite、schemas.SyncDailyStreamItem 一起改）
        daily_streams = conn.execute(
            """SELECT id, day, position, kind, title, status, recall_text, review_text, peeked_at,
                      unlocked_at, converted_card_id, created_at, updated_at
               FROM daily_streams ORDER BY day, position"""
        ).fetchall()
        daily_stream_cards = conn.execute(
            "SELECT stream_id, card_id, created_at FROM daily_stream_cards"
        ).fetchall()
        tombstones = conn.execute(
            "SELECT entity_type, entity_key, deleted_at, label_snapshot FROM sync_tombstones ORDER BY deleted_at"
        ).fetchall()
        activity_events = conn.execute(
            """SELECT id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta
               FROM activity_events ORDER BY occurred_at, id"""
        ).fetchall()

        sanitized_cards = []
        for c in cards:
            cd = dict(c)
            cd["sources"] = parse_sources(cd.get("sources"))
            cd["file_path"] = None
            cd["file_hash"] = None
            cd["file_mtime"] = None
            sanitized_cards.append(cd)

        return {
            "version": 1,
            "exported_at": utc_now(),
            "source_device": "pc",
            "cards": sanitized_cards,
            "tags": [{**dict(t), "aliases": by_tag.get(t["id"], [])} for t in tags],
            "card_tags": [dict(ct) for ct in card_tags],
            "links": [dict(l) for l in links],
            "boards": [dict(b) for b in boards],
            "board_cards": [dict(bc) for bc in board_cards],
            "board_groups": [dict(bg) for bg in board_groups],
            "board_notes": [dict(bn) for bn in board_notes],
            "board_sketch_nodes": [dict(sn) for sn in board_sketch_nodes],
            "board_sketch_edges": [dict(se) for se in board_sketch_edges],
            "sketch_board_ids": [b["id"] for b in boards],
            "board_questions": [dict(r) for r in conn.execute(BOARD_QUESTIONS_EXPORT_SQL).fetchall()],
            "question_relations": [dict(r) for r in conn.execute(QUESTION_RELATIONS_EXPORT_SQL).fetchall()],
            "board_images": [dict(r) for r in conn.execute(BOARD_IMAGES_EXPORT_SQL).fetchall()],
            "board_image_links": [dict(r) for r in conn.execute(BOARD_IMAGE_LINKS_EXPORT_SQL).fetchall()],
            "literature": {
                k: [dict(r) for r in conn.execute(sql).fetchall()] for k, sql in LITERATURE_EXPORT_SQL.items()
            },
            "relation_patterns": [dict(rp) for rp in relation_patterns],
            "card_relations": [dict(cr) for cr in card_relations],
            "daily_streams": [dict(s) for s in daily_streams],
            "daily_stream_cards": [dict(b) for b in daily_stream_cards],
            "mind_nodes": [dict(mn) for mn in mind_nodes],
            "mindmap_board_ids": [b["id"] for b in boards],
            "tombstones": [dict(tb) for tb in tombstones],
            "activity_events": [dict(ev) for ev in activity_events],
            "activity_plans": [dict(r) for r in conn.execute(ACTIVITY_PLANS_EXPORT_SQL).fetchall()],
            "activity_tasks": [dict(r) for r in conn.execute(ACTIVITY_TASKS_EXPORT_SQL).fetchall()],
            "activity_routines": [dict(r) for r in conn.execute(ACTIVITY_ROUTINES_EXPORT_SQL).fetchall()],
            "activity_routine_logs": [dict(r) for r in conn.execute(ACTIVITY_ROUTINE_LOGS_EXPORT_SQL).fetchall()],
            "anatomy_pins": [dict(r) for r in conn.execute(ANATOMY_PINS_EXPORT_SQL).fetchall()],
            "anatomy_pin_cards": [dict(r) for r in conn.execute(ANATOMY_PIN_CARDS_EXPORT_SQL).fetchall()],
        }


@router.post("/sync/diff")
def sync_diff(pkg: SyncPackage, request: Request):
    with session(request, write=False) as conn:
        # 原因：只比 title/body 會讓只改整理狀態、型態、出處的卡片被當成「未變更」而靜默漏同步；欄位須與 sync_apply 會寫入的欄位一致。
        db_cards = {r["id"]: dict(r) for r in conn.execute("SELECT id, title, body, card_type, curation_status, sources, updated_at FROM cards").fetchall()}
        cards_new = []
        cards_updated = []
        cards_unchanged_count = 0

        for c in pkg.cards:
            if c.id not in db_cards:
                cards_new.append({
                    "id": c.id,
                    "title": c.title,
                    "body": c.body,
                    "updated_at": c.updated_at,
                })
            else:
                db_c = db_cards[c.id]
                # 只要標題或內文與電腦端不同即列入不一致清單，避免時鐘偏差或雙向修改時靜默吞掉較舊時間戳的編輯；
                # 前端 SyncModal 預設只勾選 new_updated_at > old_updated_at 者，因此不會誤覆蓋電腦端較新內容。
                diff_fields = []
                if c.title != db_c["title"]: diff_fields.append("標題")
                if c.body != db_c["body"]: diff_fields.append("內容")
                if c.card_type.value != db_c["card_type"]: diff_fields.append("型態")
                if c.curation_status.value != db_c["curation_status"]: diff_fields.append("整理狀態")
                if c.sources is not None and c.sources != parse_sources(db_c["sources"]): diff_fields.append("出處")
                if diff_fields:
                    cards_updated.append({
                        "id": c.id,
                        "title": c.title,
                        "old_title": db_c["title"],
                        "new_title": c.title,
                        "old_body": db_c["body"],
                        "new_body": c.body,
                        "old_card_type": db_c["card_type"],
                        "new_card_type": c.card_type.value,
                        "old_curation_status": db_c["curation_status"],
                        "new_curation_status": c.curation_status.value,
                        "diff_fields": diff_fields,
                        "old_updated_at": db_c["updated_at"],
                        "new_updated_at": c.updated_at,
                    })
                else:
                    cards_unchanged_count += 1

        db_tags = {r["id"]: dict(r) for r in conn.execute("SELECT id, name, axis, facet, definition, parent_id FROM tags").fetchall()}
        tags_new = []
        tags_updated = []
        for t in pkg.tags:
            if t.id not in db_tags:
                tags_new.append(t.model_dump())
            else:
                db_t = db_tags[t.id]
                if (
                    t.name != db_t["name"]
                    or t.facet != db_t["facet"]
                    or t.definition != db_t["definition"]
                    or t.parent_id != db_t["parent_id"]
                ):
                    tags_updated.append(t.model_dump())

        db_ct = {(r["card_id"], r["tag_id"]) for r in conn.execute("SELECT card_id, tag_id FROM card_tags").fetchall()}
        card_tags_new = [
            ct.model_dump() for ct in pkg.card_tags if (ct.card_id, ct.tag_id) not in db_ct
        ]

        db_links_map = {
            (r["source_id"], r["target_id"], r["relation_type"]): {"status": r["status"], "reason": r["reason"] or ""}
            for r in conn.execute("SELECT source_id, target_id, relation_type, status, reason FROM links").fetchall()
        }
        links_new = []
        links_updated = []
        for l in pkg.links:
            key = (l.source_id, l.target_id, l.relation_type.value)
            if key not in db_links_map:
                links_new.append(l.model_dump(mode="json"))
            else:
                cur_l = db_links_map[key]
                if l.status.value != cur_l["status"] or l.reason.strip() != cur_l["reason"]:
                    links_updated.append({
                        **l.model_dump(mode="json"),
                        "old_status": cur_l["status"],
                        "old_reason": cur_l["reason"],
                    })

        db_bc = {(r["board_id"], r["card_id"]) for r in conn.execute("SELECT board_id, card_id FROM board_cards").fetchall()}
        board_cards_new = [
            bc.model_dump() for bc in pkg.board_cards if (bc.board_id, bc.card_id) not in db_bc
        ]

        db_streams = {
            r["id"]: dict(r)
            for r in conn.execute(
                """SELECT id, day, position, kind, title, status, recall_text, review_text,
                          peeked_at, unlocked_at, converted_card_id, created_at, updated_at
                   FROM daily_streams"""
            ).fetchall()
        }
        daily_streams_new = []
        daily_streams_updated = []
        daily_streams_unchanged_count = 0
        for s in pkg.daily_streams or []:
            if s.id not in db_streams:
                daily_streams_new.append(s.model_dump(mode="json"))
            else:
                db_s = db_streams[s.id]
                diff_fields = []
                if s.title != db_s["title"]:
                    diff_fields.append("標題")
                if s.status.value != db_s["status"]:
                    diff_fields.append("狀態")
                if s.recall_text != db_s["recall_text"]:
                    diff_fields.append("回憶提取")
                if s.review_text != db_s["review_text"]:
                    diff_fields.append("對照／內文")
                if s.converted_card_id != db_s["converted_card_id"]:
                    diff_fields.append("轉卡片狀態")
                if s.peeked_at != db_s["peeked_at"] or s.unlocked_at != db_s["unlocked_at"]:
                    diff_fields.append("提示／解鎖紀錄")
                if diff_fields:
                    daily_streams_updated.append({
                        "id": s.id,
                        "day": s.day,
                        "kind": s.kind.value,
                        "title": s.title,
                        "old_title": db_s["title"],
                        "new_title": s.title,
                        "old_status": db_s["status"],
                        "new_status": s.status.value,
                        "old_recall_text": db_s["recall_text"],
                        "new_recall_text": s.recall_text,
                        "old_review_text": db_s["review_text"],
                        "new_review_text": s.review_text,
                        "old_converted_card_id": db_s["converted_card_id"],
                        "new_converted_card_id": s.converted_card_id,
                        "diff_fields": diff_fields,
                        "old_updated_at": db_s["updated_at"],
                        "new_updated_at": s.updated_at,
                    })
                else:
                    daily_streams_unchanged_count += 1

        db_dsc = {
            (r["stream_id"], r["card_id"])
            for r in conn.execute("SELECT stream_id, card_id FROM daily_stream_cards").fetchall()
        }
        daily_stream_cards_new = [
            b.model_dump(mode="json")
            for b in (pkg.daily_stream_cards or [])
            if (b.stream_id, b.card_id) not in db_dsc
        ]

        db_boards = {
            r["id"]: {
                "name": r["name"],
                "kind": r["kind"] or "board",
                "mindmap_title": r["mindmap_title"] or "",
                "updated_at": r["updated_at"],
            }
            for r in conn.execute("SELECT id, name, kind, mindmap_title, updated_at FROM boards").fetchall()
        }
        pkg_boards_map = {b.id: b for b in pkg.boards}
        db_mn_by_board: dict[str, dict[str, dict[str, Any]]] = {}
        for r in conn.execute(
            """SELECT id, board_id, parent_id, sort_order, type, text, edge_label,
                      ref_id, ref_title_snapshot, collapsed, created_at, updated_at
               FROM mind_nodes"""
        ).fetchall():
            db_mn_by_board.setdefault(r["board_id"], {})[r["id"]] = dict(r)
        pkg_mn_by_board: dict[str, dict[str, dict[str, Any]]] = {}
        for mn in pkg.mind_nodes or []:
            pkg_mn_by_board.setdefault(mn.board_id, {})[mn.id] = mn.model_dump(mode="json")

        target_mm_boards = (
            list(dict.fromkeys(pkg.mindmap_board_ids))
            if pkg.mindmap_board_ids is not None
            else list(dict.fromkeys(pkg_mn_by_board.keys()))
        )
        mindmaps_updated = []
        for bid in target_mm_boards:
            db_b = db_boards.get(bid)
            pkg_b = pkg_boards_map.get(bid)
            old_title = db_b["mindmap_title"] if db_b else ""
            new_title = pkg_b.mindmap_title if (pkg_b and pkg_b.mindmap_title is not None) else old_title
            title_changed = old_title != new_title

            old_nodes = db_mn_by_board.get(bid, {})
            new_nodes = pkg_mn_by_board.get(bid, {})
            added_count = sum(1 for nid in new_nodes if nid not in old_nodes)
            removed_count = sum(1 for nid in old_nodes if nid not in new_nodes)
            updated_count = 0
            for nid, nn in new_nodes.items():
                on = old_nodes.get(nid)
                if on is None:
                    continue
                if (
                    nn["parent_id"] != on["parent_id"]
                    or nn["sort_order"] != on["sort_order"]
                    or nn["type"] != on["type"]
                    or nn["text"] != on["text"]
                    or nn["edge_label"] != on["edge_label"]
                    or nn["ref_id"] != on["ref_id"]
                    or nn["collapsed"] != on["collapsed"]
                ):
                    updated_count += 1

            if title_changed or added_count or updated_count or removed_count:
                old_ts = max((n["updated_at"] for n in old_nodes.values()), default="")
                if not old_ts and db_b and title_changed:
                    old_ts = db_b["updated_at"]
                new_ts = max((n["updated_at"] for n in new_nodes.values()), default="") or pkg.exported_at
                board_name = db_b["name"] if db_b else (pkg_b.name if pkg_b else bid)
                mindmaps_updated.append(
                    {
                        "board_id": bid,
                        "board_name": board_name,
                        "old_mindmap_title": old_title,
                        "new_mindmap_title": new_title,
                        "title_changed": title_changed,
                        "added_count": added_count,
                        "updated_count": updated_count,
                        "removed_count": removed_count,
                        "old_node_count": len(old_nodes),
                        "new_node_count": len(new_nodes),
                        "old_updated_at": old_ts,
                        "new_updated_at": new_ts,
                        "is_newer": (not old_ts) or _iso_ge(new_ts, old_ts),
                    }
                )

        # 自由心智圖＋分組框＋便利貼原子差異比對（方案 2B／方案 B1）：僅在封包有帶 board_sketch_nodes 時比對
        sketch_boards_updated = []
        if pkg.board_sketch_nodes is not None:
            db_sn_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for r in conn.execute(BOARD_SKETCH_NODES_EXPORT_SQL).fetchall():
                db_sn_by_board.setdefault(r["board_id"], {})[r["id"]] = dict(r)
            db_se_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for r in conn.execute(BOARD_SKETCH_EDGES_EXPORT_SQL).fetchall():
                db_se_by_board.setdefault(r["board_id"], {})[r["id"]] = dict(r)
            db_bg_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for r in conn.execute("SELECT id, board_id, label, x, y, w, h, color, created_at FROM board_groups").fetchall():
                db_bg_by_board.setdefault(r["board_id"], {})[r["id"]] = dict(r)
            db_bn_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for r in conn.execute("SELECT id, board_id, text, x, y, w, h, color, created_at FROM board_notes").fetchall():
                db_bn_by_board.setdefault(r["board_id"], {})[r["id"]] = dict(r)

            pkg_sn_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for sn in pkg.board_sketch_nodes:
                pkg_sn_by_board.setdefault(sn.board_id, {})[sn.id] = sn.model_dump(mode="json")
            pkg_se_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for se in pkg.board_sketch_edges or []:
                pkg_se_by_board.setdefault(se.board_id, {})[se.id] = se.model_dump(mode="json")
            pkg_bg_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for bg in pkg.board_groups:
                pkg_bg_by_board.setdefault(bg.board_id, {})[bg.id] = bg.model_dump(mode="json")
            pkg_bn_by_board: dict[str, dict[str, dict[str, Any]]] = {}
            for bn in pkg.board_notes or []:
                pkg_bn_by_board.setdefault(bn.board_id, {})[bn.id] = bn.model_dump(mode="json")

            target_sketch_boards = (
                list(dict.fromkeys(pkg.sketch_board_ids))
                if pkg.sketch_board_ids is not None
                else list(
                    dict.fromkeys(
                        list(pkg_sn_by_board.keys())
                        + list(pkg_se_by_board.keys())
                        + [b.id for b in pkg.boards if b.kind and b.kind.value == "sketch"]
                    )
                )
            )
            for bid in target_sketch_boards:
                db_b = db_boards.get(bid)
                pkg_b = pkg_boards_map.get(bid)
                if db_b is None and pkg_b is None:
                    continue
                old_kind = db_b["kind"] if db_b else "board"
                new_kind = pkg_b.kind.value if (pkg_b and pkg_b.kind is not None) else old_kind
                old_nodes = db_sn_by_board.get(bid, {})
                new_nodes = pkg_sn_by_board.get(bid, {})
                old_edges = db_se_by_board.get(bid, {})
                new_edges = pkg_se_by_board.get(bid, {})
                old_groups = db_bg_by_board.get(bid, {})
                new_groups = pkg_bg_by_board.get(bid, {})
                old_notes = db_bn_by_board.get(bid, {})
                # 舊封包不含 board_notes 時以本機便利貼視同未變動，避免誤報刪除本機便利貼
                new_notes = pkg_bn_by_board.get(bid, {}) if pkg.board_notes is not None else old_notes

                old_ver = (
                    _sketch_bundle_fingerprint(
                        list(old_nodes.values()),
                        list(old_edges.values()),
                        list(old_groups.values()),
                        list(old_notes.values()),
                    )
                    if db_b is not None
                    else ""
                )
                new_ver = _sketch_bundle_fingerprint(
                    list(new_nodes.values()),
                    list(new_edges.values()),
                    list(new_groups.values()),
                    list(new_notes.values()),
                )
                is_new_board = db_b is None
                name_changed = (
                    not is_new_board
                    and old_kind == "sketch"
                    and new_kind == "sketch"
                    and pkg_b is not None
                    and pkg_b.name != db_b["name"]
                )
                if is_new_board or old_ver != new_ver or name_changed:
                    def _count_diff(old_m, new_m, cmp_fn):
                        added = sum(1 for k in new_m if k not in old_m)
                        removed = sum(1 for k in old_m if k not in new_m)
                        updated = sum(1 for k, nv in new_m.items() if k in old_m and not cmp_fn(old_m[k], nv))
                        return added, updated, removed

                    n_add, n_upd, n_rem = _count_diff(
                        old_nodes,
                        new_nodes,
                        lambda a, b: (
                            a["text"] == b["text"]
                            and a["role"] == b["role"]
                            and a["style"] == b["style"]
                            and a["color"] == b["color"]
                            and int(a["done"]) == int(b["done"])
                            and round(float(a["x"]), 4) == round(float(b["x"]), 4)
                            and round(float(a["y"]), 4) == round(float(b["y"]), 4)
                            and round(float(a["w"]), 4) == round(float(b["w"]), 4)
                            and round(float(a["h"]), 4) == round(float(b["h"]), 4)
                        ),
                    )
                    e_add, e_upd, e_rem = _count_diff(
                        old_edges,
                        new_edges,
                        lambda a, b: (
                            a["source_kind"] == b["source_kind"]
                            and a["source_id"] == b["source_id"]
                            and a["target_kind"] == b["target_kind"]
                            and a["target_id"] == b["target_id"]
                            and a["line_style"] == b["line_style"]
                            and a["label"] == b["label"]
                        ),
                    )
                    g_add, g_upd, g_rem = _count_diff(
                        old_groups,
                        new_groups,
                        lambda a, b: (
                            a["label"] == b["label"]
                            and a["color"] == b["color"]
                            and round(float(a["x"]), 4) == round(float(b["x"]), 4)
                            and round(float(a["y"]), 4) == round(float(b["y"]), 4)
                            and round(float(a["w"]), 4) == round(float(b["w"]), 4)
                            and round(float(a["h"]), 4) == round(float(b["h"]), 4)
                        ),
                    )
                    nt_add, nt_upd, nt_rem = _count_diff(
                        old_notes,
                        new_notes,
                        lambda a, b: (
                            a["text"] == b["text"]
                            and a["color"] == b["color"]
                            and round(float(a["x"]), 4) == round(float(b["x"]), 4)
                            and round(float(a["y"]), 4) == round(float(b["y"]), 4)
                            and round(float(a["w"]), 4) == round(float(b["w"]), 4)
                            and round(float(a["h"] if a.get("h") is not None else NOTE_DEFAULT_H), 4)
                            == round(float(b["h"] if b.get("h") is not None else NOTE_DEFAULT_H), 4)
                        ),
                    )
                    old_ts = max(
                        [n["updated_at"] for n in old_nodes.values()] + [e["updated_at"] for e in old_edges.values()],
                        default="",
                    )
                    if not old_ts and db_b:
                        old_ts = db_b["updated_at"]
                    new_ts = max(
                        [n["updated_at"] for n in new_nodes.values()] + [e["updated_at"] for e in new_edges.values()],
                        default="",
                    ) or (pkg_b.updated_at if pkg_b and pkg_b.updated_at else "") or pkg.exported_at
                    has_sketch_delta = (n_add + n_upd + n_rem + e_add + e_upd + e_rem) > 0
                    is_newer = is_new_board or (has_sketch_delta and ((not old_ts) or _iso_gt(new_ts, old_ts)))
                    sketch_boards_updated.append(
                        {
                            "board_id": bid,
                            "board_name": db_b["name"] if db_b else (pkg_b.name if pkg_b else bid),
                            "board_kind": new_kind,
                            "is_new_board": is_new_board,
                            "nodes_added": n_add,
                            "nodes_updated": n_upd,
                            "nodes_removed": n_rem,
                            "edges_added": e_add,
                            "edges_updated": e_upd,
                            "edges_removed": e_rem,
                            "groups_changed": g_add + g_upd + g_rem,
                            "notes_changed": nt_add + nt_upd + nt_rem,
                            "old_version": old_ver,
                            "old_updated_at": old_ts,
                            "new_updated_at": new_ts,
                            "is_newer": is_newer,
                        }
                    )

        tombstones_pending = []
        for tb in pkg.tombstones or []:
            etype = tb.entity_type.value
            ekey = tb.entity_key
            local_exists = False
            local_updated_at: Optional[str] = None
            label = tb.label_snapshot
            if etype == "card":
                row = conn.execute("SELECT title, updated_at FROM cards WHERE id = ?", (ekey,)).fetchone()
                if row:
                    local_exists = True
                    local_updated_at = row["updated_at"]
                    label = row["title"] or label or ekey[:8]
            elif etype == "tag":
                row = conn.execute("SELECT name FROM tags WHERE id = ?", (ekey,)).fetchone()
                if row:
                    local_exists = True
                    label = row["name"]
            elif etype == "card_tag":
                parts = ekey.split("|", 1)
                if len(parts) == 2:
                    row = conn.execute(
                        "SELECT 1 FROM card_tags WHERE card_id = ? AND tag_id = ?", (parts[0], parts[1])
                    ).fetchone()
                    if row:
                        local_exists = True
                        if not label:
                            c_r = conn.execute("SELECT title FROM cards WHERE id = ?", (parts[0],)).fetchone()
                            t_r = conn.execute("SELECT name FROM tags WHERE id = ?", (parts[1],)).fetchone()
                            label = f"{(c_r['title'] if c_r else '') or parts[0][:8]} / {t_r['name'] if t_r else parts[1][:8]}"
            elif etype == "link":
                parts = ekey.split("|", 2)
                if len(parts) == 3:
                    s_id, t_id = canonical_endpoints(parts[2], parts[0], parts[1])
                    row = conn.execute(
                        "SELECT 1 FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                        (s_id, t_id, parts[2]),
                    ).fetchone()
                    if row:
                        local_exists = True
                        label = label or parts[2]
            elif etype == "board":
                row = conn.execute("SELECT name, updated_at FROM boards WHERE id = ?", (ekey,)).fetchone()
                if row:
                    local_exists = True
                    local_updated_at = row["updated_at"]
                    label = row["name"]
            elif etype == "board_card":
                parts = ekey.split("|", 1)
                if len(parts) == 2:
                    row = conn.execute(
                        "SELECT 1 FROM board_cards WHERE board_id = ? AND card_id = ?", (parts[0], parts[1])
                    ).fetchone()
                    if row:
                        local_exists = True
            elif etype == "daily_stream":
                row = conn.execute("SELECT day, title, updated_at FROM daily_streams WHERE id = ?", (ekey,)).fetchone()
                if row:
                    local_exists = True
                    local_updated_at = row["updated_at"]
                    label = f"{row['day']} {row['title']}".strip()
            elif etype == "daily_stream_card":
                parts = ekey.split("|", 1)
                if len(parts) == 2:
                    row = conn.execute(
                        "SELECT 1 FROM daily_stream_cards WHERE stream_id = ? AND card_id = ?", (parts[0], parts[1])
                    ).fetchone()
                    if row:
                        local_exists = True

            if local_exists:
                has_conflict = bool(local_updated_at and _iso_gt(local_updated_at, tb.deleted_at))
                tombstones_pending.append(
                    {
                        "entity_type": etype,
                        "entity_key": ekey,
                        "deleted_at": tb.deleted_at,
                        "label_snapshot": label,
                        "local_updated_at": local_updated_at,
                        "has_conflict": has_conflict,
                    }
                )

        return {
            "source_device": pkg.source_device,
            "exported_at": pkg.exported_at,
            "cards_new": cards_new,
            "cards_updated": cards_updated,
            "cards_unchanged_count": cards_unchanged_count,
            "tags_new": tags_new,
            "tags_updated": tags_updated,
            "card_tags_new": card_tags_new,
            "links_new": links_new,
            "links_updated": links_updated,
            "board_cards_new": board_cards_new,
            "daily_streams_new": daily_streams_new,
            "daily_streams_updated": daily_streams_updated,
            "daily_streams_unchanged_count": daily_streams_unchanged_count,
            "daily_stream_cards_new": daily_stream_cards_new,
            "mindmaps_updated": mindmaps_updated,
            "sketch_boards_updated": sketch_boards_updated,
            "tombstones_pending": tombstones_pending,
        }


from .schemas import SyncSaveFileRequest, SystemFilePickRequest

_TK_PICKER_SCRIPT = """
import json, os, sys, tkinter as tk
from tkinter import filedialog

cfg = json.loads(sys.argv[1])
root = tk.Tk()
root.withdraw()
try:
    root.attributes("-topmost", True)
except Exception:
    pass

init_dir = cfg.get("init_dir") or os.path.expanduser("~")
init_file = cfg.get("init_file") or ""
title = cfg.get("title") or "選取檔案"

if cfg.get("mode") == "save":
    filetypes = [("JSON 備份檔", "*.json"), ("所有檔案", "*.*")]
    path = filedialog.asksaveasfilename(
        parent=root,
        title=title,
        initialdir=init_dir,
        initialfile=init_file or "cardboard_auto_backup.json",
        defaultextension=".json",
        filetypes=filetypes,

    )
else:
    path = filedialog.askopenfilename(
        parent=root,
        title=title,
        initialdir=init_dir,
        initialfile=init_file,
    )

root.destroy()
print(json.dumps({"path": path or ""}), flush=True)
"""


@router.post("/system/pick-file")
def pick_system_file(payload: SystemFilePickRequest):
    """喚起本機作業系統原生檔案選取視窗，回傳經過安全驗證的絕對路徑。"""
    init_dir = ""
    init_file = payload.default_name or ""
    if payload.initial_path and payload.initial_path.strip():
        try:
            p = Path(os.path.expanduser(payload.initial_path.strip()))
            if p.is_dir():
                init_dir = str(p)
            elif p.parent.is_dir():
                init_dir = str(p.parent)
                if not init_file:
                    init_file = p.name
        except OSError:
            pass

    cfg_json = json.dumps({
        "mode": payload.mode,
        "title": payload.title,
        "init_dir": init_dir,
        "init_file": init_file,
    })
    try:
        proc = subprocess.run(
            [sys.executable, "-c", _TK_PICKER_SCRIPT, cfg_json],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=300,
        )
    except subprocess.TimeoutExpired:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, "檔案選取視窗逾時關閉")
    except OSError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"無法啟動系統檔案選取視窗：{e}")

    if proc.returncode != 0:
        err_msg = (proc.stderr or "").strip()
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"開啟檔案選取視窗失敗：{err_msg or '未知錯誤'}")

    try:
        out = json.loads(proc.stdout.strip().splitlines()[-1])
        raw_picked = (out.get("path") or "").strip()
    except (ValueError, IndexError) as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"解析選取檔案路徑失敗：{e}")

    if not raw_picked:
        return {"cancelled": True, "path": None}

    target = resolve_safe_path(raw_picked)
    return {"cancelled": False, "path": str(target)}


def _backup_fingerprint(pkg: dict) -> str:
    """備份內容指紋：排除匯出時間（每次都不同），其餘完全相同就視為沒有變動。"""
    body = {k: v for k, v in pkg.items() if k != "exported_at"}
    return hashlib.sha256(json.dumps(body, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def read_existing_backup(target: Path) -> Optional[dict]:
    """讀取備份目標現有的內容：不存在或空檔回 None；有內容卻不是本程式的備份檔就拒絕，避免選錯檔案時把別的資料蓋掉。"""
    if not target.exists():
        return None
    if not target.is_file():
        raise AppError(ErrorCode.VALIDATION_ERROR, "目標路徑已存在但不是普通檔案", {"file_path": str(target)})
    raw = target.read_bytes()
    if not raw.strip():
        return None
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError):
        data = None
    if not isinstance(data, dict) or not isinstance(data.get("cards"), list) or "exported_at" not in data:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "目標檔案已存在，但不是本程式產生的備份檔，拒絕覆蓋；請改選一個新的檔案",
            {"file_path": str(target)},
        )
    return data


def list_auto_backups(target: Path) -> list[tuple[str, Path]]:
    """cardboard_backups/ 內屬於這個備份目標的歷史版本，新的在前（檔名為 stem.YYYYMMDD_HHMMSS_ffffff.副檔名，UTC）。"""
    backup_dir = target.parent / "cardboard_backups"
    if not backup_dir.is_dir():
        return []
    pat = re.compile(rf"^{re.escape(target.stem)}\.(\d{{8}}_\d{{6}}_\d{{6}}){re.escape(target.suffix)}$")
    found = [(m.group(1), f) for f in backup_dir.iterdir() if f.is_file() and (m := pat.match(f.name))]
    return sorted(found, key=lambda x: x[0], reverse=True)


def prune_auto_backups(target: Path) -> None:
    """保留最新 AUTO_BACKUP_KEEP_RECENT 份，加上最近 AUTO_BACKUP_KEEP_DAYS 天內每個本機日曆日的最新一份。"""
    found = list_auto_backups(target)
    keep = {f for _, f in found[:AUTO_BACKUP_KEEP_RECENT]}
    cutoff = (datetime.now().astimezone() - timedelta(days=AUTO_BACKUP_KEEP_DAYS)).date()
    seen_days: set = set()
    for ts, f in found:
        day = datetime.strptime(ts, "%Y%m%d_%H%M%S_%f").replace(tzinfo=timezone.utc).astimezone().date()
        if day >= cutoff and day not in seen_days:
            seen_days.add(day)
            keep.add(f)
    for _, f in found:
        if f not in keep:
            try:
                f.unlink()  # 清舊備份失敗只會多留檔案，不影響本次備份
            except OSError:
                pass


def rotate_auto_backup(target: Path) -> Path:
    """把現有的備份檔複製進 cardboard_backups/（先寫 .part 再改名，不會留下寫到一半的歷史檔），再依保留規則清舊的。"""
    backup_dir = target.parent / "cardboard_backups"
    backup_dir.mkdir(exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    dest = backup_dir / f"{target.stem}.{ts}{target.suffix}"
    part = dest.with_name(dest.name + ".part")
    shutil.copy2(target, part)
    os.replace(part, dest)
    prune_auto_backups(target)
    return dest


@router.post("/sync/save-file")
def sync_save_file(payload: SyncSaveFileRequest, request: Request):
    """將當前電腦端完整資料快照以原子替換方式安全覆寫至本機硬碟的指定檔案路徑。"""
    target = resolve_safe_path(payload.target_path)
    existing = read_existing_backup(target)  # 先驗證：不是備份檔就拒絕，此時尚未動任何檔案
    pkg_data = sync_export(request)
    out_bytes = json.dumps(pkg_data, ensure_ascii=False, indent=2).encode("utf-8")

    # 原因：固定路徑只有一個檔，每次覆寫都會蓋掉上一份；資料出問題（誤刪、錯誤還原）後下一次備份就把最後一份好的也蓋掉。
    # 內容有變動才留舊版：沒變動時定時備份會留下一模一樣的副本，很快擠掉真正有用的歷史。
    # 留不下舊版就不覆寫：舊檔是唯一一份，寧可這次備份失敗並報錯，也不要靜默蓋掉。
    kept_previous = False
    if existing is not None and _backup_fingerprint(existing) != _backup_fingerprint(pkg_data):
        try:
            rotate_auto_backup(target)
            kept_previous = True
        except OSError as e:
            raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"無法保留舊的備份檔，已取消這次備份（舊檔未被覆蓋）：{e}")

    temp_file_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile("wb", dir=str(target.parent), delete=False) as tf:
            temp_file_path = Path(tf.name)
            tf.write(out_bytes)
            tf.flush()
            os.fsync(tf.fileno())
        os.replace(temp_file_path, target)
        temp_file_path = None
    except PermissionError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"寫入備份檔案權限不足：{e}")
    except OSError as e:
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"寫入備份檔案失敗：{e}")
    finally:
        if temp_file_path and temp_file_path.exists():
            try:
                temp_file_path.unlink()
            except OSError:
                pass

    history = list_auto_backups(target)
    return {
        "saved": True,
        "path": str(target),
        "exported_at": pkg_data["exported_at"],
        "kept_previous": kept_previous,
        "history_count": len(history),
        "history_dir": str(target.parent / "cardboard_backups") if history else None,
    }


SNAPSHOT_KEEP = 5


def _parse_iso_dt(raw: str) -> Optional[datetime]:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _iso_gt(a: str, b: str) -> bool:
    da, db = _parse_iso_dt(a), _parse_iso_dt(b)
    if da is not None and db is not None:
        return da > db
    return a > b


def _iso_ge(a: str, b: str) -> bool:
    da, db = _parse_iso_dt(a), _parse_iso_dt(b)
    if da is not None and db is not None:
        return da >= db
    return a >= b


def _assert_mind_nodes_acyclic(nodes: list[dict[str, Any]]) -> None:
    by_board: dict[str, dict[str, Optional[str]]] = {}
    for mn in nodes:
        by_board.setdefault(mn["board_id"], {})[mn["id"]] = mn["parent_id"]
    for bid, parent_of in by_board.items():
        for nid, pid in parent_of.items():
            if pid is not None and pid not in parent_of:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "心智圖節點的父節點不存在於同一塊白板",
                    {"board_id": bid, "node_id": nid, "parent_id": pid},
                )
            seen = {nid}
            cur = pid
            while cur is not None:
                if cur in seen:
                    raise AppError(
                        ErrorCode.CYCLE_DETECTED,
                        "心智圖節點父子關係存在循環，拒絕寫入",
                        {"board_id": bid, "node_id": nid},
                    )
                seen.add(cur)
                cur = parent_of.get(cur)


def snapshot_db_before_overwrite(db_path: Path) -> Path:
    """覆蓋還原前用 SQLite backup API 留一份整庫一致性快照，回傳快照路徑；失敗就丟錯，呼叫端不得繼續還原。"""
    snap_dir = db_path.parent / "cardboard_snapshots"
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    dest = snap_dir / f"{db_path.stem}.pre_overwrite.{ts}{db_path.suffix}"
    part = dest.with_name(dest.name + ".part")
    try:
        snap_dir.mkdir(parents=True, exist_ok=True)
        src_conn = sqlite3.connect(db_path)
        dst_conn = sqlite3.connect(part)
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()
        os.replace(part, dest)
        snaps = sorted(
            [f for f in snap_dir.iterdir() if f.is_file() and f.name.startswith(f"{db_path.stem}.pre_overwrite.")],
            key=lambda f: f.name,
            reverse=True,
        )
        for old in snaps[SNAPSHOT_KEEP:]:
            try:
                old.unlink()
            except OSError:
                pass
        return dest
    except (OSError, sqlite3.Error) as e:
        if part.exists():
            try:
                part.unlink()
            except OSError:
                pass
        raise AppError(ErrorCode.FILE_OPERATION_ERROR, f"覆蓋還原前建立資料庫快照失敗，已中止還原：{e}") from e


@router.post("/sync/overwrite")
def sync_overwrite(pkg: SyncPackage, request: Request):
    """【選項 1-C】完整覆蓋還原：在單一 SQLite 交易內清空資料表，並 100% 依外鍵相依順序寫入備份檔內容。"""
    # 原因：差異封包只含部分卡片，覆蓋還原會把全庫清成只剩這幾張；檢查放在開啟交易之前，被擋下時資料庫完全不會被動到。
    if pkg.is_partial:
        raise AppError(ErrorCode.VALIDATION_ERROR, "此封包為篩選差異檔（is_partial），不可用於完整覆蓋還原；請改用「合併匯入」或選取完整備份檔")
    if pkg.mind_nodes is not None:
        _assert_mind_nodes_acyclic([mn.model_dump(mode="json") for mn in pkg.mind_nodes])
    # 原因：快照必須在開啟交易、清空資料表之前建立；建立失敗會丟 FILE_OPERATION_ERROR，整個還原不會開始。
    snap_path = snapshot_db_before_overwrite(request.app.state.settings.db_path)
    daily_pruned = {"bindings": 0, "converted_refs": 0}  # 封包不含日誌時，補不回的綁定／已轉卡片標記數量
    notes_pruned = 0  # 封包不含靈感筆記時，因所屬白板已不存在而補不回的便利貼數量
    patterns_pruned = 0  # 封包不含關係句型時，因橋樑標籤已不存在而補不回的句型數量
    questions_pruned = 0  # 封包不含問題白板結構時，因白板或母白板已不存在而補不回的問題白板數量
    relations_pruned = 0  # 封包不含問題關聯時，因任一端白板已不存在而補不回的關聯數量
    images_pruned = 0  # 封包不含白板圖片時，因所屬白板已不存在而補不回的圖片數量
    image_links_pruned = 0  # 封包不含白板圖片時，因圖片已捨棄或卡片不在同一塊白板上而補不回的連線數量
    relation_patterns_pruned = 0  # 保留本機關係句型時，因橋樑標籤已不在備份內而補不回的句型數量
    card_relations_pruned = 0  # 保留本機關係句時，因卡片已不存在或其句型被捨棄而補不回的筆數
    mind_nodes_pruned = 0  # 封包不含心智圖時，因所屬白板已不存在而補不回的節點數量
    sketch_nodes_pruned = 0  # 封包不含自由心智圖時，因所屬白板已不存在而補不回的分支格數量
    sketch_edges_pruned = 0  # 封包不含自由心智圖時，因端點不存在而補不回的視覺連線數量
    anatomy_pin_cards_pruned = 0  # 封包不含 3D 解剖點位時，因卡片已不存在而補不回的點位卡片綁定數量
    # 原因：下面的清空與重灌依賴 foreign_keys = OFF（不連鎖刪除、可任意順序清表）；
    # 在 BEGIN 之後才執行 PRAGMA 是空操作，所以改由 session 在開交易前關閉
    with session(request, write=True, enforce_fk=False) as conn:
        try:
            # 本機檔案綁定不在備份封包裡（匯出時已清空）：先記下舊內文，還原後只有內文未變才保留 hash/mtime，
            # 若還原成較舊內文則清空 hash/mtime，強制下次寫入實體檔時觸發 FILE_CONFLICT 保護硬碟上的新代碼
            file_bindings = [
                (r["file_path"], r["file_hash"], r["file_mtime"], r["body"], r["id"])
                for r in conn.execute(
                    "SELECT id, body, file_path, file_hash, file_mtime FROM cards WHERE file_path IS NOT NULL"
                )
            ]



            # 1. 清空所有舊資料（按相反外鍵順序）
            # 日誌（比照上面的 file_bindings）：封包有帶就整批覆蓋；沒帶就保留現有主題串，
            # 先記下綁定與已轉卡片標記並明確清掉（不依賴 FK 是否連鎖），覆蓋 cards 後對仍存在的卡片補回
            kept_bindings: list[tuple[str, str, str]] = []
            kept_converted: list[tuple[str, str]] = []
            if pkg.daily_streams is None:
                kept_bindings = [
                    (r["stream_id"], r["card_id"], r["created_at"])
                    for r in conn.execute("SELECT stream_id, card_id, created_at FROM daily_stream_cards")
                ]
                kept_converted = [
                    (r["converted_card_id"], r["id"])
                    for r in conn.execute(
                        "SELECT id, converted_card_id FROM daily_streams WHERE converted_card_id IS NOT NULL"
                    )
                ]
                conn.execute("DELETE FROM daily_stream_cards")
                conn.execute("UPDATE daily_streams SET converted_card_id = NULL")
            else:
                conn.execute("DELETE FROM daily_stream_cards")
                conn.execute("DELETE FROM daily_streams")
            # 時間戳：封包有帶就用封包的（PC 完整備份）；沒帶（舊備份、iPad 封包）就沿用本機同一筆的；本機也沒有才用還原當下。
            # 必須在下面清空之前留下；iPad 的 Dexie 沒有標籤、連結的時間戳，iPad 封包一律走「沿用本機」這條
            now = utc_now()
            local_ts = {
                "tags": {r["id"]: r["created_at"] for r in conn.execute("SELECT id, created_at FROM tags")},
                "aliases": {r["alias"].lower(): r["created_at"] for r in conn.execute("SELECT alias, created_at FROM tag_aliases")},
                "links": {
                    (r["source_id"], r["target_id"], r["relation_type"]): r["created_at"]
                    for r in conn.execute("SELECT source_id, target_id, relation_type, created_at FROM links")
                },
                "boards": {
                    r["id"]: (r["created_at"], r["updated_at"], r["mindmap_title"] or "", r["kind"] or "board")
                    for r in conn.execute("SELECT id, created_at, updated_at, mindmap_title, kind FROM boards")
                },
                "board_groups": {r["id"]: r["created_at"] for r in conn.execute("SELECT id, created_at FROM board_groups")},
                "relation_patterns": {r["id"]: r["created_at"] for r in conn.execute("SELECT id, created_at FROM relation_patterns")},
            }
            # 原因：card_relations.pattern_id 是 ON DELETE RESTRICT，必須先於 relation_patterns 清掉；
            # 若封包為 iPad 封包或舊備份（兩欄都沒有），先保留本機既有的句型與關係句，重灌時只修剪已不存在的卡片／標籤參照，避免靜默清空。
            # 封包明確帶了空清單＝備份當下就沒有，照備份還原成空（用「是否缺席」判斷，不能用「是否為空」）。
            preserve_rel_patterns = pkg.relation_patterns is None
            kept_rel_patterns = (
                [dict(r) for r in conn.execute("SELECT id, label, template, bridge_tag_id, note, family, created_at FROM relation_patterns")]
                if preserve_rel_patterns
                else []
            )
            kept_card_relations = (
                [dict(r) for r in conn.execute("SELECT card_id, pattern_id, role_a, role_b, result, free_sentence, updated_at FROM card_relations")]
                if preserve_rel_patterns
                else []
            )
            conn.execute("DELETE FROM card_relations")
            conn.execute("DELETE FROM relation_patterns")
            # 文獻：封包沒帶 literature（舊備份、iPad 封包）時先留下本機的，重灌時只保留卡片仍存在的引用；
            # 原因：覆蓋期間 foreign_keys = OFF，不會連鎖刪除，必須由子到父明確刪除
            kept_lit = (
                {k: [dict(r) for r in conn.execute(sql).fetchall()] for k, sql in LITERATURE_EXPORT_SQL.items()}
                if pkg.literature is None
                else None
            )
            # 原因：foreign_keys = OFF 時不會連鎖刪除；座標必須在刪除前先留下，下面視封包有沒有帶決定要不要沿用
            local_placements = [dict(r) for r in conn.execute(LITERATURE_EXPORT_SQL["board_placements"])]
            conn.execute("DELETE FROM board_literatures")
            conn.execute("DELETE FROM card_literature")
            conn.execute("DELETE FROM literature_collection_items")
            conn.execute("DELETE FROM literature_collections")
            conn.execute("DELETE FROM literature")
            # 原因：覆蓋期間 foreign_keys = OFF，ON DELETE CASCADE 不會觸發，不明確刪除會留下孤兒並讓 foreign_key_check 失敗。
            # 封包沒帶便利貼（舊版匯出）時先留下本機的，下面重灌時只保留所屬白板仍存在者
            kept_notes = (
                [
                    dict(r)
                    for r in conn.execute(
                        "SELECT id, board_id, text, x, y, w, h, color, created_at FROM board_notes"
                    )
                ]
                if pkg.board_notes is None
                else []
            )
            # 問題白板結構：封包沒帶（舊備份、iPad 封包）時先留下本機的，下面重灌時只保留自己與母白板都仍存在者；
            # 原因同上：foreign_keys = OFF 時不會連鎖刪除，必須在刪 boards 之前明確清掉
            kept_questions = (
                [dict(r) for r in conn.execute(BOARD_QUESTIONS_EXPORT_SQL)] if pkg.board_questions is None else []
            )
            # 問題關聯：封包沒帶（舊備份、iPad 封包）時先留下本機的，下面重灌時只保留兩端白板仍存在者；
            # 必須在刪 board_questions／boards 之前明確清掉，否則不是被連鎖刪除就是留下孤兒讓 foreign_key_check 整批失敗
            kept_relations = (
                [dict(r) for r in conn.execute(QUESTION_RELATIONS_EXPORT_SQL)] if pkg.question_relations is None else []
            )
            # 白板圖片與圖片連線：封包沒帶（舊備份、iPad 封包）時先留下本機的，下面重灌時只保留仍成立者。
            # 原因：必須在 DELETE FROM board_cards 之前留下——foreign_keys = OFF 擋不住 trg_board_cards_drop_image_links，
            # 刪 board_cards 會連線一起刪掉，晚留就會讓本機連線靜默消失；下面也明確先刪連線與圖片，不依賴 trigger 或連鎖
            kept_images = [dict(r) for r in conn.execute(BOARD_IMAGES_EXPORT_SQL)] if pkg.board_images is None else []
            kept_image_links = (
                [dict(r) for r in conn.execute(BOARD_IMAGE_LINKS_EXPORT_SQL)] if pkg.board_image_links is None else []
            )
            # 自由心智圖：同樣必須在 DELETE FROM board_groups／board_cards／cards 之前留下，
            # 因為 AFTER DELETE trigger 在 foreign_keys = OFF 時仍會執行
            kept_sketch_nodes = (
                [dict(r) for r in conn.execute(BOARD_SKETCH_NODES_EXPORT_SQL)] if pkg.board_sketch_nodes is None else []
            )
            kept_sketch_edges = (
                [dict(r) for r in conn.execute(BOARD_SKETCH_EDGES_EXPORT_SQL)] if pkg.board_sketch_edges is None else []
            )
            conn.execute("DELETE FROM board_sketch_edges")
            conn.execute("DELETE FROM board_sketch_nodes")
            conn.execute("DELETE FROM board_image_links")
            conn.execute("DELETE FROM board_images")
            conn.execute("DELETE FROM question_relations")
            conn.execute("DELETE FROM board_questions")
            conn.execute("DELETE FROM board_notes")
            conn.execute("DELETE FROM board_groups")
            # 白板卡片的疊放順序：封包沒帶 z（舊備份、iPad 封包）時沿用本機的；必須在刪除前留下，下面重灌時查表
            kept_mind_nodes = (
                [
                    dict(r)
                    for r in conn.execute(
                        """SELECT id, board_id, parent_id, sort_order, type, text, edge_label,
                                  ref_id, ref_title_snapshot, collapsed, created_at, updated_at
                           FROM mind_nodes"""
                    )
                ]
                if pkg.mind_nodes is None
                else []
            )
            kept_tombstones = (
                [
                    dict(r)
                    for r in conn.execute(
                        "SELECT entity_type, entity_key, deleted_at, label_snapshot FROM sync_tombstones"
                    )
                ]
                if pkg.tombstones is None
                else []
            )
            kept_activity_events = (
                [
                    dict(r)
                    for r in conn.execute(
                        """SELECT id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta
                           FROM activity_events"""
                    )
                ]
                if pkg.activity_events is None
                else []
            )
            kept_card_z = {
                (r["board_id"], r["card_id"]): r["z"] for r in conn.execute("SELECT board_id, card_id, z FROM board_cards")
            }
            # 3D 解剖標記點與卡片綁定：封包沒帶（舊備份、iPad 封包）時先留下本機的；
            # 覆蓋期間 foreign_keys = OFF，必須在刪 cards 之前明確清掉，避免孤兒參照讓 foreign_key_check 失敗
            kept_anatomy_pins = (
                [dict(r) for r in conn.execute(ANATOMY_PINS_EXPORT_SQL)]
                if pkg.anatomy_pins is None
                else []
            )
            kept_anatomy_pin_cards = (
                [dict(r) for r in conn.execute(ANATOMY_PIN_CARDS_EXPORT_SQL)]
                if pkg.anatomy_pin_cards is None
                else []
            )
            conn.execute("DELETE FROM anatomy_pin_cards")
            conn.execute("DELETE FROM anatomy_pins")
            conn.execute("DELETE FROM activity_events")
            conn.execute("DELETE FROM sync_tombstones")
            conn.execute("DELETE FROM mind_nodes")
            conn.execute("DELETE FROM board_cards")
            conn.execute("DELETE FROM boards")
            conn.execute("DELETE FROM links")
            conn.execute("DELETE FROM card_tags")
            conn.execute("DELETE FROM tag_aliases")
            conn.execute("DELETE FROM tags")
            conn.execute("DELETE FROM cards")

            # 2. 依序重灌：Cards
            for c in pkg.cards:
                conn.execute(
                    """INSERT INTO cards (id, title, body, card_type, curation_status, sources, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        c.id,
                        c.title,
                        c.body,
                        c.card_type.value,
                        c.curation_status.value,
                        json.dumps(c.sources or [], ensure_ascii=False),
                        c.created_at,
                        c.updated_at,
                    ),
                )

            restored_bodies = {c.id: c.body for c in pkg.cards}
            for fp, fh, fm, old_body, cid in file_bindings:
                keep_sync = cid in restored_bodies and restored_bodies[cid] == old_body
                conn.execute(
                    "UPDATE cards SET file_path = ?, file_hash = ?, file_mtime = ? WHERE id = ?",
                    (fp, fh if keep_sync else None, fm if keep_sync else None, cid),
                )

            # 3. 依序重灌：Tags（依 parent_id 拓撲順序保證父先於子）
            tag_map = {t.id: t for t in pkg.tags}
            pending_tags = list(pkg.tags)
            inserted_tags: set[str] = set()
            while pending_tags:
                ready = [t for t in pending_tags if t.parent_id is None or t.parent_id in inserted_tags]
                if not ready:
                    ready = pending_tags
                for t in ready:
                    tag_created = t.created_at or local_ts["tags"].get(t.id) or now
                    conn.execute(
                        """INSERT OR REPLACE INTO tags (id, name, axis, facet, definition, parent_id, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (t.id, t.name, t.axis.normalized(), t.facet, t.definition, t.parent_id, tag_created),
                    )
                    for a in t.aliases:
                        # 封包沒有別名自己的時間戳：沿用本機同名別名的，沒有就跟所屬標籤一致
                        conn.execute(
                            "INSERT OR REPLACE INTO tag_aliases (alias, tag_id, created_at) VALUES (?, ?, ?)",
                            (a, t.id, local_ts["aliases"].get(a.lower()) or tag_created),
                        )
                    inserted_tags.add(t.id)
                ready_ids = {t.id for t in ready}
                pending_tags = [t for t in pending_tags if t.id not in ready_ids]

            # 4. 依序重灌：CardTags & Links
            for ct in pkg.card_tags:
                conn.execute("INSERT OR REPLACE INTO card_tags (card_id, tag_id) VALUES (?, ?)", (ct.card_id, ct.tag_id))
            for l in pkg.links:
                conn.execute(
                    """INSERT OR REPLACE INTO links (source_id, target_id, relation_type, status, reason, created_at)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (
                        l.source_id,
                        l.target_id,
                        l.relation_type.value,
                        l.status.value,
                        l.reason,
                        l.created_at or local_ts["links"].get((l.source_id, l.target_id, l.relation_type.value)) or now,
                    ),
                )

            # 5. 依序重灌：Boards, BoardCards, BoardGroups
            for b in pkg.boards:
                local_created, local_updated, local_mm_title, local_kind = local_ts["boards"].get(
                    b.id, (None, None, "", "board")
                )
                mm_title = b.mindmap_title if b.mindmap_title is not None else local_mm_title
                b_kind = b.kind.value if b.kind is not None else local_kind
                conn.execute(
                    "INSERT INTO boards (id, name, kind, mindmap_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        b.id,
                        b.name,
                        b_kind,
                        mm_title,
                        b.created_at or local_created or now,
                        b.updated_at or local_updated or now,
                    ),
                )
            for bc in pkg.board_cards:
                conn.execute(
                    "INSERT INTO board_cards (board_id, card_id, x, y, w, h, z) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        bc.board_id,
                        bc.card_id,
                        bc.x if bc.x is not None else BOARD_ORIGIN,  # 座標 0 是合法值，不能用 or 當成缺值
                        bc.y if bc.y is not None else BOARD_ORIGIN,
                        bc.w or DEFAULT_CARD_WIDTH,
                        bc.h,
                        bc.z if bc.z is not None else kept_card_z.get((bc.board_id, bc.card_id), 0),
                    ),
                )
            for bg in pkg.board_groups:
                conn.execute(
                    """INSERT INTO board_groups (id, board_id, label, x, y, w, h, color, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (bg.id, bg.board_id, bg.label, bg.x, bg.y, bg.w, bg.h, bg.color,
                     bg.created_at or local_ts["board_groups"].get(bg.id) or now),
                )

            board_ids = {b.id for b in pkg.boards}
            # 心智圖節點：封包有帶就以封包為準；舊封包缺席（None）時保留本機既有心智圖並修剪已消失白板的孤兒節點
            if pkg.mind_nodes is not None:
                mind_node_rows = [mn.model_dump(mode="json") for mn in pkg.mind_nodes]
            else:
                kept_for_valid_boards = [mn for mn in kept_mind_nodes if mn["board_id"] in board_ids]
                mind_nodes_pruned = len(kept_mind_nodes) - len(kept_for_valid_boards)
                valid_mn_ids = {(mn["board_id"], mn["id"]) for mn in kept_for_valid_boards}
                mind_node_rows = [
                    {
                        **mn,
                        "parent_id": mn["parent_id"]
                        if (mn["board_id"], mn["parent_id"]) in valid_mn_ids
                        else None,
                    }
                    for mn in kept_for_valid_boards
                ]
            for mn in mind_node_rows:
                conn.execute(
                    """INSERT INTO mind_nodes (id, board_id, parent_id, sort_order, type, text, edge_label,
                                               ref_id, ref_title_snapshot, collapsed, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        mn["id"],
                        mn["board_id"],
                        mn["parent_id"],
                        mn["sort_order"],
                        mn["type"],
                        mn["text"],
                        mn["edge_label"],
                        mn["ref_id"],
                        mn["ref_title_snapshot"],
                        mn["collapsed"],
                        mn["created_at"],
                        mn["updated_at"],
                    ),
                )

            # 便利貼：封包有帶就以封包為準（所屬白板不存在會被 foreign_key_check 擋下，與分組框一致）；
            # 沒帶就沿用上面留下的本機資料，且只保留所屬白板仍存在者
            if pkg.board_notes is not None:
                note_rows = [
                    (
                        n.id, n.board_id, n.text, n.x, n.y, n.w,
                        n.h if n.h is not None else NOTE_DEFAULT_H,  # 舊封包沒有高度：補預設高度
                        n.color, n.created_at or now,
                    )
                    for n in pkg.board_notes
                ]
            else:
                note_rows = [
                    (n["id"], n["board_id"], n["text"], n["x"], n["y"], n["w"], n["h"], n["color"], n["created_at"])
                    for n in kept_notes
                    if n["board_id"] in board_ids
                ]
                notes_pruned = len(kept_notes) - len(note_rows)
            for row in note_rows:
                conn.execute(
                    """INSERT INTO board_notes (id, board_id, text, x, y, w, h, color, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    row,
                )

            # 自由心智圖分支格與視覺連線：封包有帶就以封包為準；舊封包缺席（None）時保留本機既有資料並修剪失效端點
            restored_on_board_cards = {(bc.board_id, bc.card_id) for bc in pkg.board_cards}
            restored_on_board_groups = {(bg.board_id, bg.id) for bg in pkg.board_groups}
            if pkg.board_sketch_nodes is not None:
                sketch_node_rows = [sn.model_dump(mode="json") for sn in pkg.board_sketch_nodes]
            else:
                sketch_node_rows = [sn for sn in kept_sketch_nodes if sn["board_id"] in board_ids]
                sketch_nodes_pruned = len(kept_sketch_nodes) - len(sketch_node_rows)
            restored_on_board_sketch = {(sn["board_id"], sn["id"]) for sn in sketch_node_rows}

            def _edge_endpoints_valid(e: dict[str, Any]) -> bool:
                bid = e["board_id"]
                if bid not in board_ids:
                    return False
                for kind_key, id_key in (("source_kind", "source_id"), ("target_kind", "target_id")):
                    k, eid = e[kind_key], e[id_key]
                    if k == "sketch" and (bid, eid) not in restored_on_board_sketch:
                        return False
                    if k == "card" and (bid, eid) not in restored_on_board_cards:
                        return False
                    if k == "group" and (bid, eid) not in restored_on_board_groups:
                        return False
                return True

            if pkg.board_sketch_edges is not None:
                sketch_edge_rows = [se.model_dump(mode="json") for se in pkg.board_sketch_edges]
                bad_edges = [e for e in sketch_edge_rows if not _edge_endpoints_valid(e)]
                if bad_edges:
                    raise AppError(
                        ErrorCode.VALIDATION_ERROR,
                        "備份中有自由心智圖連線的端點不存在於同一塊白板上，無法還原",
                        {"edges": bad_edges[:20], "count": len(bad_edges)},
                    )
            else:
                sketch_edge_rows = [e for e in kept_sketch_edges if _edge_endpoints_valid(e)]
                sketch_edges_pruned = len(kept_sketch_edges) - len(sketch_edge_rows)

            for sn in sketch_node_rows:
                conn.execute(
                    """INSERT INTO board_sketch_nodes
                       (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        sn["id"], sn["board_id"], sn["text"], sn["role"], sn["style"], sn["color"],
                        int(sn["done"]), sn["x"], sn["y"], sn["w"], sn["h"], sn["created_at"], sn["updated_at"],
                    ),
                )
            for se in sketch_edge_rows:
                conn.execute(
                    """INSERT INTO board_sketch_edges
                       (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        se["id"], se["board_id"], se["source_kind"], se["source_id"],
                        se["target_kind"], se["target_id"], se["line_style"], se["label"],
                        se["created_at"], se["updated_at"],
                    ),
                )

            # 白板圖片與圖片連線：封包有帶就以封包為準（所屬白板不存在會被 foreign_key_check 擋下）；沒帶就沿用本機的，
            # 只保留所屬白板仍存在的圖片，以及圖片仍在、卡片仍在同一塊白板上的連線；補不回的筆數回報在 images_pruned／image_links_pruned。
            # 連線的不變式（卡片必須在圖片所在的白板上）平常由 trigger 與端點維持，覆蓋期間逐表重灌，必須在這裡自己檢查
            restored_on_board = {(bc.board_id, bc.card_id) for bc in pkg.board_cards}
            if pkg.board_images is not None:
                image_rows = [i.model_dump(mode="json") for i in pkg.board_images]
            else:
                image_rows = [i for i in kept_images if i["board_id"] in board_ids]
                images_pruned = len(kept_images) - len(image_rows)
            image_board = {i["id"]: i["board_id"] for i in image_rows}
            if pkg.board_image_links is not None:
                image_link_rows = [l.model_dump(mode="json") for l in pkg.board_image_links]
                bad_links = [
                    l for l in image_link_rows if (image_board.get(l["image_id"]), l["card_id"]) not in restored_on_board
                ]
                if bad_links:
                    raise AppError(
                        ErrorCode.VALIDATION_ERROR,
                        "備份中有圖片連線的圖片或卡片不在同一塊白板上，無法還原",
                        {"links": bad_links[:20], "count": len(bad_links)},
                    )
            else:
                image_link_rows = [
                    l for l in kept_image_links if (image_board.get(l["image_id"]), l["card_id"]) in restored_on_board
                ]
                image_links_pruned = len(kept_image_links) - len(image_link_rows)
            for i in image_rows:
                conn.execute(
                    """INSERT INTO board_images (id, board_id, media_id, x, y, w, h, crop_x, crop_y, crop_w, crop_h, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        i["id"], i["board_id"], i["media_id"], i["x"], i["y"], i["w"], i["h"],
                        i["crop_x"], i["crop_y"], i["crop_w"], i["crop_h"], i["created_at"],
                    ),
                )
            for l in image_link_rows:
                conn.execute(
                    "INSERT INTO board_image_links (image_id, card_id, created_at) VALUES (?, ?, ?)",
                    (l["image_id"], l["card_id"], l["created_at"]),
                )

            # 問題白板結構：封包有帶就以封包為準（所屬白板不存在會被 foreign_key_check 擋下）；沒帶就沿用本機的，
            # 只保留「自己仍存在、且（若是未封存的）母白板也仍存在」者，被捨棄的筆數回報在 questions_pruned，不默默吞掉
            if pkg.board_questions is not None:
                question_rows = [q.model_dump(mode="json") for q in pkg.board_questions]
            else:
                question_rows = [
                    q
                    for q in kept_questions
                    if q["board_id"] in board_ids and (q["parent_board_id"] is None or q["parent_board_id"] in board_ids)
                ]
                questions_pruned = len(kept_questions) - len(question_rows)
            for q in question_rows:
                conn.execute(
                    """INSERT INTO board_questions (board_id, parent_board_id, kind, status, reason, x, y, w, h,
                                                    archived_at, archive_reason, archive_path, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        q["board_id"], q["parent_board_id"], q["kind"], q["status"], q["reason"],
                        q["x"], q["y"], q["w"], q["h"],
                        q["archived_at"], q["archive_reason"], q["archive_path"], q["created_at"],
                    ),
                )

            # 問題關聯：封包有帶就以封包為準（任一端白板不存在會被 foreign_key_check 擋下）；沒帶就沿用本機的，
            # 只保留兩端白板都仍存在者（一般白板也可參與關聯，所以以 board_ids 判斷，不是問題白板），
            # 補不回的筆數回報在 relations_pruned，不默默吞掉
            if pkg.question_relations is not None:
                relation_rows = [r.model_dump(mode="json") for r in pkg.question_relations]
            else:
                relation_rows = [r for r in kept_relations if r["board_a"] in board_ids and r["board_b"] in board_ids]
                relations_pruned = len(kept_relations) - len(relation_rows)
            for r in relation_rows:
                conn.execute(
                    "INSERT INTO question_relations (id, board_a, board_b, relation_type, created_at) VALUES (?, ?, ?, ?, ?)",
                    (r["id"], r["board_a"], r["board_b"], r["relation_type"], r["created_at"]),
                )

            # 文獻：封包有帶就以封包為準；沒帶就用上面留下的本機資料（引用只保留卡片仍存在者）
            if pkg.literature is not None:
                lit = pkg.literature.model_dump()
            else:
                keep_card_ids = {c.id for c in pkg.cards}
                lit = {
                    **kept_lit,
                    "citations": [c for c in kept_lit["citations"] if c["card_id"] in keep_card_ids],
                    "board_placements": None,  # 交給下面統一沿用本機座標並過濾
                }
            for r in lit["items"]:
                conn.execute(
                    """INSERT INTO literature (id, title, body, author, url, captured_on, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (r["id"], r["title"], r["body"], r["author"], r["url"], r["captured_on"], r["created_at"], r["updated_at"]),
                )
            for r in lit["collections"]:
                conn.execute(
                    "INSERT INTO literature_collections (id, name, created_at) VALUES (?, ?, ?)",
                    (r["id"], r["name"], r["created_at"]),
                )
            for r in lit["collection_items"]:
                conn.execute(
                    "INSERT INTO literature_collection_items (collection_id, literature_id) VALUES (?, ?)",
                    (r["collection_id"], r["literature_id"]),
                )
            for r in lit["citations"]:
                conn.execute(
                    """INSERT INTO card_literature (id, card_id, literature_id, locator, created_at)
                       VALUES (?, ?, ?, ?, ?)""",
                    (r["id"], r["card_id"], r["literature_id"], r["locator"], r["created_at"]),
                )

            # 白板文獻節點：封包的文獻區塊有帶座標就以它為準（所屬白板或文獻不存在會被 foreign_key_check 擋下）；
            # 沒帶（舊備份、或整個沒有文獻區塊）就沿用上面留下的本機座標，只保留所屬白板與文獻都仍存在者
            placements = lit.get("board_placements")
            if placements is None:
                lit_ids = {r["id"] for r in lit["items"]}
                placements = [
                    p for p in local_placements if p["board_id"] in board_ids and p["literature_id"] in lit_ids
                ]
            for r in placements:
                conn.execute(
                    """INSERT INTO board_literatures (board_id, literature_id, x, y, w, h, z)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (r["board_id"], r["literature_id"], r["x"], r["y"], r["w"], r["h"], r["z"]),
                )

            # 日誌：封包有帶就以封包為準（轉出的卡片或綁定的卡片不在封包裡，會被 foreign_key_check 擋下）；
            # 沒帶就沿用上面留下的主題串，綁定與已轉卡片標記只補回「卡片仍存在」者，補不回的筆數回報在 daily_pruned。
            # 原因：上面已先清掉日誌（沒帶時只清綁定與標記），這裡不寫回的話，完整備份還原後所有主題串都會消失
            if pkg.daily_streams is not None:
                for s in pkg.daily_streams:
                    conn.execute(
                        """INSERT INTO daily_streams (id, day, position, kind, title, status, recall_text, review_text, peeked_at,
                                                      unlocked_at, converted_card_id, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            s.id, s.day, s.position, s.kind.value, s.title, s.status.value, s.recall_text, s.review_text, s.peeked_at,
                            s.unlocked_at, s.converted_card_id, s.created_at, s.updated_at,
                        ),
                    )
                for b in pkg.daily_stream_cards or []:
                    conn.execute(
                        "INSERT INTO daily_stream_cards (stream_id, card_id, created_at) VALUES (?, ?, ?)",
                        (b.stream_id, b.card_id, b.created_at),
                    )
            else:
                kept_card_ids = {c.id for c in pkg.cards}
                for stream_id, card_id, created_at in kept_bindings:
                    if card_id in kept_card_ids:
                        conn.execute(
                            "INSERT INTO daily_stream_cards (stream_id, card_id, created_at) VALUES (?, ?, ?)",
                            (stream_id, card_id, created_at),
                        )
                    else:
                        daily_pruned["bindings"] += 1
                for card_id, stream_id in kept_converted:
                    if card_id in kept_card_ids:
                        conn.execute("UPDATE daily_streams SET converted_card_id = ? WHERE id = ?", (card_id, stream_id))
                    else:
                        daily_pruned["converted_refs"] += 1

            # 6. 依序重灌：RelationPatterns & CardRelations（若備份檔有提供）
            if preserve_rel_patterns:
                keep_card_ids = {c.id for c in pkg.cards}
                valid_patterns = [rp for rp in kept_rel_patterns if rp["bridge_tag_id"] in inserted_tags]
                valid_pattern_ids = {rp["id"] for rp in valid_patterns}
                # 原因：被濾掉的句型原本靜默消失；回報筆數，前端才能把遺失告訴使用者。
                relation_patterns_pruned = len(kept_rel_patterns) - len(valid_patterns)
                patterns_pruned = len(kept_rel_patterns) - len(valid_patterns)

                for rp in valid_patterns:
                    conn.execute(
                        """INSERT OR REPLACE INTO relation_patterns (id, label, template, bridge_tag_id, note, family, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (rp["id"], rp["label"], rp["template"], rp["bridge_tag_id"], rp["note"], rp["family"], rp["created_at"]),
                    )
                # 原因：卡片已不存在或句型已被捨棄的關係句原本靜默略過；先算出可還原的清單，差額回報在 card_relations_pruned。
                restorable_relations = [
                    cr
                    for cr in kept_card_relations
                    if cr["card_id"] in keep_card_ids and (cr["pattern_id"] is None or cr["pattern_id"] in valid_pattern_ids)
                ]
                card_relations_pruned = len(kept_card_relations) - len(restorable_relations)
                for cr in restorable_relations:
                    conn.execute(
                        """INSERT OR REPLACE INTO card_relations (card_id, pattern_id, role_a, role_b, result, free_sentence, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (cr["card_id"], cr["pattern_id"], cr["role_a"], cr["role_b"], cr["result"], cr["free_sentence"], cr["updated_at"]),
                    )
            else:
                for rp in pkg.relation_patterns:
                    conn.execute(
                        """INSERT OR REPLACE INTO relation_patterns (id, label, template, bridge_tag_id, note, family, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (rp.id, rp.label, rp.template, rp.bridge_tag_id, rp.note, rp.family,
                         rp.created_at or local_ts["relation_patterns"].get(rp.id) or now),
                    )
                for cr in pkg.card_relations:
                    conn.execute(
                        """INSERT OR REPLACE INTO card_relations (card_id, pattern_id, role_a, role_b, result, free_sentence, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (cr.card_id, cr.pattern_id, cr.role_a, cr.role_b, cr.result, cr.free_sentence, cr.updated_at),
                    )

            # CONTRACT: sync_tombstones 僅接受 8 種 entity_type 且刪除墓碑不可與存活實體並存。來源: db.py::SYNC_TOMBSTONES_DDL；守護: tests/test_sync_overwrite_regression.py::test_sync_overwrite_restores_package_tombstones_and_filters_live
            live_tombstones: set[tuple[str, str]] = {
                *(("card", c.id) for c in pkg.cards),
                *(("tag", t.id) for t in pkg.tags),
                *(("card_tag", f"{ct.card_id}|{ct.tag_id}") for ct in pkg.card_tags),
                *(("link", f"{l.source_id}|{l.target_id}|{l.relation_type.value}") for l in pkg.links),
                *(("board", b.id) for b in pkg.boards),
                *(("board_card", f"{bc.board_id}|{bc.card_id}") for bc in pkg.board_cards),
            }
            if pkg.daily_streams is not None:
                live_tombstones.update(("daily_stream", s.id) for s in pkg.daily_streams)
                live_tombstones.update(
                    ("daily_stream_card", f"{b.stream_id}|{b.card_id}") for b in (pkg.daily_stream_cards or [])
                )
            else:
                kept_card_ids = {c.id for c in pkg.cards}
                live_tombstones.update(
                    ("daily_stream", r["id"]) for r in conn.execute("SELECT id FROM daily_streams")
                )
                live_tombstones.update(
                    ("daily_stream_card", f"{sid}|{cid}")
                    for sid, cid, _ in kept_bindings
                    if cid in kept_card_ids
                )

            tombstone_rows = (
                [tb.model_dump(mode="json") for tb in pkg.tombstones]
                if pkg.tombstones is not None
                else kept_tombstones
            )
            for tb in tombstone_rows:
                etype = tb["entity_type"]
                ekey = tb["entity_key"]
                if etype == "link":
                    parts = ekey.split("|", 2)
                    if len(parts) == 3:
                        s_id, t_id = canonical_endpoints(parts[2], parts[0], parts[1])
                        ekey = f"{s_id}|{t_id}|{parts[2]}"
                if (etype, ekey) in live_tombstones:
                    continue
                record_tombstone(conn, etype, ekey, tb.get("label_snapshot", ""), tb["deleted_at"])

            # CONTRACT: activity_events 僅封包缺席（None）時保留本機，有帶則以封包為準；activity_edit_accum 與 daily_snapshots 留在本機不覆蓋。來源: db.py::ACTIVITY_TABLES_DDL；守護: tests/test_activity_engine.py::test_sync_export_and_overwrite_activity_events
            event_rows = (
                [ev.model_dump(mode="json") for ev in pkg.activity_events]
                if pkg.activity_events is not None
                else kept_activity_events
            )
            for ev in event_rows:
                conn.execute(
                    """INSERT OR IGNORE INTO activity_events
                       (id, day, occurred_at, event_type, dedup_scope, entity_type, entity_id, origin, device_id, meta)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        ev["id"],
                        ev["day"],
                        ev["occurred_at"],
                        ev["event_type"],
                        ev["dedup_scope"],
                        ev["entity_type"],
                        ev["entity_id"],
                        ev["origin"],
                        ev["device_id"],
                        ev["meta"],
                    ),
                )

            # 3D 解剖標記點與卡片綁定：封包有帶就以封包為準（缺卡／缺點會被 foreign_key_check 擋下）；
            # 沒帶則保留本機全部點位，僅修剪已不存在卡片的綁定並回報於 anatomy_pin_cards_pruned
            if pkg.anatomy_pins is not None:
                anatomy_pin_rows = [p.model_dump(mode="json") for p in pkg.anatomy_pins]
                anatomy_pin_card_rows = [c.model_dump(mode="json") for c in (pkg.anatomy_pin_cards or [])]
            else:
                restored_card_ids = {c.id for c in pkg.cards}
                anatomy_pin_rows = kept_anatomy_pins
                anatomy_pin_card_rows = [
                    c for c in kept_anatomy_pin_cards if c["card_id"] in restored_card_ids
                ]
                anatomy_pin_cards_pruned = len(kept_anatomy_pin_cards) - len(anatomy_pin_card_rows)

            for ap in anatomy_pin_rows:
                conn.execute(
                    """INSERT INTO anatomy_pins (
                           id, seed_code, layer_type, label, side, status,
                           pos_x, pos_y, pos_z, normal_x, normal_y, normal_z,
                           anchor_system, mesh_name, sequence_codes, referred_zones,
                           cun_ref, localization_note, updated_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        ap["id"],
                        ap["seed_code"],
                        ap["layer_type"],
                        ap["label"],
                        ap["side"],
                        ap["status"],
                        ap["pos_x"],
                        ap["pos_y"],
                        ap["pos_z"],
                        ap["normal_x"],
                        ap["normal_y"],
                        ap["normal_z"],
                        ap["anchor_system"],
                        ap["mesh_name"],
                        ap["sequence_codes"],
                        ap["referred_zones"],
                        ap["cun_ref"],
                        ap["localization_note"],
                        ap["updated_at"],
                    ),
                )
            for apc in anatomy_pin_card_rows:
                conn.execute(
                    "INSERT INTO anatomy_pin_cards (pin_id, card_id, created_at) VALUES (?, ?, ?)",
                    (apc["pin_id"], apc["card_id"], apc["created_at"]),
                )

            # CONTRACT: activity_plans 等四欄由 schemas.py::SyncPackage._activity_plans_quad 保證同進同出，且四張表無外鍵指向 cards／boards；缺席（None）時不動本機四表，提供時清空重灌並由下方 PRAGMA foreign_key_check 驗證表內參照完整性。來源: schemas.py::SyncPackage._activity_plans_quad；守護: tests/test_sync_activity_plans.py::test_sync_overwrite_none_preserves_and_empty_clears
            if pkg.activity_plans is not None:
                conn.execute("DELETE FROM activity_routine_logs")
                conn.execute("DELETE FROM activity_routines")
                conn.execute("DELETE FROM activity_tasks")
                conn.execute("DELETE FROM activity_plans")
                for plan in pkg.activity_plans:
                    conn.execute(
                        """INSERT INTO activity_plans
                           (id, title, horizon, status, target_day, created_at, closed_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (
                            plan.id,
                            plan.title,
                            plan.horizon.value,
                            plan.status.value,
                            plan.target_day,
                            plan.created_at,
                            plan.closed_at,
                        ),
                    )
                for task in pkg.activity_tasks or []:
                    conn.execute(
                        """INSERT INTO activity_tasks
                           (id, plan_id, title, cadence, period_key, original_period, postpone_count,
                            status, created_at, completed_at, remind_at, remind_acked_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            task.id,
                            task.plan_id,
                            task.title,
                            task.cadence.value,
                            task.period_key,
                            task.original_period,
                            task.postpone_count,
                            task.status.value,
                            task.created_at,
                            task.completed_at,
                            task.remind_at,
                            task.remind_acked_at,
                        ),
                    )
                for routine in pkg.activity_routines or []:
                    conn.execute(
                        """INSERT INTO activity_routines
                           (id, plan_id, title, created_at, archived_at,
                            remind_time, remind_acked_day, remind_snooze_until)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            routine.id,
                            routine.plan_id,
                            routine.title,
                            routine.created_at,
                            routine.archived_at,
                            routine.remind_time,
                            routine.remind_acked_day,
                            routine.remind_snooze_until,
                        ),
                    )
                for log in pkg.activity_routine_logs or []:
                    conn.execute(
                        """INSERT INTO activity_routine_logs (routine_id, day, completed_at)
                           VALUES (?, ?, ?)""",
                        (log.routine_id, log.day, log.completed_at),
                    )

            fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
            if fk_errors:
                raise AppError(ErrorCode.VALIDATION_ERROR, f"還原外鍵驗證失敗：{fk_errors}")
        finally:
            conn.execute("PRAGMA foreign_keys = ON")

    return {
        "restored": True,
        "snapshot_path": str(snap_path),  # 回報救援點位置；不告知的話，使用者出事時不知道有快照
        "cards_count": len(pkg.cards),
        "boards_count": len(pkg.boards),
        "tags_count": len(pkg.tags),
        "daily_pruned": daily_pruned,
        "notes_pruned": notes_pruned,
        "patterns_pruned": patterns_pruned,
        "card_relations_pruned": card_relations_pruned,
        "questions_pruned": questions_pruned,
        "relations_pruned": relations_pruned,
        "images_pruned": images_pruned,
        "image_links_pruned": image_links_pruned,
        "relation_patterns_pruned": relation_patterns_pruned,
        "mind_nodes_pruned": mind_nodes_pruned,
        "sketch_nodes_pruned": sketch_nodes_pruned,
        "sketch_edges_pruned": sketch_edges_pruned,
        "anatomy_pin_cards_pruned": anatomy_pin_cards_pruned,
    }


@router.post("/sync/apply")
def sync_apply(payload: SyncApplyRequest, request: Request):
    pkg = payload.package
    card_map = {c.id: c for c in pkg.cards}
    tag_map = {t.id: t for t in pkg.tags}
    board_map = {b.id: b for b in pkg.boards}

    stream_map = {s.id: s for s in (pkg.daily_streams or [])}

    applied = {
        "cards_added": 0,
        "cards_updated": 0,
        "tags_added": 0,
        "tags_updated": 0,
        "card_tags_added": 0,
        "links_added": 0,
        "board_cards_added": 0,
        "tags_merged": 0,
        "board_cards_skipped": 0,
        "boards_created": 0,
        "daily_streams_added": 0,
        "daily_streams_updated": 0,
        "daily_stream_cards_added": 0,
        "links_updated": 0,
        "mindmaps_applied": 0,
        "sketch_boards_applied": 0,
        "sketch_edges_skipped": 0,
        "tombstones_applied": 0,
    }

    with session(request, write=True) as conn:
        created_boards_in_tx: set[str] = set()
        # @depends-on schema.sql::tags.parent_id（即時外鍵，父標籤必須先於子標籤存在）
        # @depends-on schema.sql::uq_tags_sibling / uq_tags_root（同層同名唯一）
        # assumption: 封包內 tags 的順序不保證父先於子（iPad 端依 Dexie 主鍵順序匯出）
        # assumption: 同層（同父；最上層則同 axis+facet）同名＝同一個標籤，電腦端索引與 iPad createTag 皆以此為契約
        # if broken: 父標籤找不到→明確 422；同名→併入電腦端既有標籤（不覆蓋其定義）並計入 tags_merged；
        #            其他約束違反（CHECK 等）→明確 422，不再被 OR IGNORE 吞掉
        tag_remap: dict[str, str] = {}  # iPad 標籤 id → 電腦端既有標籤 id，card_tags 要照此改指
        known_tag_ids = {r["id"] for r in conn.execute("SELECT id FROM tags").fetchall()}
        pending_tags = [tag_map[tid] for tid in payload.tag_ids_to_add if tid in tag_map]
        while pending_tags:
            ready = [t for t in pending_tags if t.parent_id is None or t.parent_id in known_tag_ids]
            if not ready:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "封包中有標籤的父標籤在電腦端與封包中都找不到，無法套用",
                    {"tags": [{"id": t.id, "name": t.name, "parent_id": t.parent_id} for t in pending_tags]},
                )
            for t in ready:
                axis_val = t.axis.normalized()
                parent_id = tag_remap.get(t.parent_id, t.parent_id) if t.parent_id else None
                if parent_id is not None:
                    dup = conn.execute(
                        "SELECT id FROM tags WHERE parent_id = ? AND name = ?", (parent_id, t.name)
                    ).fetchone()
                else:
                    dup = conn.execute(
                        """SELECT id FROM tags
                           WHERE parent_id IS NULL AND axis = ? AND COALESCE(facet, '') = ? AND name = ?""",
                        (axis_val, t.facet or "", t.name),
                    ).fetchone()
                if dup is not None:
                    if dup["id"] != t.id:  # id 相同代表這包已套用過，重送時不重複計數
                        tag_remap[t.id] = dup["id"]
                        applied["tags_merged"] += 1
                else:
                    cur = conn.execute(
                        """INSERT OR IGNORE INTO tags (id, name, axis, facet, definition, parent_id, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (t.id, t.name, axis_val, t.facet, t.definition, parent_id, utc_now()),
                    )
                    if cur.rowcount == 0:
                        raise AppError(
                            ErrorCode.VALIDATION_ERROR,
                            "標籤無法寫入（違反資料表約束）",
                            {"tag": {"id": t.id, "name": t.name, "axis": axis_val, "parent_id": parent_id}},
                        )
                    applied["tags_added"] += 1
                for a in t.aliases:
                    conn.execute(
                        "INSERT OR IGNORE INTO tag_aliases (alias, tag_id, created_at) VALUES (?, ?, ?)",
                        (a, tag_remap.get(t.id, t.id), utc_now()),
                    )
                known_tag_ids.add(t.id)
            ready_ids = {t.id for t in ready}
            pending_tags = [t for t in pending_tags if t.id not in ready_ids]

                # @depends-on SyncModal.tsx::applyChanges（前端固定送 tag_ids_to_update=[]）
        # assumption: 標籤沒有 updated_at，無法判斷 iPad 與電腦端誰較新，套用會讓舊值回退新改動
        # if broken: 有呼叫端送了非空清單→明確 422，不默默改標籤，也不讓環／UNIQUE 變成 500
        if payload.tag_ids_to_update:
            raise AppError(
                ErrorCode.VALIDATION_ERROR,
                "目前不支援套用標籤更新（標籤沒有修改時間，無法判斷哪邊較新）",
                {"tag_ids": payload.tag_ids_to_update},
            )

        for cid in payload.card_ids_to_add:
            c = card_map.get(cid)
            if not c:
                continue
            cur = conn.execute(
                """INSERT OR IGNORE INTO cards (id, title, body, card_type, curation_status, sources, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    c.id,
                    c.title,
                    c.body,
                    c.card_type.value,
                    c.curation_status.value,
                    json.dumps(c.sources or [], ensure_ascii=False),
                    c.created_at,
                    c.updated_at,
                ),
            )
            applied["cards_added"] += cur.rowcount
            if cur.rowcount > 0 and clean_len(c.body) >= TEXT_THRESHOLD:
                record_event(
                    conn,
                    ActivityEventType.CARD_CREATED,
                    "card",
                    c.id,
                    origin=ActivityOrigin.SYNC,
                    device_id=pkg.source_device or "ipad",
                    occurred_at=c.created_at,
                    meta={"title": c.title, "via": "sync"},
                )

        for cid in payload.card_ids_to_update:
            c = card_map.get(cid)
            if not c:
                continue
            # 原因：舊判斷拿封包匯出時間與兩台裝置的時間戳互比，iPad 時鐘偏快時偵測不到衝突；卡片已被刪時 cur_row 為 None 還會靜默略過卻照常計入 cards_updated。
            # 改為與 diff 當下看到的電腦端 updated_at 做相等比對（比照 patch_card），不依賴任何一台裝置的時鐘；缺值或卡片不存在都明確報錯。
            seen = payload.card_expected_updated_at.get(c.id)
            if seen is None:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "套用卡片更新時缺少比對當下的電腦端時間戳，請重新拉取比對差異後再套用",
                    {"card_id": c.id},
                )
            cur_row = conn.execute("SELECT title, updated_at FROM cards WHERE id = ?", (c.id,)).fetchone()
            if cur_row is None:
                raise AppError(
                    ErrorCode.NOT_FOUND,
                    "要更新的卡片在電腦端已不存在，請重新拉取比對差異後再套用",
                    {"card_id": c.id},
                )
            if cur_row["updated_at"] != seen:
                raise AppError(
                    ErrorCode.STALE_VERSION,
                    f"卡片「{cur_row['title'] or c.id}」在比對差異後又在電腦端被修改過，請重新拉取比對差異後再套用",
                    {"card_id": c.id, "pc_updated_at": cur_row["updated_at"]},
                )
            conn.execute(
                """UPDATE cards SET title = ?, body = ?, card_type = ?, curation_status = ?,
                   sources = COALESCE(?, sources), updated_at = ?
                   WHERE id = ?""",
                (
                    c.title,
                    c.body,
                    c.card_type.value,
                    c.curation_status.value,
                    json.dumps(c.sources, ensure_ascii=False) if c.sources is not None else None,
                    c.updated_at,
                    c.id,
                ),
            )
            applied["cards_updated"] += 1

        for ct in payload.card_tags_to_add:
            tag_id = tag_remap.get(ct.tag_id, ct.tag_id)
            if conn.execute("SELECT 1 FROM cards WHERE id = ?", (ct.card_id,)).fetchone() and conn.execute(
                "SELECT 1 FROM tags WHERE id = ?", (tag_id,)
            ).fetchone():
                conn.execute(
                    "INSERT OR IGNORE INTO card_tags (card_id, tag_id) VALUES (?, ?)",
                    (ct.card_id, tag_id),
                )
                clear_tombstone(conn, "card_tag", f"{ct.card_id}|{tag_id}")
                applied["card_tags_added"] += 1

        for l in payload.links_to_add:
            if conn.execute("SELECT 1 FROM cards WHERE id = ?", (l.source_id,)).fetchone() and conn.execute(
                "SELECT 1 FROM cards WHERE id = ?", (l.target_id,)
            ).fetchone():
                conn.execute(
                    """INSERT OR REPLACE INTO links (source_id, target_id, relation_type, status, reason, created_at)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (l.source_id, l.target_id, l.relation_type.value, l.status.value, l.reason, utc_now()),
                )
                clear_tombstone(conn, "link", f"{l.source_id}|{l.target_id}|{l.relation_type.value}")
                applied["links_added"] += 1

        # 原因：iPad 新開的白板電腦端沒有，歸屬被丟掉；且舊寫法逐張疊放，不會避開既有卡片。
        # 做法：缺的白板用封包內的 id／名稱建立；同一塊白板的新卡片擺成方陣，放在現有卡片範圍正下方。
        # @depends-on schema.sql::boards（id, name, created_at, updated_at 皆 NOT NULL）
        placements: dict[str, list[Any]] = {}
        for bc in payload.board_cards_to_add:
            if conn.execute("SELECT 1 FROM cards WHERE id = ?", (bc.card_id,)).fetchone() is None:
                continue  # 卡片未被勾選套用，歸屬跟著略過：這是使用者的選擇，不是異常
            if conn.execute(
                "SELECT 1 FROM board_cards WHERE board_id = ? AND card_id = ?", (bc.board_id, bc.card_id)
            ).fetchone():
                continue  # 已在白板上（重送封包），不重排、不重複計數
            placements.setdefault(bc.board_id, []).append(bc)

        for board_id, items in placements.items():
            if conn.execute("SELECT 1 FROM boards WHERE id = ?", (board_id,)).fetchone() is None:
                src = board_map.get(board_id)
                if src is None:  # 封包自己都沒有這塊白板，無從建立：回報而非默默略過
                    applied["board_cards_skipped"] += len(items)
                    continue
                # 原因：boards 的 created_at、updated_at 都是 NOT NULL（schema.sql:124），少一個會直接 500
                now = utc_now()
                conn.execute(
                    "INSERT INTO boards (id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (board_id, src.name, src.kind.value if src.kind is not None else "board", now, now),
                )
                created_boards_in_tx.add(board_id)
                applied["boards_created"] += 1

            box = conn.execute(
                "SELECT MIN(x) AS min_x, MAX(y + COALESCE(h, ?)) AS max_bottom FROM board_cards WHERE board_id = ?",
                (FALLBACK_CARD_HEIGHT, board_id),
            ).fetchone()
            if box["min_x"] is None:
                x0, y0 = BOARD_ORIGIN, BOARD_ORIGIN
            else:
                x0, y0 = box["min_x"], box["max_bottom"] + GRID_GAP

            cols = math.ceil(math.sqrt(len(items)))
            cell_w = max((bc.w or DEFAULT_CARD_WIDTH) for bc in items) + GRID_GAP
            cell_h = max((bc.h or FALLBACK_CARD_HEIGHT) for bc in items) + GRID_GAP
            for i, bc in enumerate(items):
                conn.execute(
                    """INSERT OR IGNORE INTO board_cards (board_id, card_id, x, y, w, h, z)
                       VALUES (?, ?, ?, ?, ?, ?, 0)""",
                    (
                        board_id,
                        bc.card_id,
                        x0 + (i % cols) * cell_w,
                        y0 + (i // cols) * cell_h,
                        bc.w or DEFAULT_CARD_WIDTH,
                        bc.h,
                    ),
                )
                applied["board_cards_added"] += 1

        # 日誌（在卡片寫入之後執行，確保 converted_card_id 與 daily_stream_cards 外鍵有效）
        for sid in payload.daily_stream_ids_to_add:
            s = stream_map.get(sid)
            if not s:
                continue
            if conn.execute("SELECT 1 FROM daily_streams WHERE id = ?", (s.id,)).fetchone() is not None:
                continue
            pos = s.position
            if conn.execute(
                "SELECT 1 FROM daily_streams WHERE day = ? AND position = ?", (s.day, pos)
            ).fetchone() is not None:
                pos = conn.execute(
                    "SELECT COALESCE(MAX(position), -1) + 1 AS p FROM daily_streams WHERE day = ?", (s.day,)
                ).fetchone()["p"]
            conv_cid = (
                s.converted_card_id
                if s.converted_card_id
                and conn.execute("SELECT 1 FROM cards WHERE id = ?", (s.converted_card_id,)).fetchone() is not None
                else None
            )
            conn.execute(
                """INSERT INTO daily_streams (id, day, position, kind, title, status, recall_text, review_text,
                                              peeked_at, unlocked_at, converted_card_id, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    s.id,
                    s.day,
                    pos,
                    s.kind.value,
                    s.title,
                    s.status.value,
                    s.recall_text,
                    s.review_text,
                    s.peeked_at,
                    s.unlocked_at,
                    conv_cid,
                    s.created_at,
                    s.updated_at,
                ),
            )
            applied["daily_streams_added"] += 1

        for sid in payload.daily_stream_ids_to_update:
            s = stream_map.get(sid)
            if not s:
                continue
            seen = payload.daily_stream_expected_updated_at.get(s.id)
            if seen is None:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "套用日誌更新時缺少比對當下的電腦端時間戳，請重新拉取比對差異後再套用",
                    {"stream_id": s.id},
                )
            cur_row = conn.execute(
                "SELECT title, updated_at, converted_card_id FROM daily_streams WHERE id = ?", (s.id,)
            ).fetchone()
            if cur_row is None:
                raise AppError(
                    ErrorCode.NOT_FOUND,
                    "要更新的日誌在電腦端已不存在，請重新拉取比對差異後再套用",
                    {"stream_id": s.id},
                )
            if cur_row["updated_at"] != seen:
                raise AppError(
                    ErrorCode.STALE_VERSION,
                    f"日誌「{cur_row['title'] or s.id}」在比對差異後又在電腦端被修改過，請重新拉取比對差異後再套用",
                    {"stream_id": s.id, "pc_updated_at": cur_row["updated_at"]},
                )
            conv_cid = (
                s.converted_card_id
                if s.converted_card_id
                and conn.execute("SELECT 1 FROM cards WHERE id = ?", (s.converted_card_id,)).fetchone() is not None
                else cur_row["converted_card_id"]
            )
            conn.execute(
                """UPDATE daily_streams
                   SET title = ?, status = ?, recall_text = ?, review_text = ?,
                       peeked_at = ?, unlocked_at = ?, converted_card_id = ?, updated_at = ?
                   WHERE id = ?""",
                (
                    s.title,
                    s.status.value,
                    s.recall_text,
                    s.review_text,
                    s.peeked_at,
                    s.unlocked_at,
                    conv_cid,
                    s.updated_at,
                    s.id,
                ),
            )
            applied["daily_streams_updated"] += 1

        for b in payload.daily_stream_cards_to_add:
            if (
                conn.execute("SELECT 1 FROM daily_streams WHERE id = ?", (b.stream_id,)).fetchone() is not None
                and conn.execute("SELECT 1 FROM cards WHERE id = ?", (b.card_id,)).fetchone() is not None
            ):
                cur = conn.execute(
                    "INSERT OR IGNORE INTO daily_stream_cards (stream_id, card_id, created_at) VALUES (?, ?, ?)",
                    (b.stream_id, b.card_id, b.created_at),
                )
                if cur.rowcount > 0:
                    clear_tombstone(conn, "daily_stream_card", f"{b.stream_id}|{b.card_id}")
                applied["daily_stream_cards_added"] += cur.rowcount

        # 既有連結狀態與理由更新
        for l in payload.links_to_update:
            cur = conn.execute(
                "UPDATE links SET status = ?, reason = ? WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                (l.status.value, l.reason.strip(), l.source_id, l.target_id, l.relation_type.value),
            )
            if cur.rowcount > 0:
                clear_tombstone(conn, "link", f"{l.source_id}|{l.target_id}|{l.relation_type.value}")
                applied["links_updated"] += cur.rowcount

        # 整張白板心智圖原子合併（先驗樂觀鎖與全圖無環，再整張替換並保護已失效參照快照）
        pkg_mn_by_board: dict[str, list[dict[str, Any]]] = {}
        for mn in pkg.mind_nodes or []:
            pkg_mn_by_board.setdefault(mn.board_id, []).append(mn.model_dump(mode="json"))

        for bid in list(dict.fromkeys(payload.mindmap_board_ids_to_apply)):
            incoming_nodes = pkg_mn_by_board.get(bid, [])
            _assert_mind_nodes_acyclic(incoming_nodes)

            seen_ts = payload.mindmap_expected_updated_at.get(bid)
            if seen_ts is None:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "套用心智圖更新時缺少比對當下的時間戳，請重新拉取比對差異後再套用",
                    {"board_id": bid},
                )

            board_row = conn.execute(
                "SELECT id, name, mindmap_title, updated_at FROM boards WHERE id = ?", (bid,)
            ).fetchone()
            cur_nodes = conn.execute(
                "SELECT id, type, ref_id, ref_title_snapshot, updated_at FROM mind_nodes WHERE board_id = ?",
                (bid,),
            ).fetchall()
            cur_ts = max((r["updated_at"] for r in cur_nodes), default="")
            if not cur_ts and board_row is not None and seen_ts != "":
                cur_ts = board_row["updated_at"]
            if cur_ts != seen_ts:
                raise AppError(
                    ErrorCode.STALE_VERSION,
                    f"白板「{board_row['name'] if board_row else bid}」的心智圖在比對差異後又在電腦端被修改過，請重新拉取比對差異後再套用",
                    {"board_id": bid, "pc_updated_at": cur_ts},
                )

            src_b = board_map.get(bid)
            if board_row is None:
                if src_b is None:
                    raise AppError(ErrorCode.NOT_FOUND, "封包中找不到該心智圖所屬的白板資訊", {"board_id": bid})
                now_b = utc_now()
                conn.execute(
                    "INSERT INTO boards (id, name, kind, mindmap_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        bid,
                        src_b.name,
                        src_b.kind.value if src_b.kind is not None else "board",
                        src_b.mindmap_title or "",
                        now_b,
                        now_b,
                    ),
                )
                created_boards_in_tx.add(bid)
                applied["boards_created"] += 1
            elif src_b is not None and src_b.mindmap_title is not None:
                conn.execute(
                    "UPDATE boards SET mindmap_title = ?, updated_at = ? WHERE id = ?",
                    (src_b.mindmap_title, utc_now(), bid),
                )

            existing_snapshots = {r["id"]: r["ref_title_snapshot"] for r in cur_nodes}
            # CONTRACT: 整張替換前先清除既有節點 parent_id，避免 SQLite 逐列刪除觸發自我參照 ON DELETE RESTRICT。來源: db.py::MIND_NODES_DDL；守護: cards.py::sync_apply
            conn.execute("UPDATE mind_nodes SET parent_id = NULL WHERE board_id = ?", (bid,))
            conn.execute("DELETE FROM mind_nodes WHERE board_id = ?", (bid,))

            pending_mm = list(incoming_nodes)
            inserted_mm: set[str] = set()
            while pending_mm:
                ready = [mn for mn in pending_mm if mn["parent_id"] is None or mn["parent_id"] in inserted_mm]
                if not ready:
                    raise AppError(
                        ErrorCode.CYCLE_DETECTED,
                        "心智圖節點拓撲排序失敗（存在循環或遺失父節點）",
                        {"board_id": bid},
                    )
                for mn in ready:
                    snap = mn["ref_title_snapshot"]
                    if mn["type"] == "card" and mn["ref_id"]:
                        c_live = conn.execute("SELECT title FROM cards WHERE id = ?", (mn["ref_id"],)).fetchone()
                        if c_live is not None:
                            snap = c_live["title"]
                        elif existing_snapshots.get(mn["id"]):
                            snap = existing_snapshots[mn["id"]]
                    elif mn["type"] == "board" and mn["ref_id"]:
                        b_live = conn.execute("SELECT name FROM boards WHERE id = ?", (mn["ref_id"],)).fetchone()
                        if b_live is not None:
                            snap = b_live["name"]
                        elif existing_snapshots.get(mn["id"]):
                            snap = existing_snapshots[mn["id"]]
                    conn.execute(
                        """INSERT INTO mind_nodes (id, board_id, parent_id, sort_order, type, text, edge_label,
                                                   ref_id, ref_title_snapshot, collapsed, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            mn["id"],
                            bid,
                            mn["parent_id"],
                            mn["sort_order"],
                            mn["type"],
                            mn["text"],
                            mn["edge_label"],
                            mn["ref_id"],
                            snap,
                            mn["collapsed"],
                            mn["created_at"],
                            mn["updated_at"],
                        ),
                    )
                    inserted_mm.add(mn["id"])
                pending_mm = [mn for mn in pending_mm if mn["id"] not in inserted_mm]

            parent_keys = {mn["parent_id"] for mn in incoming_nodes}
            for p_id in parent_keys:
                if p_id is None:
                    sibs = conn.execute(
                        "SELECT id, sort_order FROM mind_nodes WHERE board_id = ? AND parent_id IS NULL "
                        "ORDER BY sort_order ASC, created_at ASC, id ASC",
                        (bid,),
                    ).fetchall()
                else:
                    sibs = conn.execute(
                        "SELECT id, sort_order FROM mind_nodes WHERE board_id = ? AND parent_id = ? "
                        "ORDER BY sort_order ASC, created_at ASC, id ASC",
                        (bid, p_id),
                    ).fetchall()
                for idx, r in enumerate(sibs):
                    if r["sort_order"] != idx:
                        conn.execute("UPDATE mind_nodes SET sort_order = ? WHERE id = ?", (idx, r["id"]))
            applied["mindmaps_applied"] += 1

        # 自由心智圖＋分組框＋便利貼原子合併（方案 2B／方案 B1）：不動正式 board_cards 與語意 links
        if payload.sketch_board_ids_to_apply:
            if pkg.board_sketch_nodes is None or pkg.board_sketch_edges is None:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "封包缺少 board_sketch_nodes／board_sketch_edges，無法套用自由心智圖更新",
                )
            pkg_sn_by_b: dict[str, list[dict[str, Any]]] = {}
            for sn in pkg.board_sketch_nodes:
                pkg_sn_by_b.setdefault(sn.board_id, []).append(sn.model_dump(mode="json"))
            pkg_se_by_b: dict[str, list[dict[str, Any]]] = {}
            for se in pkg.board_sketch_edges:
                pkg_se_by_b.setdefault(se.board_id, []).append(se.model_dump(mode="json"))
            pkg_bg_by_b: dict[str, list[dict[str, Any]]] = {}
            for bg in pkg.board_groups:
                pkg_bg_by_b.setdefault(bg.board_id, []).append(bg.model_dump(mode="json"))
            pkg_bn_by_b: dict[str, list[dict[str, Any]]] = {}
            for bn in pkg.board_notes or []:
                pkg_bn_by_b.setdefault(bn.board_id, []).append(bn.model_dump(mode="json"))

            for bid in list(dict.fromkeys(payload.sketch_board_ids_to_apply)):
                seen_ver = payload.sketch_expected_versions.get(bid)
                if seen_ver is None:
                    raise AppError(
                        ErrorCode.VALIDATION_ERROR,
                        "套用自由心智圖更新時缺少比對當下的版本簽章，請重新拉取比對差異後再套用",
                        {"board_id": bid},
                    )
                board_row = conn.execute("SELECT id, name, kind FROM boards WHERE id = ?", (bid,)).fetchone()
                if board_row is None or bid in created_boards_in_tx:
                    cur_ver = ""
                else:
                    cur_nodes = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM board_sketch_nodes WHERE board_id = ?", (bid,)
                        ).fetchall()
                    ]
                    cur_edges = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM board_sketch_edges WHERE board_id = ?", (bid,)
                        ).fetchall()
                    ]
                    cur_groups = [
                        dict(r)
                        for r in conn.execute("SELECT * FROM board_groups WHERE board_id = ?", (bid,)).fetchall()
                    ]
                    cur_notes = [
                        dict(r)
                        for r in conn.execute("SELECT * FROM board_notes WHERE board_id = ?", (bid,)).fetchall()
                    ]
                    cur_ver = _sketch_bundle_fingerprint(cur_nodes, cur_edges, cur_groups, cur_notes)
                if cur_ver != seen_ver:
                    raise AppError(
                        ErrorCode.STALE_VERSION,
                        f"白板「{board_row['name'] if board_row else bid}」的自由心智圖／分組框／便利貼在比對差異後又在電腦端被修改過，請重新拉取比對差異後再套用",
                        {"board_id": bid},
                    )

                src_b = board_map.get(bid)
                now_s = utc_now()
                if board_row is None:
                    if src_b is None:
                        raise AppError(ErrorCode.NOT_FOUND, "封包中找不到該自由心智圖所屬的白板資訊", {"board_id": bid})
                    conn.execute(
                        "INSERT INTO boards (id, name, kind, mindmap_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                        (
                            bid,
                            src_b.name,
                            src_b.kind.value if src_b.kind is not None else "board",
                            src_b.mindmap_title or "",
                            now_s,
                            now_s,
                        ),
                    )
                    created_boards_in_tx.add(bid)
                    applied["boards_created"] += 1
                else:
                    if src_b is not None and src_b.kind is not None and src_b.kind.value == "sketch" and (board_row["kind"] or "board") == "sketch":
                        conn.execute("UPDATE boards SET name = ?, updated_at = ? WHERE id = ?", (src_b.name, now_s, bid))
                    else:
                        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now_s, bid))

                conn.execute("DELETE FROM board_sketch_edges WHERE board_id = ?", (bid,))
                conn.execute("DELETE FROM board_sketch_nodes WHERE board_id = ?", (bid,))
                conn.execute("DELETE FROM board_groups WHERE board_id = ?", (bid,))
                if pkg.board_notes is not None:
                    conn.execute("DELETE FROM board_notes WHERE board_id = ?", (bid,))

                in_groups = pkg_bg_by_b.get(bid, [])
                for g in in_groups:
                    conn.execute(
                        """INSERT INTO board_groups (id, board_id, label, x, y, w, h, color, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (g["id"], bid, g["label"], g["x"], g["y"], g["w"], g["h"], g["color"], g.get("created_at") or now_s),
                    )
                if pkg.board_notes is not None:
                    for n in pkg_bn_by_b.get(bid, []):
                        conn.execute(
                            """INSERT INTO board_notes (id, board_id, text, x, y, w, h, color, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (
                                n["id"], bid, n["text"], n["x"], n["y"], n["w"],
                                n["h"] if n.get("h") is not None else NOTE_DEFAULT_H,
                                n["color"], n.get("created_at") or now_s,
                            ),
                        )

                in_nodes = pkg_sn_by_b.get(bid, [])
                for sn in in_nodes:
                    conn.execute(
                        """INSERT INTO board_sketch_nodes
                           (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            sn["id"], bid, sn["text"], sn["role"], sn["style"], sn["color"],
                            int(sn["done"]), sn["x"], sn["y"], sn["w"], sn["h"],
                            sn["created_at"], sn["updated_at"],
                        ),
                    )

                valid_sketch = {sn["id"] for sn in in_nodes}
                valid_groups = {g["id"] for g in in_groups}
                valid_cards = {
                    r["card_id"] for r in conn.execute("SELECT card_id FROM board_cards WHERE board_id = ?", (bid,))
                }
                for se in pkg_se_by_b.get(bid, []):
                    ok = True
                    for kind_key, id_key in (("source_kind", "source_id"), ("target_kind", "target_id")):
                        k, eid = se[kind_key], se[id_key]
                        if (k == "sketch" and eid not in valid_sketch) or (k == "group" and eid not in valid_groups) or (k == "card" and eid not in valid_cards):
                            ok = False
                            break
                    if not ok:
                        applied["sketch_edges_skipped"] += 1
                        continue
                    conn.execute(
                        """INSERT INTO board_sketch_edges
                           (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            se["id"], bid, se["source_kind"], se["source_id"],
                            se["target_kind"], se["target_id"], se["line_style"], se["label"],
                            se["created_at"], se["updated_at"],
                        ),
                    )
                applied["sketch_boards_applied"] += 1

        # 刪除紀錄（B2）依子到父順序套用，並在刪除後記錄至本機 sync_tombstones
        tb_order = {
            "daily_stream_card": 0,
            "daily_stream": 1,
            "board_card": 2,
            "card_tag": 3,
            "link": 4,
            "card": 5,
            "tag": 6,
            "board": 7,
        }
        sorted_tbs = sorted(payload.tombstones_to_apply, key=lambda t: tb_order[t.entity_type.value])
        for tb in sorted_tbs:
            etype = tb.entity_type.value
            ekey = tb.entity_key
            removed = False
            if etype == "daily_stream_card":
                parts = ekey.split("|", 1)
                if len(parts) == 2:
                    cur = conn.execute(
                        "DELETE FROM daily_stream_cards WHERE stream_id = ? AND card_id = ?", (parts[0], parts[1])
                    )
                    removed = cur.rowcount > 0
            elif etype == "daily_stream":
                cur = conn.execute("DELETE FROM daily_streams WHERE id = ?", (ekey,))
                removed = cur.rowcount > 0
            elif etype == "board_card":
                parts = ekey.split("|", 1)
                if len(parts) == 2:
                    cur = conn.execute(
                        "DELETE FROM board_cards WHERE board_id = ? AND card_id = ?", (parts[0], parts[1])
                    )
                    removed = cur.rowcount > 0
            elif etype == "card_tag":
                parts = ekey.split("|", 1)
                if len(parts) == 2:
                    cur = conn.execute("DELETE FROM card_tags WHERE card_id = ? AND tag_id = ?", (parts[0], parts[1]))
                    removed = cur.rowcount > 0
            elif etype == "link":
                parts = ekey.split("|", 2)
                if len(parts) == 3:
                    s_id, t_id = canonical_endpoints(parts[2], parts[0], parts[1])
                    cur = conn.execute(
                        "DELETE FROM links WHERE source_id = ? AND target_id = ? AND relation_type = ?",
                        (s_id, t_id, parts[2]),
                    )
                    removed = cur.rowcount > 0
            elif etype == "card":
                c_row = conn.execute("SELECT title FROM cards WHERE id = ?", (ekey,)).fetchone()
                if c_row is not None:
                    conn.execute(
                        "UPDATE mind_nodes SET ref_title_snapshot = ? WHERE type = 'card' AND ref_id = ?",
                        (c_row["title"], ekey),
                    )
                    cur = conn.execute("DELETE FROM cards WHERE id = ?", (ekey,))
                    removed = cur.rowcount > 0
            elif etype == "tag":
                tag_row = conn.execute("SELECT * FROM tags WHERE id = ?", (ekey,)).fetchone()
                if tag_row is not None:
                    in_use = conn.execute(
                        "SELECT COUNT(*) AS n FROM relation_patterns WHERE bridge_tag_id = ?", (ekey,)
                    ).fetchone()["n"]
                    if in_use:
                        raise AppError(
                            ErrorCode.IN_USE,
                            f"無法同步刪除標籤「{tag_row['name']}」：電腦端有 {in_use} 個關係句型正在引用它，請取消勾選該標籤刪除項",
                            {"tag_id": ekey},
                        )
                    parent_id = tag_row["parent_id"]
                    conn.execute("UPDATE tags SET parent_id = ? WHERE parent_id = ?", (parent_id, ekey))
                    if parent_id is not None:
                        conn.execute(
                            "INSERT OR IGNORE INTO card_tags (card_id, tag_id) SELECT card_id, ? FROM card_tags WHERE tag_id = ?",
                            (parent_id, ekey),
                        )
                    conn.execute("DELETE FROM card_tags WHERE tag_id = ?", (ekey,))
                    cur = conn.execute("DELETE FROM tags WHERE id = ?", (ekey,))
                    removed = cur.rowcount > 0
            elif etype == "board":
                b_row = conn.execute("SELECT name FROM boards WHERE id = ?", (ekey,)).fetchone()
                if b_row is not None:
                    has_kids = conn.execute(
                        "SELECT COUNT(*) AS n FROM board_questions WHERE parent_board_id = ?", (ekey,)
                    ).fetchone()["n"]
                    if has_kids:
                        raise AppError(
                            ErrorCode.IN_USE,
                            f"無法同步刪除白板「{b_row['name']}」：電腦端底下還有 {has_kids} 個問題白板，請取消勾選該白板刪除項並改於電腦端處理",
                            {"board_id": ekey},
                        )
                    conn.execute(
                        "UPDATE mind_nodes SET ref_title_snapshot = ? WHERE type = 'board' AND ref_id = ?",
                        (b_row["name"], ekey),
                    )
                    conn.execute("UPDATE mind_nodes SET parent_id = NULL WHERE board_id = ?", (ekey,))
                    conn.execute("DELETE FROM board_questions WHERE board_id = ?", (ekey,))
                    cur = conn.execute("DELETE FROM boards WHERE id = ?", (ekey,))
                    removed = cur.rowcount > 0

            record_tombstone(conn, etype, ekey, tb.label_snapshot, tb.deleted_at)
            if removed:
                applied["tombstones_applied"] += 1

    return {"applied": applied}