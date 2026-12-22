"""卡片連結 relation_type 的跨檔契約、遷移與路由測試。
契約：後端列舉、schema.sql、db.py、前端 types.ts／relations.ts／layout.ts 的類型清單必須與 relation_types.py 同文。
前端檔案路徑預設為 <專案>/frontend/src/，可用環境變數 CARDBOARD_FRONTEND_SRC 指定。"""
import os
import re
import sqlite3
from pathlib import Path

import pytest

from app import db as app_db
from app import schemas
from app.relation_types import (
    CARD_RELATION_TYPES,
    LEGACY_FORCE_HYPOTHESIS,
    LEGACY_RELATION_MAP,
    RELATION_TYPE_KEYS,
    SYMMETRIC_TYPES,
    canonical_endpoints,
)

APP_DIR = Path(app_db.__file__).resolve().parent
SCHEMA_SQL = (APP_DIR / "schema.sql").read_text(encoding="utf-8")
FRONTEND_SRC = Path(os.environ.get("CARDBOARD_FRONTEND_SRC", APP_DIR.parents[1] / "frontend" / "src"))

OLD_LINKS_DDL = """
CREATE TABLE links (
    source_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    target_id     TEXT NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL DEFAULT 'extend'
                  CHECK (relation_type IN ('support', 'refute', 'influence', 'instance_of', 'applied_to', 'extend')),
    status        TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'hypothesis')),
    reason        TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    PRIMARY KEY (source_id, target_id, relation_type),
    CHECK (source_id <> target_id)
);
CREATE INDEX idx_links_target ON links (target_id);
"""


def _quoted(text: str) -> list[str]:
    return re.findall(r"'([^']+)'", text)


def _read_ts(*parts: str) -> str:
    p = FRONTEND_SRC.joinpath(*parts)
    if not p.exists():
        pytest.skip(f"找不到 {p}")
    return p.read_text(encoding="utf-8")


def _ts_block(ts: str, name: str) -> str:
    """取 `export const NAME ... = ` 之後到第一個結尾 `};` 或 `]);` 或 `] as const;` 的內容。"""
    m = re.search(rf"export const {name}\b[^=]*=\s*(.*?)(?:\n}};|\]\);|\] as const;)", ts, re.S)
    assert m, name
    return m.group(1)


# ---------- 契約 ----------
def test_enum_equals_taxonomy_keys():
    assert [m.value for m in schemas.RelationType] == list(RELATION_TYPE_KEYS)


def test_schema_sql_check_lists():
    m_in = re.search(r"CHECK \(relation_type IN \(([^)]*)\)\)", SCHEMA_SQL)
    m_sym = re.search(r"CHECK \(relation_type NOT IN \(([^)]*)\) OR source_id < target_id\)", SCHEMA_SQL)
    assert m_in and m_sym
    assert _quoted(m_in.group(1)) == list(RELATION_TYPE_KEYS)
    assert set(_quoted(m_sym.group(1))) == set(SYMMETRIC_TYPES)
    assert "DEFAULT '延伸'" in SCHEMA_SQL


def test_db_links_sql_equals_schema_sql():
    sql = app_db._links_table_sql("links")
    m_in = re.search(r"relation_type IN \(([^)]*)\)", sql)
    m_sym = re.search(r"relation_type NOT IN \(([^)]*)\) OR source_id < target_id", sql)
    assert _quoted(m_in.group(1)) == list(RELATION_TYPE_KEYS)
    assert set(_quoted(m_sym.group(1))) == set(SYMMETRIC_TYPES)


def test_types_ts_matches_taxonomy():
    ts = _read_ts("types.ts")
    assert re.findall(r'"([^"]+)"', _ts_block(ts, "RELATION_TYPES")) == list(RELATION_TYPE_KEYS)
    for name in ("RELATION_LABELS", "RELATION_COLORS", "RELATION_CATEGORIES"):
        keys = re.findall(r"^\s{2}([^\s:]+):", _ts_block(ts, name), re.M)
        assert keys == list(RELATION_TYPE_KEYS), name
    cat_block = _ts_block(ts, "RELATION_CATEGORIES")
    cats = dict(re.findall(r'^\s{2}([^\s:]+): \{ category: "([^"]+)"', cat_block, re.M))
    tens = dict(re.findall(r'^\s{2}([^\s:]+): \{ category: "[^"]+", isTension: (true|false)', cat_block, re.M))
    for k, meta in CARD_RELATION_TYPES.items():
        assert cats[k] == meta["category"], k
        assert (tens[k] == "true") == meta["is_tension"], k
    sym = re.search(r"SYMMETRIC_RELATIONS[^=]*= new Set<RelationType>\(\[(.*?)\]\)", ts, re.S).group(1)
    assert set(re.findall(r'"([^"]+)"', sym)) == set(SYMMETRIC_TYPES)


def test_relations_ts_legacy_map_matches_backend():
    ts = _read_ts("lib", "relations.ts")
    block = re.search(r"LEGACY_RELATION_MAP[^=]*= \{(.*?)\};", ts, re.S).group(1)
    assert dict(re.findall(r'(\w+): "([^"]+)"', block)) == LEGACY_RELATION_MAP
    forced = re.search(r"LEGACY_FORCE_HYPOTHESIS[^=]*= new Set\(\[(.*?)\]\)", ts, re.S).group(1)
    assert set(re.findall(r'"([^"]+)"', forced)) == set(LEGACY_FORCE_HYPOTHESIS)


def test_layout_ts_relation_order_covers_all_types():
    ts = _read_ts("lib", "layout.ts")
    order = re.findall(r'"([^"]+)"', re.search(r"const RELATION_ORDER[^=]*= \[(.*?)\];", ts, re.S).group(1))
    assert sorted(order) == sorted(RELATION_TYPE_KEYS) and len(order) == len(set(order))


def test_relation_guide_reaches_every_type_exactly_once():
    ts = _read_ts("lib", "relationGuide.ts")
    targets = [t for block in re.findall(r"targets: \[(.*?)\]", ts, re.S) for t in re.findall(r'"([^"]+)"', block)]
    assert sorted(targets) == sorted(RELATION_TYPE_KEYS)
    steps = [int(n) for n in re.findall(r"step: (\d+),", ts)]
    assert steps == list(range(1, len(steps) + 1))
    fallback = re.search(r'RELATION_GUIDE_FALLBACK[^=]*= \{\s*relation_type: "([^"]+)",\s*status: "([^"]+)"', ts, re.S)
    assert fallback and fallback.group(1) in RELATION_TYPE_KEYS and fallback.group(2) == "hypothesis"


def test_no_legacy_relation_literals_left_in_frontend():
    legacy = re.compile(r"""["'](extend|support|refute|influence|instance_of|applied_to)["']""")
    offenders = []
    for p in FRONTEND_SRC.rglob("*.ts*"):
        if p.name == "relations.ts" or p.suffix not in (".ts", ".tsx"):  # 舊值對照表本身與非 TS/TSX 原始檔
            continue
        for n, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            if legacy.search(line):
                offenders.append(f"{p.relative_to(FRONTEND_SRC)}:{n}")
    assert offenders == []


# ---------- 入口轉換 ----------
@pytest.mark.parametrize("old,new", list(LEGACY_RELATION_MAP.items()))
def test_legacy_value_upgraded_on_put(old, new):
    p = schemas.LinkPut(source_id="a", target_id="b", relation_type=old)
    assert p.relation_type.value == new
    assert p.status.value == ("hypothesis" if old in LEGACY_FORCE_HYPOTHESIS else "confirmed")


def test_legacy_influence_downgraded_and_new_values_untouched():
    assert schemas.LinkPut(relation_type="influence", status="confirmed").status.value == "hypothesis"
    assert schemas.LinkPut(relation_type="導致", status="confirmed").status.value == "confirmed"


def test_patch_upgrades_both_fields():
    p = schemas.LinkPatch(old_relation_type="extend", relation_type="support")
    assert (p.old_relation_type.value, p.relation_type.value) == ("延伸", "支持")


def test_sync_item_symmetric_direction_canonical_and_legacy():
    it = schemas.SyncLinkItem(source_id="z", target_id="a", relation_type="類比")
    assert (it.source_id, it.target_id) == ("a", "z")
    it2 = schemas.SyncLinkItem(source_id="z", target_id="a", relation_type="導致")
    assert (it2.source_id, it2.target_id) == ("z", "a")
    it3 = schemas.SyncLinkItem(source_id="z", target_id="a", relation_type="extend")
    assert it3.relation_type.value == "延伸" and (it3.source_id, it3.target_id) == ("z", "a")


# ---------- 資料庫 ----------
def _cards(conn, n):
    ids = [f"c{i}" for i in range(n)]
    for i in ids:
        conn.execute("INSERT INTO cards (id, title, body, created_at, updated_at) VALUES (?, ?, '', 't', 't')", (i, i))
    return ids


def _make_v2_db(path: Path) -> list[tuple]:
    """用舊版 links 定義建一個 v2 資料庫：六種舊類型各一筆，加一筆原本就是 hypothesis 的 influence。"""
    conn = app_db.open_conn(path)
    old_schema = re.sub(
        r"CREATE TABLE links \(.*?\);\nCREATE INDEX idx_links_target ON links \(target_id\);",
        OLD_LINKS_DDL.strip(),
        SCHEMA_SQL,
        flags=re.S,
    )
    assert "'influence'" in old_schema
    conn.executescript(old_schema)
    conn.execute("PRAGMA user_version = 2")
    ids = _cards(conn, 9)
    rows = [
        (ids[0], ids[1], "support", "confirmed", "r1"),
        (ids[0], ids[2], "refute", "confirmed", "r2"),
        (ids[0], ids[3], "influence", "confirmed", "r3"),
        (ids[0], ids[4], "instance_of", "hypothesis", "r4"),
        (ids[0], ids[5], "applied_to", "confirmed", "r5"),
        (ids[0], ids[6], "extend", "confirmed", "r6"),
        (ids[7], ids[8], "influence", "hypothesis", ""),
    ]
    for s, t, r, st, why in rows:
        conn.execute("INSERT INTO links VALUES (?, ?, ?, ?, ?, 'ts')", (s, t, r, st, why))
    conn.close()
    return rows


def test_migration_v2_to_v4(tmp_path):
    path = tmp_path / "a.db"
    rows = _make_v2_db(path)
    app_db.init_db(path)
    conn = app_db.open_conn(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == 4
    got = {(r["source_id"], r["target_id"]): (r["relation_type"], r["status"], r["reason"]) for r in conn.execute("SELECT * FROM links")}
    assert len(got) == len(rows)
    for s, t, old, st, why in rows:
        new_type, new_status, new_reason = got[(s, t)]
        assert new_type == LEGACY_RELATION_MAP[old]
        assert new_reason == why
        assert new_status == ("hypothesis" if old in LEGACY_FORCE_HYPOTHESIS else st)
    assert conn.execute("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_links_target'").fetchone()
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    assert "sources" in {r["name"] for r in conn.execute("PRAGMA table_info(cards)")}
    conn.close()
    app_db.init_db(path)  # 重跑不應再動資料
    conn = app_db.open_conn(path)
    assert conn.execute("SELECT COUNT(*) FROM links").fetchone()[0] == len(rows)
    conn.close()


def test_migration_rolls_back_on_unknown_old_value(tmp_path):
    path = tmp_path / "b.db"
    _make_v2_db(path)
    conn = app_db.open_conn(path)
    conn.execute("PRAGMA writable_schema = ON")  # 模擬舊庫裡出現對照表以外的值
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE name='links'").fetchone()[0]
    conn.execute("UPDATE sqlite_master SET sql = ? WHERE name='links'", (sql.replace("'extend')", "'extend', 'weird')"),))
    conn.close()
    conn = app_db.open_conn(path)
    conn.execute("INSERT INTO links VALUES ('c1', 'c2', 'weird', 'confirmed', '', 'ts')")
    conn.close()
    with pytest.raises(sqlite3.IntegrityError):
        app_db.init_db(path)
    conn = app_db.open_conn(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == 2
    assert conn.execute("SELECT COUNT(*) FROM links").fetchone()[0] == 8
    assert conn.execute("SELECT 1 FROM sqlite_master WHERE name='links_v4'").fetchone() is None
    conn.close()


def test_fresh_db_accepts_all_types_and_enforces_symmetry(tmp_path):
    path = tmp_path / "c.db"
    app_db.init_db(path)
    conn = app_db.open_conn(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == 4
    a, b = _cards(conn, 2)
    for k in RELATION_TYPE_KEYS:
        s, t = canonical_endpoints(k, b, a)
        conn.execute("INSERT INTO links (source_id, target_id, relation_type, created_at) VALUES (?, ?, ?, 'ts')", (s, t, k))
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO links (source_id, target_id, relation_type, created_at) VALUES (?, ?, 'extend', 'ts')", (a, b))
    conn.execute("DELETE FROM links")
    with pytest.raises(sqlite3.IntegrityError):  # 對稱類型方向反了
        conn.execute("INSERT INTO links (source_id, target_id, relation_type, created_at) VALUES (?, ?, '類比', 'ts')", (b, a))
    conn.close()


# ---------- 路由（使用 conftest 的 client／api／db） ----------
def _rows(db):
    return sorted((r["source_id"], r["target_id"], r["relation_type"], r["status"]) for r in db.execute("SELECT * FROM links"))


def _pair(api):
    a, b = api.card("a"), api.card("b")
    lo, hi = sorted([a["id"], b["id"]])
    return lo, hi


def test_put_symmetric_is_stored_once_in_canonical_direction(client, api, db):
    lo, hi = _pair(api)
    r1 = client.put("/api/links", json={"source_id": hi, "target_id": lo, "relation_type": "類比"}).json()
    assert (r1["source_id"], r1["target_id"], r1["existed"]) == (lo, hi, False)
    r2 = client.put("/api/links", json={"source_id": lo, "target_id": hi, "relation_type": "類比", "reason": "x"}).json()
    assert r2["existed"] is True and r2["reason"] == "x"
    assert _rows(db) == [(lo, hi, "類比", "confirmed")]


def test_put_directed_keeps_direction_and_legacy_value_is_upgraded(client, api, db):
    lo, hi = _pair(api)
    client.put("/api/links", json={"source_id": hi, "target_id": lo, "relation_type": "導致"})
    client.put("/api/links", json={"source_id": lo, "target_id": hi, "relation_type": "influence"})
    assert _rows(db) == sorted([(hi, lo, "導致", "confirmed"), (lo, hi, "導致", "hypothesis")])


def test_patch_to_symmetric_swaps_direction_and_detects_duplicate(client, api, db):
    lo, hi = _pair(api)
    client.put("/api/links", json={"source_id": hi, "target_id": lo, "relation_type": "導致"})
    r = client.patch(f"/api/links/{hi}/{lo}", json={"old_relation_type": "導致", "relation_type": "張力"})
    assert r.status_code == 200 and (r.json()["source_id"], r.json()["target_id"]) == (lo, hi)
    assert _rows(db) == [(lo, hi, "張力", "confirmed")]
    client.put("/api/links", json={"source_id": hi, "target_id": lo, "relation_type": "導致"})
    dup = client.patch(f"/api/links/{hi}/{lo}", json={"old_relation_type": "導致", "relation_type": "張力"})
    assert dup.status_code == 409
    assert len(_rows(db)) == 2


def test_patch_finds_symmetric_link_from_either_direction(client, api, db):
    lo, hi = _pair(api)
    client.put("/api/links", json={"source_id": lo, "target_id": hi, "relation_type": "互補"})
    assert client.patch(f"/api/links/{hi}/{lo}", json={"status": "hypothesis"}).status_code == 200
    assert client.patch(f"/api/links/{hi}/{lo}", json={"old_relation_type": "互補", "reason": "y"}).status_code == 200
    assert _rows(db) == [(lo, hi, "互補", "hypothesis")]


def test_delete_with_type_from_either_direction_and_legacy_param(client, api, db):
    lo, hi = _pair(api)
    client.put("/api/links", json={"source_id": lo, "target_id": hi, "relation_type": "鄰接"})
    client.put("/api/links", json={"source_id": hi, "target_id": lo, "relation_type": "support"})
    assert client.delete(f"/api/links/{hi}/{lo}", params={"relation_type": "鄰接"}).status_code == 200
    assert client.delete(f"/api/links/{hi}/{lo}", params={"relation_type": "support"}).status_code == 200
    assert _rows(db) == []
    assert client.delete(f"/api/links/{hi}/{lo}", params={"relation_type": "亂寫"}).status_code == 422


def test_unknown_relation_type_is_rejected(client, api):
    lo, hi = _pair(api)
    assert client.put("/api/links", json={"source_id": hi, "target_id": lo, "relation_type": "亂寫"}).status_code == 422


def test_sync_apply_accepts_legacy_values_and_reversed_symmetric_links(client, api, db):
    """舊版 iPad 封包帶舊值、對稱類型方向相反：套用後資料庫只有新值與統一的方向。"""
    lo, hi = _pair(api)
    links = [
        {"source_id": hi, "target_id": lo, "relation_type": "extend", "status": "confirmed", "reason": "舊值"},
        {"source_id": hi, "target_id": lo, "relation_type": "類比", "status": "confirmed", "reason": "方向相反"},
        {"source_id": lo, "target_id": hi, "relation_type": "influence", "status": "confirmed", "reason": "舊的影響"},
    ]
    r = client.post(
        "/api/sync/apply",
        json={"links_to_add": links, "package": {"exported_at": "2026-10-27T00:00:00Z", "links": links}},
    )
    assert r.status_code == 200, r.text
    assert r.json()["applied"]["links_added"] == 3
    assert _rows(db) == sorted(
        [(hi, lo, "延伸", "confirmed"), (lo, hi, "類比", "confirmed"), (lo, hi, "導致", "hypothesis")]
    )
