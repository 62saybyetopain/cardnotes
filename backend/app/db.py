import logging
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import Request

from .relation_types import (
    LEGACY_FORCE_HYPOTHESIS,
    LEGACY_RELATION_MAP,
    RELATION_TYPE_KEYS,
    SYMMETRIC_TYPES,
)

logger = logging.getLogger("cardboard.db")

SCHEMA_PATH = Path(__file__).with_name("schema.sql")
# 版本 3 刻意跳過：init_db 的舊判斷（version in (1, 3)）會把 3 當成要降回 v2 的舊庫
SCHEMA_VERSION = 4


def new_id() -> str:
    return str(uuid.uuid4())


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def open_conn(db_path: Path) -> sqlite3.Connection:
    # isolation_level=None: 交易由 session() 明確控制，避免 sqlite3 模組隱式開關交易
    conn = sqlite3.connect(db_path, isolation_level=None, check_same_thread=False, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")  # 每個連線都必須開
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def _migrate_v1_to_v2(conn: sqlite3.Connection) -> None:
    """將 v1 資料庫無損遷移至 v2：domain -> location，新增 card_type/curation_status/facet/definition/tag_aliases。"""
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            card_cols = {r["name"] for r in conn.execute("PRAGMA table_info(cards)")}
            if "card_type" not in card_cols:
                conn.execute(
                    "ALTER TABLE cards ADD COLUMN card_type TEXT NOT NULL DEFAULT 'untyped' "
                    "CHECK (card_type IN ('untyped', 'concept', 'mechanism', 'hypothesis', 'method', 'case', 'source', 'question'))"
                )
            if "curation_status" not in card_cols:
                conn.execute(
                    "ALTER TABLE cards ADD COLUMN curation_status TEXT NOT NULL DEFAULT 'inbox' "
                    "CHECK (curation_status IN ('inbox', 'curated'))"
                )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_cards_curation ON cards (curation_status)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_cards_type ON cards (card_type)")

            conn.execute(
                """
                CREATE TABLE tags_v2 (
                    id         TEXT PRIMARY KEY,
                    name       TEXT NOT NULL,
                    axis       TEXT NOT NULL CHECK (axis IN ('location', 'domain', 'type', 'concept', 'free')),
                    facet      TEXT,
                    definition TEXT NOT NULL DEFAULT '',
                    parent_id  TEXT REFERENCES tags_v2 (id) ON DELETE RESTRICT,
                    created_at TEXT NOT NULL,
                    CHECK (axis NOT IN ('free', 'concept') OR parent_id IS NULL)
                )
                """
            )
            tag_cols = {r["name"] for r in conn.execute("PRAGMA table_info(tags)")}
            facet_expr = "facet" if "facet" in tag_cols else "NULL"
            def_expr = "definition" if "definition" in tag_cols else "''"
            conn.execute(
                f"""
                INSERT INTO tags_v2 (id, name, axis, facet, definition, parent_id, created_at)
                SELECT id, name,
                       CASE WHEN axis = 'domain' THEN 'location' ELSE axis END,
                       {facet_expr}, {def_expr}, parent_id, created_at
                FROM tags
                """
            )
            conn.execute("DROP TABLE tags")
            conn.execute("ALTER TABLE tags_v2 RENAME TO tags")
            conn.execute(
                "CREATE UNIQUE INDEX uq_tags_sibling ON tags (parent_id, name) WHERE parent_id IS NOT NULL"
            )
            conn.execute(
                "CREATE UNIQUE INDEX uq_tags_root ON tags (axis, COALESCE(facet, ''), name) WHERE parent_id IS NULL"
            )
            conn.execute("CREATE INDEX idx_tags_parent ON tags (parent_id)")

            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS tag_aliases (
                    alias      TEXT PRIMARY KEY COLLATE NOCASE,
                    tag_id     TEXT NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_tag_aliases_tag ON tag_aliases (tag_id)")

            link_cols = {r["name"] for r in conn.execute("PRAGMA table_info(links)")}
            if not link_cols:
                conn.execute(
                    """
                    CREATE TABLE links (
                        source_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
                        target_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
                        relation_type TEXT NOT NULL DEFAULT 'extend'
                                      CHECK (relation_type IN ('support', 'refute', 'influence', 'instance_of', 'applied_to', 'extend')),
                        status        TEXT NOT NULL DEFAULT 'confirmed'
                                      CHECK (status IN ('confirmed', 'hypothesis')),
                        reason        TEXT NOT NULL DEFAULT '',
                        created_at    TEXT NOT NULL,
                        PRIMARY KEY (source_id, target_id, relation_type),
                        CHECK (source_id <> target_id)
                    )
                    """
                )
                conn.execute("CREATE INDEX IF NOT EXISTS idx_links_target ON links (target_id)")
            elif "source_id" not in link_cols:
                conn.execute(
                    """
                    CREATE TABLE links_v2 (
                        source_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
                        target_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
                        relation_type TEXT NOT NULL DEFAULT 'extend'
                                      CHECK (relation_type IN ('support', 'refute', 'influence', 'instance_of', 'applied_to', 'extend')),
                        status        TEXT NOT NULL DEFAULT 'confirmed'
                                      CHECK (status IN ('confirmed', 'hypothesis')),
                        reason        TEXT NOT NULL DEFAULT '',
                        created_at    TEXT NOT NULL,
                        PRIMARY KEY (source_id, target_id, relation_type),
                        CHECK (source_id <> target_id)
                    )
                    """
                )
                conn.execute(
                    """
                    INSERT INTO links_v2 (source_id, target_id, relation_type, status, reason, created_at)
                    SELECT card_a, card_b, 'extend', 'confirmed', '', created_at FROM links
                    """
                )
                conn.execute("DROP TABLE links")
                conn.execute("ALTER TABLE links_v2 RENAME TO links")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_links_target ON links (target_id)")

            # CONTRACT: boards 與 board_cards 結構須與 schema.sql 一致，以供 _ensure_board_images 建立觸發器與 _ensure_board_mindmap_title 補欄。來源: schema.sql::boards, board_cards；守護: tests/test_migration.py::test_migrated_db_matches_fresh_v2_schema
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS boards (
                    id         TEXT PRIMARY KEY,
                    name       TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS board_cards (
                    board_id TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
                    card_id  TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
                    x        REAL NOT NULL,
                    y        REAL NOT NULL,
                    w        REAL,
                    h        REAL,
                    z        INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (board_id, card_id)
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_board_cards_card ON board_cards (card_id)")

            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS board_groups (
                    id         TEXT PRIMARY KEY,
                    board_id   TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
                    label      TEXT NOT NULL DEFAULT '',
                    x          REAL NOT NULL,
                    y          REAL NOT NULL,
                    w          REAL NOT NULL CHECK (w > 0),
                    h          REAL NOT NULL CHECK (h > 0),
                    color      TEXT NOT NULL DEFAULT 'slate',
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_board_groups_board ON board_groups (board_id)")

            fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
            if fk_errors:
                raise RuntimeError(f"v1 -> v2 遷移外鍵檢查失敗：{fk_errors}")
            conn.execute("PRAGMA user_version = 2")
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def _links_table_sql(name: str) -> str:
    """v4 的 links 資料表。CHECK 清單由 relation_types 產生，與 schema.sql 的字面內容必須一致（契約測試把關）。"""
    in_list = ", ".join(f"'{k}'" for k in RELATION_TYPE_KEYS)
    sym_list = ", ".join(f"'{k}'" for k in RELATION_TYPE_KEYS if k in SYMMETRIC_TYPES)
    return f"""
        CREATE TABLE {name} (
            source_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
            target_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
            relation_type TEXT NOT NULL DEFAULT '延伸'
                          CHECK (relation_type IN ({in_list})),
            status        TEXT NOT NULL DEFAULT 'confirmed'
                          CHECK (status IN ('confirmed', 'hypothesis')),
            reason        TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            PRIMARY KEY (source_id, target_id, relation_type),
            CHECK (source_id <> target_id),
            CHECK (relation_type NOT IN ({sym_list}) OR source_id < target_id)
        )
    """


def _migrate_v2_to_v4(conn: sqlite3.Connection) -> None:
    """links.relation_type 改用知識庫分類表的值：舊值逐一轉換，舊的 influence 降為 hypothesis。
    舊值對照是一對一，不會產生主鍵衝突；遇到對照表以外的值會因 NOT NULL 失敗並整個回滾。"""
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            before = conn.execute("SELECT COUNT(*) FROM links").fetchone()[0]
            conn.execute(_links_table_sql("links_v4"))
            type_case = "CASE relation_type " + " ".join(
                f"WHEN '{old}' THEN '{new}'" for old, new in LEGACY_RELATION_MAP.items()
            ) + " END"
            hyp_list = ", ".join(f"'{k}'" for k in sorted(LEGACY_FORCE_HYPOTHESIS))
            conn.execute(
                f"""
                INSERT INTO links_v4 (source_id, target_id, relation_type, status, reason, created_at)
                SELECT source_id, target_id, {type_case},
                       CASE WHEN relation_type IN ({hyp_list}) THEN 'hypothesis' ELSE status END,
                       reason, created_at
                FROM links
                """
            )
            after = conn.execute("SELECT COUNT(*) FROM links_v4").fetchone()[0]
            if before != after:
                raise RuntimeError(f"v2 -> v4 遷移筆數不符：links {before} 筆，links_v4 {after} 筆")
            conn.execute("DROP TABLE links")
            conn.execute("ALTER TABLE links_v4 RENAME TO links")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_links_target ON links (target_id)")
            fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
            if fk_errors:
                raise RuntimeError(f"v2 -> v4 遷移外鍵檢查失敗：{fk_errors}")
            conn.execute("PRAGMA user_version = 4")
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


# 橋樑詞關係句型表（第一版僅電腦端、不納入同步）。與 schema.sql 同文，修改時兩處一起改；
# 全部使用 IF NOT EXISTS 且每次啟動都執行：既有資料庫靠這裡補表，不升 SCHEMA_VERSION
RELATION_TABLES_DDL = """
CREATE TABLE IF NOT EXISTS relation_patterns (
    id            TEXT PRIMARY KEY,
    label         TEXT NOT NULL,
    template      TEXT NOT NULL,
    bridge_tag_id TEXT NOT NULL REFERENCES tags (id) ON DELETE RESTRICT,
    note          TEXT NOT NULL DEFAULT '',
    family        TEXT,
    created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_relation_patterns_label ON relation_patterns (label);
CREATE INDEX IF NOT EXISTS idx_relation_patterns_tag ON relation_patterns (bridge_tag_id);

CREATE TABLE IF NOT EXISTS card_relations (
    card_id       TEXT PRIMARY KEY REFERENCES cards (id) ON DELETE CASCADE,
    pattern_id    TEXT REFERENCES relation_patterns (id) ON DELETE RESTRICT,
    role_a        TEXT NOT NULL DEFAULT '',
    role_b        TEXT NOT NULL DEFAULT '',
    result        TEXT NOT NULL DEFAULT '',
    free_sentence TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL,
    CHECK ((pattern_id IS NULL) <> (free_sentence = ''))
);
CREATE INDEX IF NOT EXISTS idx_card_relations_pattern ON card_relations (pattern_id);
"""


def _ensure_relation_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(RELATION_TABLES_DDL)
    # CREATE TABLE IF NOT EXISTS 不會替既有的舊資料表補欄位：舊版 relation_patterns 沒有 family，這裡檢查後補上
    pattern_cols = {r["name"] for r in conn.execute("PRAGMA table_info(relation_patterns)")}
    if "family" not in pattern_cols:
        conn.execute("ALTER TABLE relation_patterns ADD COLUMN family TEXT")


def _ensure_card_sources(conn: sqlite3.Connection) -> None:
    """cards.sources：出處清單，JSON 陣列字串。比照 relation_patterns.family，每次啟動檢查並補欄位，不升 SCHEMA_VERSION。"""
    card_cols = {r["name"] for r in conn.execute("PRAGMA table_info(cards)")}
    if "sources" not in card_cols:
        conn.execute("ALTER TABLE cards ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'")


def _ensure_card_file_sync_fields(conn: sqlite3.Connection) -> None:
    """cards.file_path / file_hash / file_mtime：本機檔案連動欄位。每次啟動檢查並補欄位，不升 SCHEMA_VERSION。"""
    card_cols = {r["name"] for r in conn.execute("PRAGMA table_info(cards)")}
    if "file_path" not in card_cols:
        conn.execute("ALTER TABLE cards ADD COLUMN file_path TEXT")
    if "file_hash" not in card_cols:
        conn.execute("ALTER TABLE cards ADD COLUMN file_hash TEXT")
    if "file_mtime" not in card_cols:
        conn.execute("ALTER TABLE cards ADD COLUMN file_mtime REAL")


# 今日總結（日誌）。單一來源在此，不寫進 schema.sql（比照 cards.sources）；每次啟動 IF NOT EXISTS 補表，不升 SCHEMA_VERSION。
# kind／status 的值必須等於 schemas.DailyStreamKind／DailyStatus；欄位變動時 daily.py、cards.py::sync_export／sync_overwrite 一起改。
# converted_card_id 用 SET NULL：卡片被刪＝沒有卡片就沒有出處宣稱，主題串回到可再轉換。
def _daily_streams_table_sql(name: str, if_not_exists: bool) -> str:
    head = "CREATE TABLE IF NOT EXISTS" if if_not_exists else "CREATE TABLE"
    return f"""
{head} {name} (
    id                TEXT PRIMARY KEY,
    day               TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    position          INTEGER NOT NULL CHECK (position >= 0),
    kind              TEXT NOT NULL DEFAULT 'card' CHECK (kind IN ('card', 'journal')),
    title             TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL DEFAULT 'recalling'
                      CHECK (status IN ('recalling', 'comparing', 'done')),
    recall_text       TEXT NOT NULL DEFAULT '',
    review_text       TEXT NOT NULL DEFAULT '',
    peeked_at         TEXT,
    unlocked_at       TEXT,
    converted_card_id TEXT REFERENCES cards (id) ON DELETE SET NULL,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    CHECK (
        (kind = 'journal' AND status = 'done' AND unlocked_at IS NULL AND peeked_at IS NULL AND recall_text = '')
        OR (kind = 'card' AND (status = 'recalling') = (unlocked_at IS NULL))
    ),
    CHECK (converted_card_id IS NULL OR status = 'done')
);
"""


DAILY_STREAMS_INDEX_SQL = "CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_streams_pos ON daily_streams (day, position);"

DAILY_TABLES_DDL = (
    _daily_streams_table_sql("daily_streams", True)
    + DAILY_STREAMS_INDEX_SQL
    + """
CREATE TABLE IF NOT EXISTS daily_stream_cards (
    stream_id  TEXT NOT NULL REFERENCES daily_streams (id) ON DELETE CASCADE,
    card_id    TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (stream_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_daily_stream_cards_card ON daily_stream_cards (card_id);
"""
)


def _ensure_daily_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(DAILY_TABLES_DDL)
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(daily_streams)")}
    if "kind" in cols:
        return
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            before = conn.execute("SELECT COUNT(*) FROM daily_streams").fetchone()[0]
            conn.execute(_daily_streams_table_sql("daily_streams_new", False))
            conn.execute(
                """INSERT INTO daily_streams_new
                   (id, day, position, kind, title, status, recall_text, review_text, peeked_at,
                    unlocked_at, converted_card_id, created_at, updated_at)
                   SELECT id, day, position, 'card', title, status, recall_text, review_text, peeked_at,
                          unlocked_at, converted_card_id, created_at, updated_at
                   FROM daily_streams"""
            )
            after = conn.execute("SELECT COUNT(*) FROM daily_streams_new").fetchone()[0]
            if before != after:
                raise RuntimeError(f"daily_streams 重建筆數不符：舊表 {before} 筆，新表 {after} 筆")
            conn.execute("DROP TABLE daily_streams")
            conn.execute("ALTER TABLE daily_streams_new RENAME TO daily_streams")
            conn.execute(DAILY_STREAMS_INDEX_SQL)
            fk_errors = conn.execute("PRAGMA foreign_key_check(daily_streams)").fetchall()
            if fk_errors:
                raise RuntimeError(f"daily_streams 重建外鍵檢查失敗：{fk_errors}")
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")
    logger.warning("daily_streams 已重建並加入 kind 欄位，共 %d 筆資料保留", before)


# 文獻庫（完整引用的原文資料）。單一來源在此，不寫進 schema.sql（比照日誌）；每次啟動 IF NOT EXISTS 補表，不升 SCHEMA_VERSION。
# 文獻內文是 Markdown，圖片／影片以 ![](media:<id>) 引用；media.py::cleanup_media 會把文獻內文也算進「被引用」。
# card_literature 有自己的 id：同一張卡片可對同一份文獻引用多個位置（locator），每個位置一列；locator 空字串＝整份引用。
# 刪文獻連鎖刪引用與收藏夾成員；刪卡片連鎖刪它的引用；刪收藏夾只移除成員，不動文獻。
# 欄位變動時，schemas.py 的 Literature*／SyncLiterature*、cards.py 的 LITERATURE_EXPORT_SQL 與 sync_overwrite、literature.py 一起改。
LITERATURE_TABLES_DDL = """
CREATE TABLE IF NOT EXISTS literature (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL DEFAULT '',
    body        TEXT NOT NULL DEFAULT '',
    author      TEXT NOT NULL DEFAULT '',
    url         TEXT NOT NULL DEFAULT '',
    captured_on TEXT NOT NULL DEFAULT ''
                CHECK (captured_on = '' OR captured_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS literature_collections (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS literature_collection_items (
    collection_id TEXT NOT NULL REFERENCES literature_collections (id) ON DELETE CASCADE,
    literature_id TEXT NOT NULL REFERENCES literature (id) ON DELETE CASCADE,
    PRIMARY KEY (collection_id, literature_id)
);
CREATE INDEX IF NOT EXISTS idx_literature_items_lit ON literature_collection_items (literature_id);

CREATE TABLE IF NOT EXISTS card_literature (
    id            TEXT PRIMARY KEY,
    card_id       TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    literature_id TEXT NOT NULL REFERENCES literature (id) ON DELETE CASCADE,
    locator       TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    UNIQUE (card_id, literature_id, locator)
);
CREATE INDEX IF NOT EXISTS idx_card_literature_lit ON card_literature (literature_id);
"""


def _ensure_literature_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(LITERATURE_TABLES_DDL)


# 白板便利貼（只屬於單一白板的純文字小便箋）。單一來源在此，不寫進 schema.sql（比照日誌資料表）；
# 每次啟動 IF NOT EXISTS 補表，不升 SCHEMA_VERSION。
# 欄位變動時，schemas.SyncBoardNoteItem、cards.py 的 sync_export／sync_overwrite、前端 types.ts::BoardNote 一起改。
BOARD_NOTES_DDL = """
CREATE TABLE IF NOT EXISTS board_notes (
    id         TEXT PRIMARY KEY,
    board_id   TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    text       TEXT NOT NULL DEFAULT '',
    x          REAL NOT NULL,
    y          REAL NOT NULL,
    w          REAL NOT NULL CHECK (w > 0),
    color      TEXT NOT NULL DEFAULT 'amber',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_notes_board ON board_notes (board_id);
"""


def _ensure_board_notes(conn: sqlite3.Connection) -> None:
    conn.executescript(BOARD_NOTES_DDL)
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(board_notes)")}
    if "h" not in cols:
        # 預設高度＝前端 lib/layout.ts 的 DEFAULT_CARD_H(140) × 3；schemas.NOTE_DEFAULT_H、indexedDbDriver.createBoardNote 必須同值
        conn.execute("ALTER TABLE board_notes ADD COLUMN h REAL NOT NULL DEFAULT 420")


# 白板文獻關聯表（將文獻以扁平卡片形式置於白板上並持久化座標與尺寸）
BOARD_LITERATURE_DDL = """
CREATE TABLE IF NOT EXISTS board_literatures (
    board_id      TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    literature_id TEXT NOT NULL REFERENCES literature (id) ON DELETE CASCADE,
    x             REAL NOT NULL,
    y             REAL NOT NULL,
    w             REAL,
    h             REAL,
    z             INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (board_id, literature_id)
);
CREATE INDEX IF NOT EXISTS idx_board_lit_board ON board_literatures (board_id);
"""


def _ensure_board_literature(conn: sqlite3.Connection) -> None:
    conn.executescript(BOARD_LITERATURE_DDL)


# 白板圖片：只屬於單一白板；圖檔存媒體庫，這裡只存 media_id＋位置＋大小＋裁切（相對原圖的 0–1 比例，非破壞式）。
# 單一事實來源：媒體清理與備份判斷「這個圖檔有沒有人用」必須讀這張表（media.py::cleanup_media、cards.py::sync_export 要同步，見 boards.py 檔頭）。
# media_id 刻意不加外鍵：媒體表定義不在本檔，確認表名後再補。
# 圖片連線 board_image_links：純視覺、無方向、不進 links（語意連結）；板別由 image 決定，不重複存 board_id。
# trigger：卡片離開這塊白板（board_cards 被刪，任何路徑）時，它與這塊白板圖片的連線一併刪除，不靠各端點記得清。
# crop 的 1.000001 容差必須等於 schemas.CROP_EPS（浮點誤差）。
# 欄位變動時，schemas.BoardImage*、boards.py、前端 types.ts::BoardImage 一起改。
BOARD_IMAGES_DDL = """
CREATE TABLE IF NOT EXISTS board_images (
    id         TEXT PRIMARY KEY,
    board_id   TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    media_id   TEXT NOT NULL,
    x          REAL NOT NULL,
    y          REAL NOT NULL,
    w          REAL NOT NULL CHECK (w > 0),
    h          REAL NOT NULL CHECK (h > 0),
    crop_x     REAL NOT NULL DEFAULT 0 CHECK (crop_x >= 0 AND crop_x <= 1),
    crop_y     REAL NOT NULL DEFAULT 0 CHECK (crop_y >= 0 AND crop_y <= 1),
    crop_w     REAL NOT NULL DEFAULT 1 CHECK (crop_w > 0 AND crop_w <= 1),
    crop_h     REAL NOT NULL DEFAULT 1 CHECK (crop_h > 0 AND crop_h <= 1),
    created_at TEXT NOT NULL,
    CHECK (crop_x + crop_w <= 1.000001 AND crop_y + crop_h <= 1.000001)
);
CREATE INDEX IF NOT EXISTS idx_board_images_board ON board_images (board_id);
CREATE INDEX IF NOT EXISTS idx_board_images_media ON board_images (media_id);

CREATE TABLE IF NOT EXISTS board_image_links (
    image_id   TEXT NOT NULL REFERENCES board_images (id) ON DELETE CASCADE,
    card_id    TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (image_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_board_image_links_card ON board_image_links (card_id);

CREATE TRIGGER IF NOT EXISTS trg_board_cards_drop_image_links
AFTER DELETE ON board_cards
BEGIN
    DELETE FROM board_image_links
    WHERE card_id = OLD.card_id
      AND image_id IN (SELECT id FROM board_images WHERE board_id = OLD.board_id);
END;
"""


def _ensure_board_images(conn: sqlite3.Connection) -> None:
    conn.executescript(BOARD_IMAGES_DDL)


# 問題白板：一塊問題白板＝一塊普通白板（boards）加這張擴充表的一列。歸屬不另建表：
# 卡片／文獻／靈感筆記放進這塊白板的既有位置記錄（board_cards／board_literatures／board_notes）就是歸屬。
# parent_board_id 用 RESTRICT（比照 relation_patterns.bridge_tag_id）：任何刪除路徑都不可能悄悄留下孤兒，
#   刪除程序必須先處理子問題（boards.py::delete_board）。
# 封存＝archived_at 有值：封存根節點的 parent_board_id 清為 NULL（脫離路徑樹），內容原封不動；
#   封存根節點另存刪除原因與刪除當下的路徑文字快照，避免母節點被刪後留下懸空參照。封存根的後代仍指向各自的母節點。
# x／y／w／h 是這個問題節點在「母白板畫布」上的座標與大小。
# kind／status 的值必須等於 schemas.QuestionKind／QuestionStatus。
# 欄位變動時，schemas.BoardQuestion*／SyncBoardQuestionItem、boards.py::_QUESTION_KEYS、
#   cards.py::BOARD_QUESTIONS_EXPORT_SQL、前端 types.ts::BoardQuestion 一起改。
BOARD_QUESTIONS_DDL = """
CREATE TABLE IF NOT EXISTS board_questions (
    board_id        TEXT PRIMARY KEY REFERENCES boards (id) ON DELETE CASCADE,
    parent_board_id TEXT REFERENCES boards (id) ON DELETE RESTRICT,
    kind            TEXT NOT NULL DEFAULT 'question' CHECK (kind IN ('question', 'idea')),
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'splitting', 'concluded')),
    reason          TEXT NOT NULL DEFAULT '',
    x               REAL NOT NULL,
    y               REAL NOT NULL,
    w               REAL NOT NULL CHECK (w > 0),
    h               REAL NOT NULL CHECK (h > 0),
    archived_at     TEXT,
    archive_reason  TEXT NOT NULL DEFAULT '',
    archive_path    TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    CHECK (parent_board_id IS NULL OR parent_board_id <> board_id),
    CHECK (parent_board_id IS NOT NULL OR archived_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_board_questions_parent ON board_questions (parent_board_id);
"""


def _ensure_board_questions(conn: sqlite3.Connection) -> None:
    conn.executescript(BOARD_QUESTIONS_DDL)


MIND_NODES_DDL = """
CREATE TABLE IF NOT EXISTS mind_nodes (
    id                 TEXT PRIMARY KEY,
    board_id           TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    parent_id          TEXT,
    sort_order         INTEGER NOT NULL CHECK (sort_order >= 0),
    type               TEXT NOT NULL DEFAULT 'text' CHECK (type IN ('text', 'card', 'board')),
    text               TEXT NOT NULL DEFAULT '',
    edge_label         TEXT NOT NULL DEFAULT '',
    ref_id             TEXT,
    ref_title_snapshot TEXT NOT NULL DEFAULT '',
    collapsed          INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    UNIQUE (board_id, id),
    FOREIGN KEY (board_id, parent_id) REFERENCES mind_nodes (board_id, id) ON DELETE RESTRICT,
    CHECK (parent_id IS NULL OR parent_id <> id),
    CHECK ((type = 'text' AND ref_id IS NULL) OR (type IN ('card', 'board') AND ref_id IS NOT NULL AND ref_id <> ''))
);
CREATE INDEX IF NOT EXISTS idx_mind_nodes_board ON mind_nodes (board_id);
"""


def _ensure_mind_nodes(conn: sqlite3.Connection) -> None:
    conn.executescript(MIND_NODES_DDL)


def _ensure_board_mindmap_title(conn: sqlite3.Connection) -> None:
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(boards)")}
    if "mindmap_title" not in cols:
        conn.execute("ALTER TABLE boards ADD COLUMN mindmap_title TEXT NOT NULL DEFAULT ''")


def _ensure_board_kind(conn: sqlite3.Connection) -> None:
    """boards.kind：區分正式白板（board）與網頁端自由心智圖草稿倉庫容器（sketch）。不升 SCHEMA_VERSION。"""
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(boards)")}
    if "kind" not in cols:
        conn.execute(
            "ALTER TABLE boards ADD COLUMN kind TEXT NOT NULL DEFAULT 'board' "
            "CHECK (kind IN ('board', 'sketch'))"
        )


# 自由心智圖分支格與視覺連線：獨立於靈感筆記（board_notes）與卡片語意連結（links）。
# 注意 SQLite 的 ON DELETE CASCADE 不會觸發子表（board_cards）的 AFTER DELETE trigger，
# 因此除了 board_cards／board_groups／board_sketch_nodes 的清理 trigger 外，必須再掛 trg_cards_drop_sketch_edges。
# @depends-on schemas.py::SketchNodeRole／SketchNodeStyle／SketchEndpointKind／SketchLineStyle
# @depends-on boards.py / cards.py::sync_export／sync_diff／sync_overwrite／sync_apply
# @depends-on frontend types.ts::BoardSketchNode／BoardSketchEdge
BOARD_SKETCH_DDL = """
CREATE TABLE IF NOT EXISTS board_sketch_nodes (
    id         TEXT PRIMARY KEY,
    board_id   TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    text       TEXT NOT NULL DEFAULT '',
    role       TEXT NOT NULL DEFAULT 'idea'
               CHECK (role IN ('idea', 'goal', 'action', 'question', 'risk', 'decision', 'junction')),
    style      TEXT NOT NULL DEFAULT 'box'
               CHECK (style IN ('box', 'minimal')),
    color      TEXT NOT NULL DEFAULT 'slate',
    done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
    x          REAL NOT NULL,
    y          REAL NOT NULL,
    w          REAL NOT NULL CHECK (w > 0),
    h          REAL NOT NULL CHECK (h > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_sketch_nodes_board ON board_sketch_nodes (board_id);

CREATE TABLE IF NOT EXISTS board_sketch_edges (
    id          TEXT PRIMARY KEY,
    board_id    TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('sketch', 'card', 'group')),
    source_id   TEXT NOT NULL,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('sketch', 'card', 'group')),
    target_id   TEXT NOT NULL,
    line_style  TEXT NOT NULL DEFAULT 'smoothstep'
                CHECK (line_style IN ('smoothstep', 'straight', 'bezier')),
    label       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    CHECK (source_kind = 'sketch' OR target_kind = 'sketch'),
    CHECK (NOT (source_kind = target_kind AND source_id = target_id))
);
CREATE INDEX IF NOT EXISTS idx_board_sketch_edges_board ON board_sketch_edges (board_id);
CREATE INDEX IF NOT EXISTS idx_board_sketch_edges_src ON board_sketch_edges (source_kind, source_id);
CREATE INDEX IF NOT EXISTS idx_board_sketch_edges_tgt ON board_sketch_edges (target_kind, target_id);

CREATE TRIGGER IF NOT EXISTS trg_board_sketch_nodes_drop_edges
AFTER DELETE ON board_sketch_nodes
BEGIN
    DELETE FROM board_sketch_edges
    WHERE board_id = OLD.board_id
      AND ((source_kind = 'sketch' AND source_id = OLD.id)
        OR (target_kind = 'sketch' AND target_id = OLD.id));
END;

CREATE TRIGGER IF NOT EXISTS trg_board_groups_drop_sketch_edges
AFTER DELETE ON board_groups
BEGIN
    DELETE FROM board_sketch_edges
    WHERE board_id = OLD.board_id
      AND ((source_kind = 'group' AND source_id = OLD.id)
        OR (target_kind = 'group' AND target_id = OLD.id));
END;

CREATE TRIGGER IF NOT EXISTS trg_board_cards_drop_sketch_edges
AFTER DELETE ON board_cards
BEGIN
    DELETE FROM board_sketch_edges
    WHERE board_id = OLD.board_id
      AND ((source_kind = 'card' AND source_id = OLD.card_id)
        OR (target_kind = 'card' AND target_id = OLD.card_id));
END;

CREATE TRIGGER IF NOT EXISTS trg_cards_drop_sketch_edges
AFTER DELETE ON cards
BEGIN
    DELETE FROM board_sketch_edges
    WHERE (source_kind = 'card' AND source_id = OLD.id)
       OR (target_kind = 'card' AND target_id = OLD.id);
END;
"""


def _ensure_board_sketch(conn: sqlite3.Connection) -> None:
    conn.executescript(BOARD_SKETCH_DDL)


# 問題白板之間的人工關聯（與 board_questions.parent_board_id 的「思考路徑」分開，不改變父子結構）。
# 單一來源在此，不寫進 schema.sql；每次啟動 IF NOT EXISTS 補表，不升 SCHEMA_VERSION。
# relation_type 的值必須等於 schemas.QuestionRelationType、前端 types.ts::QUESTION_RELATION_TYPES。
# 對稱類型（related／analogy／contradicts）只存 board_a < board_b 一種寫法，有方向的類型（extends／supports）保留方向（a 延伸／支持 b），
#   這兩條由 CHECK 把關，程式碼正規化被繞過也寫不進去；有方向的集合必須等於 schemas.QUESTION_DIRECTED_TYPES。
# 既有資料庫若是舊版（只允許三種類型），_ensure_question_relations 會在啟動時重建資料表。
# 兩端都 ON DELETE CASCADE：永久刪除白板時關聯一起消失；封存不刪 boards 列，所以關聯保留。
# 欄位變動時，boards.py 的 question-relations 路由、cards.py::sync_overwrite、前端 types.ts::QuestionRelation 一起改。
def _question_relations_table_sql(name: str, if_not_exists: bool) -> str:
    """建表語句只在這裡寫一份：啟動補表與舊表重建共用，兩者不會再分歧。"""
    head = "CREATE TABLE IF NOT EXISTS" if if_not_exists else "CREATE TABLE"
    return f"""
{head} {name} (
    id            TEXT PRIMARY KEY,
    board_a       TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    board_b       TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL CHECK (relation_type IN ('related', 'analogy', 'extends', 'supports', 'contradicts')),
    created_at    TEXT NOT NULL,
    UNIQUE (board_a, board_b, relation_type),
    CHECK (board_a <> board_b),
    CHECK (relation_type IN ('extends', 'supports') OR board_a < board_b)
);
"""


QUESTION_RELATIONS_INDEX_SQL = "CREATE INDEX IF NOT EXISTS idx_question_relations_b ON question_relations (board_b);"
QUESTION_RELATIONS_DDL = _question_relations_table_sql("question_relations", True) + QUESTION_RELATIONS_INDEX_SQL


SYNC_TOMBSTONES_DDL = """
CREATE TABLE IF NOT EXISTS sync_tombstones (
    entity_type    TEXT NOT NULL CHECK (entity_type IN (
        'card', 'tag', 'card_tag', 'link', 'board', 'board_card', 'daily_stream', 'daily_stream_card'
    )),
    entity_key     TEXT NOT NULL,
    deleted_at     TEXT NOT NULL,
    label_snapshot TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (entity_type, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted ON sync_tombstones (deleted_at);
"""


def _ensure_sync_tombstones(conn: sqlite3.Connection) -> None:
    conn.executescript(SYNC_TOMBSTONES_DDL)


# 行動軌跡、計畫任務與每日存量快照（event_type 由 Python 端 EVENT_SCOPE 字典把關，不在 SQLite 設 CHECK 以便未來擴充不需重建表）
# @depends-on activity.py::EVENT_SCOPE / schemas.py::SyncActivityEventItem / cards.py::sync_export、sync_overwrite
ACTIVITY_TABLES_DDL = """
CREATE TABLE IF NOT EXISTS activity_events (
    id          TEXT PRIMARY KEY,
    day         TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    occurred_at TEXT NOT NULL,
    event_type  TEXT NOT NULL,
    dedup_scope TEXT NOT NULL CHECK (dedup_scope IN ('once', 'daily')),
    entity_type TEXT NOT NULL,
    entity_id   TEXT NOT NULL,
    origin      TEXT NOT NULL DEFAULT 'user',
    device_id   TEXT NOT NULL DEFAULT 'pc',
    meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_activity_events_once
    ON activity_events (event_type, entity_id) WHERE dedup_scope = 'once';
CREATE UNIQUE INDEX IF NOT EXISTS uq_activity_events_daily
    ON activity_events (day, event_type, entity_id) WHERE dedup_scope = 'daily';
CREATE INDEX IF NOT EXISTS idx_activity_events_day ON activity_events (day);
CREATE INDEX IF NOT EXISTS idx_activity_events_occurred ON activity_events (occurred_at);

CREATE TABLE IF NOT EXISTS activity_edit_accum (
    day         TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    entity_type TEXT NOT NULL,
    entity_id   TEXT NOT NULL,
    accum_chars INTEGER NOT NULL DEFAULT 0 CHECK (accum_chars >= 0),
    triggered   INTEGER NOT NULL DEFAULT 0 CHECK (triggered IN (0, 1)),
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (day, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS daily_snapshots (
    day                 TEXT PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    captured_at         TEXT NOT NULL,
    total_cards         INTEGER NOT NULL,
    curated_cards       INTEGER NOT NULL,
    typed_cards         INTEGER NOT NULL,
    sourced_cards       INTEGER NOT NULL,
    orphan_cards        INTEGER NOT NULL,
    total_links         INTEGER NOT NULL,
    confirmed_links     INTEGER NOT NULL,
    hypothesis_links    INTEGER NOT NULL,
    reasoned_links      INTEGER NOT NULL,
    relation_cards      INTEGER NOT NULL,
    total_tags          INTEGER NOT NULL,
    defined_tags        INTEGER NOT NULL,
    total_literature    INTEGER NOT NULL,
    cited_literature    INTEGER NOT NULL,
    total_questions     INTEGER NOT NULL,
    concluded_questions INTEGER NOT NULL,
    total_mind_nodes    INTEGER NOT NULL,
    daily_reviews_done  INTEGER NOT NULL,
    journals_count      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_plans (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL CHECK (TRIM(title) <> ''),
    horizon    TEXT NOT NULL CHECK (horizon IN ('short', 'mid', 'long')),
    status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
    target_day TEXT NOT NULL DEFAULT ''
               CHECK (target_day = '' OR target_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    created_at TEXT NOT NULL,
    closed_at  TEXT,
    CHECK ((status = 'active') = (closed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_activity_plans_status ON activity_plans (status, horizon);

CREATE TABLE IF NOT EXISTS activity_tasks (
    id              TEXT PRIMARY KEY,
    plan_id         TEXT REFERENCES activity_plans (id) ON DELETE SET NULL,
    title           TEXT NOT NULL CHECK (TRIM(title) <> ''),
    cadence         TEXT NOT NULL CHECK (cadence IN ('month', 'week', 'day')),
    period_key      TEXT NOT NULL,
    original_period TEXT NOT NULL,
    postpone_count  INTEGER NOT NULL DEFAULT 0 CHECK (postpone_count >= 0),
    status          TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done', 'dropped')),
    created_at      TEXT NOT NULL,
    completed_at    TEXT,
    remind_at       TEXT,
    remind_acked_at TEXT,
    CHECK ((status = 'done') = (completed_at IS NOT NULL)),
    CHECK (
        (cadence = 'day' AND period_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND original_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
        OR (cadence = 'week' AND period_key GLOB '[0-9][0-9][0-9][0-9]-W[0-9][0-9]' AND original_period GLOB '[0-9][0-9][0-9][0-9]-W[0-9][0-9]')
        OR (cadence = 'month' AND period_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND original_period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]')
    )
);
CREATE INDEX IF NOT EXISTS idx_activity_tasks_plan ON activity_tasks (plan_id);
CREATE INDEX IF NOT EXISTS idx_activity_tasks_period ON activity_tasks (cadence, period_key, status);

CREATE TABLE IF NOT EXISTS activity_routines (
    id                  TEXT PRIMARY KEY,
    plan_id             TEXT NOT NULL REFERENCES activity_plans (id) ON DELETE CASCADE,
    title               TEXT NOT NULL CHECK (TRIM(title) <> ''),
    created_at          TEXT NOT NULL,
    archived_at         TEXT,
    remind_time         TEXT CHECK (remind_time IS NULL OR remind_time GLOB '[0-2][0-9]:[0-5][0-9]'),
    remind_acked_day    TEXT CHECK (remind_acked_day IS NULL OR remind_acked_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    remind_snooze_until TEXT
);
CREATE INDEX IF NOT EXISTS idx_activity_routines_plan ON activity_routines (plan_id);

CREATE TABLE IF NOT EXISTS activity_routine_logs (
    routine_id   TEXT NOT NULL REFERENCES activity_routines (id) ON DELETE CASCADE,
    day          TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    completed_at TEXT NOT NULL,
    PRIMARY KEY (routine_id, day)
);
CREATE INDEX IF NOT EXISTS idx_activity_routine_logs_day ON activity_routine_logs (day);
"""


def _ensure_activity_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(ACTIVITY_TABLES_DDL)
    task_cols = {r["name"] for r in conn.execute("PRAGMA table_info(activity_tasks)")}
    if "remind_at" not in task_cols:
        conn.execute("ALTER TABLE activity_tasks ADD COLUMN remind_at TEXT")
    if "remind_acked_at" not in task_cols:
        conn.execute("ALTER TABLE activity_tasks ADD COLUMN remind_acked_at TEXT")
    routine_cols = {r["name"] for r in conn.execute("PRAGMA table_info(activity_routines)")}
    if "remind_time" not in routine_cols:
        conn.execute(
            "ALTER TABLE activity_routines ADD COLUMN remind_time TEXT "
            "CHECK (remind_time IS NULL OR remind_time GLOB '[0-2][0-9]:[0-5][0-9]')"
        )
    if "remind_acked_day" not in routine_cols:
        conn.execute(
            "ALTER TABLE activity_routines ADD COLUMN remind_acked_day TEXT "
            "CHECK (remind_acked_day IS NULL OR remind_acked_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')"
        )
    if "remind_snooze_until" not in routine_cols:
        conn.execute("ALTER TABLE activity_routines ADD COLUMN remind_snooze_until TEXT")


# 3D 解剖標記點與卡片關聯表（單一來源在此，不寫進 schema.sql；每次啟動 IF NOT EXISTS 補表，不升 SCHEMA_VERSION）。
# @depends-on schemas.py::AnatomyPinUpsert、SyncAnatomyPinItem、SyncAnatomyPinCardItem / anatomy.py / frontend anatomyTypes.ts::AnatomyPinWire
# anatomy_pin_cards 兩端均 ON DELETE CASCADE：刪卡片或刪標記點時自動清理關聯，不殘留孤兒參照。
ANATOMY_TABLES_DDL = """
CREATE TABLE IF NOT EXISTS anatomy_pins (
    id                TEXT PRIMARY KEY,
    seed_code         TEXT,
    layer_type        TEXT NOT NULL CHECK (layer_type IN ('trp', 'cc', 'acupoint')),
    label             TEXT NOT NULL CHECK (TRIM(label) <> ''),
    side              TEXT NOT NULL CHECK (side IN ('r', 'l', 'mid')),
    status            TEXT NOT NULL DEFAULT 'placed' CHECK (status IN ('pending', 'placed')),
    pos_x             REAL,
    pos_y             REAL,
    pos_z             REAL,
    normal_x          REAL,
    normal_y          REAL,
    normal_z          REAL,
    anchor_system     TEXT NOT NULL DEFAULT 'muscles'
                      CHECK (anchor_system IN ('skin', 'skeleton', 'muscles', 'ligaments', 'nerves', 'brain_sense')),
    mesh_name         TEXT NOT NULL DEFAULT '',
    sequence_codes    TEXT NOT NULL DEFAULT '[]',
    referred_zones    TEXT NOT NULL DEFAULT '[]',
    cun_ref           TEXT,
    localization_note TEXT NOT NULL DEFAULT '',
    updated_at        TEXT NOT NULL,
    CHECK ((pos_x IS NULL) = (pos_y IS NULL) AND (pos_y IS NULL) = (pos_z IS NULL)),
    CHECK ((normal_x IS NULL) = (normal_y IS NULL) AND (normal_y IS NULL) = (normal_z IS NULL)),
    CHECK (status <> 'placed' OR pos_x IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_anatomy_pins_layer ON anatomy_pins (layer_type, status);
CREATE INDEX IF NOT EXISTS idx_anatomy_pins_mesh ON anatomy_pins (mesh_name);

CREATE TABLE IF NOT EXISTS anatomy_pin_cards (
    pin_id     TEXT NOT NULL REFERENCES anatomy_pins (id) ON DELETE CASCADE,
    card_id    TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (pin_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_anatomy_pin_cards_card ON anatomy_pin_cards (card_id);
"""


def _ensure_anatomy_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(ANATOMY_TABLES_DDL)


def record_tombstone(
    conn: sqlite3.Connection,
    entity_type: str,
    entity_key: str,
    label_snapshot: str = "",
    deleted_at: Optional[str] = None,
) -> None:
    conn.execute(
        """INSERT INTO sync_tombstones (entity_type, entity_key, deleted_at, label_snapshot)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(entity_type, entity_key) DO UPDATE SET
               deleted_at = CASE WHEN excluded.deleted_at > sync_tombstones.deleted_at
                                 THEN excluded.deleted_at ELSE sync_tombstones.deleted_at END,
               label_snapshot = CASE WHEN excluded.label_snapshot <> ''
                                     THEN excluded.label_snapshot ELSE sync_tombstones.label_snapshot END""",
        (entity_type, entity_key, deleted_at or utc_now(), label_snapshot),
    )


def clear_tombstone(conn: sqlite3.Connection, entity_type: str, entity_key: str) -> None:
    conn.execute(
        "DELETE FROM sync_tombstones WHERE entity_type = ? AND entity_key = ?",
        (entity_type, entity_key),
    )


def _ensure_question_relations(conn: sqlite3.Connection) -> None:
    conn.executescript(QUESTION_RELATIONS_DDL)
    # CREATE TABLE IF NOT EXISTS 不會改既有資料表：舊版只允許 related／supports／contradicts，
    # 建立「類比」「延伸」會被 CHECK 擋下。表內已有新類型就是新版，什麼都不做（重複啟動是空操作）
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='question_relations'").fetchone()
    current = row["sql"] if row else ""
    if "'analogy'" in current and "'extends'" in current:
        return
    conn.execute("PRAGMA foreign_keys = OFF")  # 必須在交易外切換；沒有其他資料表以 question_relations 為父表
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            before = conn.execute("SELECT COUNT(*) FROM question_relations").fetchone()[0]
            conn.execute(_question_relations_table_sql("question_relations_new", False))
            conn.execute(
                "INSERT INTO question_relations_new (id, board_a, board_b, relation_type, created_at) "
                "SELECT id, board_a, board_b, relation_type, created_at FROM question_relations"
            )
            after = conn.execute("SELECT COUNT(*) FROM question_relations_new").fetchone()[0]
            if before != after:
                raise RuntimeError(f"question_relations 重建筆數不符：舊表 {before} 筆，新表 {after} 筆")
            conn.execute("DROP TABLE question_relations")  # 舊表的索引一併消失
            conn.execute("ALTER TABLE question_relations_new RENAME TO question_relations")
            conn.execute(QUESTION_RELATIONS_INDEX_SQL)
            fk_errors = conn.execute("PRAGMA foreign_key_check(question_relations)").fetchall()
            if fk_errors:
                raise RuntimeError(f"question_relations 重建外鍵檢查失敗：{fk_errors}")
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")
    logger.warning("question_relations 已重建為五種關聯類型，共 %d 筆資料保留", before)


def init_db(db_path: Path) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = open_conn(db_path)
    try:
        has_cards = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='cards'"
        ).fetchone()
        if not has_cards:
            conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        card_cols = {r["name"] for r in conn.execute("PRAGMA table_info(cards)")}
        tag_cols = {r["name"] for r in conn.execute("PRAGMA table_info(tags)")}
        link_cols = {r["name"] for r in conn.execute("PRAGMA table_info(links)")}
        has_groups = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_groups'"
        ).fetchone()
        if (
            version in (1, 3)
            or "card_type" not in card_cols
            or "facet" not in tag_cols
            or "source_id" not in link_cols
            or not has_groups
        ):
            _migrate_v1_to_v2(conn)
            version = conn.execute("PRAGMA user_version").fetchone()[0]
        _ensure_relation_tables(conn)
        _ensure_card_sources(conn)
        _ensure_card_file_sync_fields(conn)
        _ensure_daily_tables(conn)
        _ensure_literature_tables(conn)
        _ensure_board_notes(conn)
        _ensure_board_literature(conn)
        _ensure_board_images(conn)
        _ensure_board_questions(conn)
        _ensure_mind_nodes(conn)
        _ensure_board_mindmap_title(conn)
        _ensure_board_kind(conn)
        _ensure_board_sketch(conn)
        _ensure_question_relations(conn)
        _ensure_sync_tombstones(conn)
        _ensure_activity_tables(conn)
        _ensure_anatomy_tables(conn)
        if version == 2:
            _migrate_v2_to_v4(conn)
            version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version != SCHEMA_VERSION:
            raise RuntimeError(
                f"資料庫 schema 版本為 {version}，程式預期 {SCHEMA_VERSION}；請先處理遷移，不要直接使用"
            )
    finally:
        conn.close()


@contextmanager
def session(request: Request, write: bool, enforce_fk: bool = True):
    """一個請求一個連線、一個交易。例外一律回滾後再往上拋。
    enforce_fk=False 只給完整覆蓋還原用：foreign_keys 在交易內切換是空操作，必須在 BEGIN 之前關閉；連線隨 session 結束而關閉。"""
    conn = open_conn(request.app.state.settings.db_path)
    try:
        if not enforce_fk:
            conn.execute("PRAGMA foreign_keys = OFF")
        conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        try:
            yield conn
        except BaseException:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                logger.error("ROLLBACK 失敗", exc_info=True)
            raise
        else:
            conn.execute("COMMIT")
    finally:
        conn.close()


def descendant_ids(conn: sqlite3.Connection, tag_id: str) -> list[str]:
    """含自己的所有後代。用 UNION（不是 UNION ALL）去重，即使資料異常也不會無窮迴圈。"""
    rows = conn.execute(
        """
        WITH RECURSIVE sub(id) AS (
            SELECT ?
            UNION
            SELECT t.id FROM tags t JOIN sub s ON t.parent_id = s.id
        )
        SELECT id FROM sub
        """,
        (tag_id,),
    ).fetchall()
    return [r["id"] for r in rows]


def is_unique_violation(exc: sqlite3.IntegrityError) -> bool:
    return "UNIQUE constraint failed" in str(exc)

