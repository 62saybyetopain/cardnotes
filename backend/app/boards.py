from typing import Optional

from fastapi import APIRouter, Query, Request

from .activity import (
    ActivityContext,
    ActivityEventType,
    QUESTION_TITLE_THRESHOLD,
    make_entity_key,
    parse_activity_context,
    record_event,
    record_threshold_event,
)
from .db import clear_tombstone, new_id, record_tombstone, session, utc_now
from .errors import AppError, ErrorCode
from .schemas import (
    QUESTION_DIRECTED_TYPES,
    Axis,
    BoardCardAdd,
    BoardCardsPatch,
    BoardChildrenMode,
    BoardCreate,
    BoardGroupCreate,
    BoardGroupPatch,
    BoardImageCreate,
    BoardImageLinkPut,
    BoardImagePatch,
    BoardLiteratureAdd,
    BoardLiteraturePatch,
    BoardNoteCreate,
    BoardNotePatch,
    BoardPatch,
    BoardQuestionCreate,
    BoardQuestionMove,
    BoardQuestionPatch,
    BoardSketchBatchCreate,
    BoardSketchEdgeBranch,
    BoardSketchEdgeCreate,
    BoardSketchEdgePatch,
    BoardSketchNodeCreate,
    BoardSketchNodePatch,
    BoardSketchNodesPatch,
    BoardSketchTransferRequest,
    QuestionKind,
    QuestionRelationBatchCreate,
    QuestionRelationCreate,
    QuestionRelationType,
    QuestionStatus,
    SKETCH_JUNCTION_SIZE,
    SketchEndpointKind,
    SketchLineStyle,
    SketchNodeRole,
)

router = APIRouter(prefix="/api")

DEFAULT_CARD_WIDTH = 280.0

# 白板上的文獻節點只存 literature_id＋座標＋大小；標題、作者、內文摘要永遠讀文獻庫現況（刪文獻時由外鍵連鎖移除節點）
# @depends-on db.py::BOARD_LITERATURE_DDL / types.ts::BoardLiterature（欄位變動時一起改）
BOARD_LITERATURE_SELECT = (
    "SELECT bl.literature_id, bl.x, bl.y, bl.w, bl.h, bl.z, l.title, l.author, "
    "substr(l.body, 1, 300) AS snippet, l.updated_at "
    "FROM board_literatures bl JOIN literature l ON l.id = bl.literature_id "
    "WHERE bl.board_id = ?"
)


# 白板圖片：只存 media_id＋位置＋大小＋裁切比例；圖檔本體在媒體庫。
# @depends-on db.py::BOARD_IMAGES_DDL / types.ts::BoardImage（欄位變動時一起改）
# @depends-on media.py::cleanup_media（已把 board_images.media_id 算作「被引用」，欄位或表名變動時兩處一起改）
# @depends-on cards.py::BOARD_IMAGES_EXPORT_SQL／sync_overwrite（備份與還原帶 board_images／board_image_links）
BOARD_IMAGES_SELECT = (
    "SELECT id, board_id, media_id, x, y, w, h, crop_x, crop_y, crop_w, crop_h, created_at FROM board_images"
)
BOARD_IMAGE_LINKS_SELECT = (
    "SELECT l.image_id, l.card_id FROM board_image_links l JOIN board_images i ON i.id = l.image_id "
    "WHERE i.board_id = ? ORDER BY l.created_at, l.image_id"
)
_IMAGE_GEOMETRY = ("x", "y", "w", "h", "crop_x", "crop_y", "crop_w", "crop_h")


def _board(conn, board_id):
    row = conn.execute("SELECT * FROM boards WHERE id = ?", (board_id,)).fetchone()
    if row is None:
        raise AppError(ErrorCode.NOT_FOUND, "白板不存在", {"board_id": board_id})
    return row


def _writable_board(conn, board_id):
    """寫入用：和 _board 一樣，但已封存的問題白板是唯讀紀錄，不能再加卡片、移動、改名或刪除裡面的東西。
    （永久刪除整塊白板走 delete_board，不經過這裡；改名不算「動內容」，維持可用。）"""
    row = _board(conn, board_id)
    q = conn.execute("SELECT archived_at FROM board_questions WHERE board_id = ?", (board_id,)).fetchone()
    if q is not None and q["archived_at"] is not None:
        raise AppError(ErrorCode.INVALID_STATE, "這塊問題已封存，只能查看；要再使用請先永久刪除", {"board_id": board_id})
    return row


# 問題白板（一塊問題白板＝一塊普通白板加 board_questions 一列；一般白板沒有這一列）
# @depends-on db.py::BOARD_QUESTIONS_DDL / types.ts::BoardQuestion / cards.py::BOARD_QUESTIONS_EXPORT_SQL（欄位變動時一起改）
_QUESTION_KEYS = (
    "parent_board_id",
    "kind",
    "status",
    "reason",
    "x",
    "y",
    "w",
    "h",
    "archived_at",
    "archive_reason",
    "archive_path",
    "created_at",
)
_QUESTION_COLUMNS = ", ".join(
    "bq.kind AS question_kind" if k == "kind" else f"bq.{k}" for k in _QUESTION_KEYS
)
# 這些表以 board_id 指向白板，是「白板自己擁有、隨白板消失」的內容；卡片與文獻本體不在其中
_BOARD_CONTENT_TABLES = {
    "cards": "board_cards",
    "literatures": "board_literatures",
    "notes": "board_notes",
    "groups": "board_groups",
    "images": "board_images",
    "mind_nodes": "mind_nodes",
    "sketch_nodes": "board_sketch_nodes",
    "sketch_edges": "board_sketch_edges",
}
# 子問題提升一級時，在新母畫布上從被刪節點位置起橫向排開的間距
QUESTION_PROMOTE_GAP = 32.0
# 新問題（或移入的問題）放在母畫布最右邊子問題的右側；沒有子問題時放左上角
# @depends-on QuestionNavigator.tsx::NEW_NODE_GAP／addQuestion、ConceptGraph.tsx::NewBoardDialog（同一條規則的前端副本，改規則時一起改）
QUESTION_NEW_GAP = 40.0
QUESTION_FIRST_POS = 80.0
# 問題節點的列（畫布節點與導航器共用）：item_count＝卡片＋文獻＋靈感筆記；child_count 不含已封存者
_QUESTION_NODE_SELECT = """SELECT bq.board_id, b.name, bq.kind, bq.status, bq.reason, bq.x, bq.y, bq.w, bq.h,
                      (SELECT COUNT(*) FROM board_questions c
                        WHERE c.parent_board_id = bq.board_id AND c.archived_at IS NULL) AS child_count,
                      (SELECT COUNT(*) FROM board_cards WHERE board_id = bq.board_id) AS card_count,
                      (SELECT COUNT(*) FROM board_literatures WHERE board_id = bq.board_id) AS literature_count,
                      (SELECT COUNT(*) FROM board_notes WHERE board_id = bq.board_id) AS note_count,
                      (SELECT COUNT(*) FROM board_cards WHERE board_id = bq.board_id)
                      + (SELECT COUNT(*) FROM board_literatures WHERE board_id = bq.board_id)
                      + (SELECT COUNT(*) FROM board_notes WHERE board_id = bq.board_id) AS item_count
               FROM board_questions bq JOIN boards b ON b.id = bq.board_id"""


def _question_row(conn, board_id):
    """這塊白板的問題列；一般白板回傳 None。"""
    return conn.execute(
        f"SELECT {_QUESTION_COLUMNS} FROM board_questions bq WHERE bq.board_id = ?", (board_id,)
    ).fetchone()


def _question_info(row):
    """問題白板的欄位；一般白板（沒有問題列，或 LEFT JOIN 沒對到而 question_kind 為 None）回傳 None。"""
    if row is None or row["question_kind"] is None:
        return None
    return {k: row["question_kind" if k == "kind" else k] for k in _QUESTION_KEYS}


def _board_contents(conn, board_id):
    return {
        key: conn.execute(f"SELECT COUNT(*) FROM {table} WHERE board_id = ?", (board_id,)).fetchone()[0]
        for key, table in _BOARD_CONTENT_TABLES.items()
    }


def _path_names(conn, board_id):
    """由最上層到這塊白板的名稱路徑（封存時留下的快照）。遇到循環就大聲報錯，不無窮迴圈。"""
    names, seen, cur = [], set(), board_id
    while cur is not None:
        if cur in seen:
            raise AppError(ErrorCode.CYCLE_DETECTED, "問題白板的上下層關係出現循環，資料異常", {"board_id": board_id})
        seen.add(cur)
        row = conn.execute(
            "SELECT b.name, bq.parent_board_id FROM boards b "
            "LEFT JOIN board_questions bq ON bq.board_id = b.id WHERE b.id = ?",
            (cur,),
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "白板不存在", {"board_id": cur})
        names.append(row["name"])
        cur = row["parent_board_id"]
    return " / ".join(reversed(names))


def _ancestors(conn, board_id):
    """由最上層到「這塊白板的母白板」的 [{id, name}]（不含自己）。遇到循環就大聲報錯。"""
    out, seen, cur = [], {board_id}, board_id
    while True:
        row = conn.execute("SELECT parent_board_id FROM board_questions WHERE board_id = ?", (cur,)).fetchone()
        cur = row["parent_board_id"] if row is not None else None
        if cur is None:
            break
        if cur in seen:
            raise AppError(ErrorCode.CYCLE_DETECTED, "問題白板的上下層關係出現循環，資料異常", {"board_id": board_id})
        seen.add(cur)
        b = conn.execute("SELECT id, name FROM boards WHERE id = ?", (cur,)).fetchone()
        if b is None:
            raise AppError(ErrorCode.NOT_FOUND, "白板不存在", {"board_id": cur})
        out.append({"id": b["id"], "name": b["name"]})
    out.reverse()
    return out


def _descendants(conn, board_id):
    """自己以外的所有後代問題白板（含已封存者），由淺到深。UNION 去重，資料異常也不會無窮迴圈。"""
    rows = conn.execute(
        """WITH RECURSIVE sub(id) AS (
               SELECT ?
               UNION
               SELECT bq.board_id FROM board_questions bq JOIN sub s ON bq.parent_board_id = s.id
           )
           SELECT bq.board_id AS id, bq.parent_board_id, b.name, bq.archived_at
           FROM sub JOIN board_questions bq ON bq.board_id = sub.id JOIN boards b ON b.id = bq.board_id
           WHERE bq.board_id <> ?""",
        (board_id, board_id),
    ).fetchall()
    parent_of = {r["id"]: r["parent_board_id"] for r in rows}
    out = []
    for r in rows:
        depth, cur = 1, r["parent_board_id"]
        while cur is not None and cur != board_id:
            depth += 1
            cur = parent_of.get(cur)
        out.append(
            {
                "id": r["id"],
                "name": r["name"],
                "parent_board_id": r["parent_board_id"],
                "depth": depth,
                "archived": r["archived_at"] is not None,
            }
        )
    return sorted(out, key=lambda d: (d["depth"], d["name"]))


# 位置軸：舊資料可能還是 domain，與 list_cards 的 unclassified 判定同一集合
_LOCATION_AXES = {Axis.LOCATION.value, Axis.DOMAIN.value}


# 這張卡片還出現在哪些白板（徽章與點開的清單共用這一個判定，不要在別處重寫）。
# 同支＝目前白板的祖先或後代問題白板；其餘有放這張卡片的白板是他支。
# 已封存者不算他支：封存根節點已脫離母節點，無從判斷與目前白板的關係，也已不在使用中；
# 同支一律照算（目前白板本身已封存時，它的上下層也都已封存）。
# @depends-on 本檔 _ancestors／_descendants / types.ts::BoardElsewhere / CardNode.tsx（徽章）/ get_board 與 add_card_to_board 回傳的 "elsewhere"
def _elsewhere(conn, board_id, card_id=None):
    """card_id → {"same": [{id, name}], "other": [{id, name}]}；只含有出現在其他白板的卡片。給 card_id 時只查那一張。"""
    lineage = {a["id"] for a in _ancestors(conn, board_id)} | {d["id"] for d in _descendants(conn, board_id)}
    sql = """SELECT bc.card_id, b.id AS other_id, b.name, bq.archived_at
             FROM board_cards cur
             JOIN board_cards bc ON bc.card_id = cur.card_id AND bc.board_id <> cur.board_id
             JOIN boards b ON b.id = bc.board_id
             LEFT JOIN board_questions bq ON bq.board_id = b.id
             WHERE cur.board_id = ?"""
    params = [board_id]
    if card_id is not None:
        sql += " AND cur.card_id = ?"
        params.append(card_id)
    out = {}
    for r in conn.execute(sql + " ORDER BY b.name, b.id", params):
        if r["other_id"] in lineage:
            key = "same"
        elif r["archived_at"] is not None:
            continue
        else:
            key = "other"
        out.setdefault(r["card_id"], {"same": [], "other": []})[key].append({"id": r["other_id"], "name": r["name"]})
    return out


def _card_elsewhere(by_card, card_id):
    return by_card.get(card_id) or {"same": [], "other": []}


# 推薦用的「相關白板」：與這塊白板同支（祖先或後代）或有人工關聯的未封存白板 → {id: {id, name, kind}}。
# kind＝"tree"（同支）或 "relation"（人工關聯）；兩者皆是時記為 tree。已封存的不算（脫離路徑樹、已不在使用中）。
# @depends-on 本檔 _ancestors／_descendants／question_relations（任一端是這塊白板，不分方向與類型）/ types.ts::CardRecommendation.related_boards
def _related_boards(conn, board_id):
    found = {}
    for a in _ancestors(conn, board_id):
        found[a["id"]] = {"id": a["id"], "name": a["name"], "kind": "tree"}
    for d in _descendants(conn, board_id):
        found[d["id"]] = {"id": d["id"], "name": d["name"], "kind": "tree"}
    for r in conn.execute(
        """SELECT b.id, b.name FROM question_relations r
           JOIN boards b ON b.id = CASE WHEN r.board_a = ? THEN r.board_b ELSE r.board_a END
           WHERE r.board_a = ? OR r.board_b = ?""",
        (board_id, board_id, board_id),
    ):
        found.setdefault(r["id"], {"id": r["id"], "name": r["name"], "kind": "relation"})
    if not found:
        return {}
    marks = ",".join("?" * len(found))
    archived = {
        r["board_id"]
        for r in conn.execute(
            f"SELECT board_id FROM board_questions WHERE archived_at IS NOT NULL AND board_id IN ({marks})", list(found)
        )
    }
    return {k: v for k, v in found.items() if k not in archived}


# 以整塊白板為錨點的推薦（唯讀）。
# 卡片：與板上卡片共享標籤者。位置標籤（櫃位／抽屜／格子）連祖先一起比對，但每條分支只列最深的吻合層；
#       排序＝是否在相關白板上（同支或人工關聯，見 _related_boards，排最前）→ 吻合項數 → 位置深度 → 板上支持數 → 更新時間。
#       相關白板上的卡片即使沒有共享標籤也是候選；其餘沒有任何標籤的卡片不會被推薦。已在這塊白板上的卡片一律排除。
# 文獻：被板上卡片引用、還沒放上這塊白板者。
# @depends-on types.ts::BoardRecommendations / BoardRecommend.tsx / db.py::tags(axis, parent_id)、card_tags、card_literature、board_literatures
# assumption: card_tags 全表可一次讀入記憶體（個人使用規模）；if broken: 變慢，不會算錯
@router.get("/boards/{board_id}/recommendations")
def get_board_recommendations(board_id: str, request: Request, limit: int = Query(30, ge=1, le=100)):
    with session(request, write=False) as conn:
        _board(conn, board_id)
        on_board = {r["card_id"] for r in conn.execute("SELECT card_id FROM board_cards WHERE board_id = ?", (board_id,))}
        # 相關白板上的卡片也是候選；已在這塊白板上的卡片永遠不推薦
        related = _related_boards(conn, board_id)
        rel_cards: dict[str, list[dict]] = {}
        if related:
            rmarks = ",".join("?" * len(related))
            for r in conn.execute(
                f"SELECT card_id, board_id FROM board_cards WHERE board_id IN ({rmarks})", list(related)
            ):
                if r["card_id"] not in on_board:
                    rel_cards.setdefault(r["card_id"], []).append(related[r["board_id"]])
        if not on_board and not rel_cards:
            return {"board_card_count": 0, "cards": [], "cards_total": 0, "literatures": []}

        tags = {r["id"]: r for r in conn.execute("SELECT id, name, axis, parent_id FROM tags")}
        chains: dict[str, list[str]] = {}

        def chain(tag_id: str) -> list[str]:
            """自己加上所有祖先（由近到遠）。"""
            if tag_id in chains:
                return chains[tag_id]
            out, seen, cur = [], set(), tag_id
            while cur is not None:
                if cur in seen:
                    raise AppError(ErrorCode.CYCLE_DETECTED, "標籤的上下層關係出現循環，資料異常", {"tag_id": tag_id})
                seen.add(cur)
                t = tags.get(cur)
                if t is None:
                    raise AppError(ErrorCode.NOT_FOUND, "標籤不存在", {"tag_id": cur})
                out.append(cur)
                cur = t["parent_id"]
            chains[tag_id] = out
            return out

        def is_location(tag_id: str) -> bool:
            return tags[tag_id]["axis"] in _LOCATION_AXES

        def expand(tag_ids) -> set[str]:
            s: set[str] = set()
            for tid in tag_ids:
                if tid not in tags:
                    raise AppError(ErrorCode.NOT_FOUND, "標籤不存在", {"tag_id": tid})
                s.update(chain(tid) if is_location(tid) else (tid,))
            return s

        by_card: dict[str, list[str]] = {}
        for r in conn.execute("SELECT card_id, tag_id FROM card_tags"):
            by_card.setdefault(r["card_id"], []).append(r["tag_id"])
        support: dict[str, int] = {}  # 標籤（位置含祖先）→ 板上有幾張卡片帶有它
        for cid in on_board:
            for tid in expand(by_card.get(cid, ())):
                support[tid] = support.get(tid, 0) + 1
        updated = {r["id"]: r["updated_at"] for r in conn.execute("SELECT id, updated_at FROM cards")}

        scored = []
        for cid in by_card.keys() | rel_cards.keys():
            if cid in on_board:
                continue
            shared = expand(by_card.get(cid, ())) & support.keys()
            near = cid in rel_cards
            if not shared and not near:
                continue
            covered = {a for t in shared if is_location(t) for a in chain(t)[1:]}  # 更深一層也吻合的祖先不重複列出
            keep = [t for t in shared if t not in covered]
            depth = sum(len(chain(t)) for t in keep if is_location(t))
            scored.append((1 if near else 0, len(keep), depth, sum(support[t] for t in keep), updated[cid], cid, keep))
        scored.sort(key=lambda s: s[:6], reverse=True)

        cards = []
        top = scored[:limit]
        if top:
            marks = ",".join("?" * len(top))
            rows = {
                r["id"]: r
                for r in conn.execute(
                    f"SELECT id, title, body, card_type, curation_status, updated_at FROM cards WHERE id IN ({marks})",
                    [s[5] for s in top],  # scored 的 tuple 第 4 格是 updated 時間、第 5 格才是 cid；原本用 s[4] 查不到任何卡片，rows[cid] 因而 KeyError
                )
            }
            for _near, _n, _depth, _sup, _upd, cid, keep in top:
                r = rows[cid]
                reasons = sorted(
                    (
                        {
                            "tag_id": t,
                            "label": " / ".join(tags[x]["name"] for x in reversed(chain(t))) if is_location(t) else tags[t]["name"],
                            "axis": tags[t]["axis"],
                            "support": support[t],
                        }
                        for t in keep
                    ),
                    key=lambda x: (x["axis"] not in _LOCATION_AXES, -x["support"], x["label"]),
                )
                cards.append(
                    {
                        "id": r["id"],
                        "title": r["title"],
                        "snippet": r["body"][:160],
                        "card_type": r["card_type"],
                        "curation_status": r["curation_status"],
                        "updated_at": r["updated_at"],
                        "reasons": reasons,
                        "related_boards": sorted(rel_cards.get(cid, []), key=lambda b: (b["kind"] != "tree", b["name"])),
                    }
                )

        literatures = conn.execute(
            """SELECT l.id, l.title, l.author, substr(l.body, 1, 160) AS snippet, l.updated_at,
                      COUNT(DISTINCT cl.card_id) AS cited_by
               FROM card_literature cl
               JOIN board_cards bc ON bc.card_id = cl.card_id AND bc.board_id = ?
               JOIN literature l ON l.id = cl.literature_id
               WHERE cl.literature_id NOT IN (SELECT literature_id FROM board_literatures WHERE board_id = ?)
               GROUP BY l.id
               ORDER BY cited_by DESC, l.updated_at DESC
               LIMIT ?""",
            (board_id, board_id, limit),
        ).fetchall()
        return {
            "board_card_count": len(on_board),
            "cards": cards,
            "cards_total": len(scored),
            "literatures": [dict(r) for r in literatures],
        }


@router.get("/boards")
def list_boards(request: Request):
    with session(request, write=False) as conn:
        rows = conn.execute(
            f"""SELECT b.id, b.name, b.kind AS board_kind, b.mindmap_title, COUNT(bc.card_id) AS card_count,
                       (SELECT COUNT(*) FROM board_sketch_nodes sn WHERE sn.board_id = b.id) AS sketch_node_count,
                       (SELECT COUNT(*) FROM board_sketch_edges se WHERE se.board_id = b.id) AS sketch_edge_count,
                       {_QUESTION_COLUMNS}
                FROM boards b
                LEFT JOIN board_cards bc ON bc.board_id = b.id
                LEFT JOIN board_questions bq ON bq.board_id = b.id
                GROUP BY b.id ORDER BY b.name"""
        ).fetchall()
        return {
            "boards": [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "kind": r["board_kind"] or "board",
                    "mindmap_title": r["mindmap_title"] or "",
                    "card_count": r["card_count"],
                    "sketch_node_count": r["sketch_node_count"],
                    "sketch_edge_count": r["sketch_edge_count"],
                    "question": _question_info(r),
                }
                for r in rows
            ]
        }


@router.post("/boards", status_code=201)
def create_board(payload: BoardCreate, request: Request):
    with session(request, write=True) as conn:
        bid, now = new_id(), utc_now()
        kind = payload.kind.value
        conn.execute(
            "INSERT INTO boards (id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (bid, payload.name, kind, now, now),
        )
        return {
            "id": bid,
            "name": payload.name,
            "kind": kind,
            "mindmap_title": "",
            "card_count": 0,
            "sketch_node_count": 0,
            "sketch_edge_count": 0,
        }


@router.patch("/boards/{board_id}")
def rename_board(board_id: str, payload: BoardPatch, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        row = _board(conn, board_id)
        conn.execute("UPDATE boards SET name = ?, updated_at = ? WHERE id = ?", (payload.name, utc_now(), board_id))
        if _question_row(conn, board_id) is not None:
            record_threshold_event(
                conn,
                ActivityEventType.QUESTION_CREATED,
                "board",
                board_id,
                row["name"],
                payload.name,
                threshold=QUESTION_TITLE_THRESHOLD,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": payload.name},
            )
        return {"id": board_id, "name": payload.name}


# 刪除白板（含問題白板）的唯一入口；全部在同一個交易內完成，任何一步失敗整個回滾。
# children：底下有問題白板時的處理。block（預設）擋下並列出；subtree 整支一起處理；
#   promote 只用於問題白板：子問題改掛到被刪問題的母白板（母畫布座標重新排開）。
# keep_record：封存而非永久刪除。只作用於問題白板（一般白板本身永遠是永久刪除，但 subtree 時它底下的問題可封存）。
#   封存的內容原封不動；已封存的問題只能永久刪除。
# 重送一次會得到 NOT_FOUND，不會重複處理。
# @depends-on db.py::BOARD_QUESTIONS_DDL（parent_board_id ON DELETE RESTRICT：刪白板前必須先清掉指向它的母子關係）
@router.delete("/boards/{board_id}")
def delete_board(
    board_id: str,
    request: Request,
    children: BoardChildrenMode = BoardChildrenMode.BLOCK,
    keep_record: bool = False,
    reason: str = Query("", max_length=500),
):
    act = parse_activity_context(request)
    reason = reason.strip()
    with session(request, write=True) as conn:
        _board(conn, board_id)
        q = _question_row(conn, board_id)
        is_archived = q is not None and q["archived_at"] is not None
        desc = _descendants(conn, board_id)
        direct = [d for d in desc if d["depth"] == 1]

        if desc and children == BoardChildrenMode.BLOCK:
            raise AppError(
                ErrorCode.IN_USE,
                f"這塊白板底下還有 {len(desc)} 個問題白板，請先處理它們",
                {"children": [{"id": d["id"], "name": d["name"]} for d in direct], "descendant_count": len(desc)},
            )
        if children == BoardChildrenMode.PROMOTE:
            if q is None:
                raise AppError(ErrorCode.VALIDATION_ERROR, "一般白板沒有上一層，無法把子問題提升一級")
            if is_archived:
                raise AppError(ErrorCode.INVALID_STATE, "已封存的問題不能提升子問題")
            if not direct:
                raise AppError(ErrorCode.VALIDATION_ERROR, "沒有子問題可以提升")
        if keep_record:
            if is_archived:
                raise AppError(ErrorCode.INVALID_STATE, "這個問題已經封存，只能永久刪除")
            if q is None and not (children == BoardChildrenMode.SUBTREE and desc):
                raise AppError(ErrorCode.VALIDATION_ERROR, "這次刪除沒有任何問題白板，沒有紀錄可保留")
        elif reason:
            raise AppError(ErrorCode.VALIDATION_ERROR, "沒有保留紀錄時不需要填刪除原因")

        now = utc_now()
        parent_id = q["parent_board_id"] if q else None
        subtree_ids = [d["id"] for d in desc] if children == BoardChildrenMode.SUBTREE else []

        promoted = 0
        if children == BoardChildrenMode.PROMOTE:
            # 子問題換母畫布後原座標不通用：從被刪節點的位置起橫向排開（不做碰撞避讓，之後自行拖曳）
            x = q["x"]
            for kid in conn.execute(
                "SELECT board_id, w FROM board_questions WHERE parent_board_id = ? ORDER BY created_at", (board_id,)
            ).fetchall():
                conn.execute(
                    "UPDATE board_questions SET parent_board_id = ?, x = ?, y = ? WHERE board_id = ?",
                    (parent_id, x, q["y"], kid["board_id"]),
                )
                x += kid["w"] + QUESTION_PROMOTE_GAP
                promoted += 1

        archived_ids = []
        if keep_record:
            # 封存根節點脫離母節點；後代仍指向各自的母節點，保留封存內部的結構。
            # 一般白板被刪時，它底下的第一層問題就是封存根節點。
            roots = [board_id] if q else [d["id"] for d in direct]
            archived_ids = ([board_id] if q else []) + subtree_ids
            paths = {rid: _path_names(conn, rid) for rid in roots}  # 路徑快照必須在切斷母節點之前取得
            marks = ",".join("?" * len(archived_ids))
            conn.execute(f"UPDATE board_questions SET archived_at = ? WHERE board_id IN ({marks})", [now, *archived_ids])
            for rid in roots:
                conn.execute(
                    "UPDATE board_questions SET parent_board_id = NULL, archive_reason = ?, archive_path = ? "
                    "WHERE board_id = ?",
                    (reason, paths[rid], rid),
                )
                r_board = _board(conn, rid)
                record_event(
                    conn,
                    ActivityEventType.QUESTION_ARCHIVED,
                    "board",
                    rid,
                    origin=act.origin,
                    device_id=act.device_id,
                    occurred_at=now,
                    meta={"title": r_board["name"], "subtree_count": len(_descendants(conn, rid))},
                )
            delete_ids = [] if q else [board_id]
        else:
            delete_ids = [board_id, *subtree_ids]

        if delete_ids:
            marks = ",".join("?" * len(delete_ids))
            deleted_boards = [
                (r["id"], r["name"])
                for r in conn.execute(f"SELECT id, name FROM boards WHERE id IN ({marks})", delete_ids).fetchall()
            ]
            for did, bname in deleted_boards:
                conn.execute(
                    "UPDATE mind_nodes SET ref_title_snapshot = ? WHERE type = 'board' AND ref_id = ?",
                    (bname, did),
                )
            # CONTRACT: 刪白板前先將該白板 mind_nodes 的 parent_id 設為 NULL，避免 SQLite 逐列 ON DELETE CASCADE 誤觸發自我參照 ON DELETE RESTRICT。來源: db.py::MIND_NODES_DDL；守護: boards.py::delete_board
            conn.execute(f"UPDATE mind_nodes SET parent_id = NULL WHERE board_id IN ({marks})", delete_ids)
            # 先清問題列再刪白板：RESTRICT 只允許刪掉「已經沒有人指向它」的白板
            conn.execute(f"DELETE FROM board_questions WHERE board_id IN ({marks})", delete_ids)
            conn.execute(f"DELETE FROM boards WHERE id IN ({marks})", delete_ids)  # 只連鎖刪白板自己的內容，不動卡片與文獻
            for did, bname in deleted_boards:
                record_tombstone(conn, "board", did, bname, now)
        if parent_id is not None:
            conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, parent_id))
        return {
            "deleted": True,
            "deleted_count": len(delete_ids),
            "archived_count": len(archived_ids),
            "promoted_count": promoted,
        }


@router.get("/boards/{board_id}/delete-preview")
def board_delete_preview(board_id: str, request: Request):
    with session(request, write=False) as conn:
        board = _board(conn, board_id)
        q = _question_row(conn, board_id)
        return {
            "id": board_id,
            "name": board["name"],
            "is_question": q is not None,
            "archived": q is not None and q["archived_at"] is not None,
            "contents": _board_contents(conn, board_id),
            "descendants": [{**d, "contents": _board_contents(conn, d["id"])} for d in _descendants(conn, board_id)],
        }


@router.get("/boards/{board_id}")
def get_board(board_id: str, request: Request):
    with session(request, write=False) as conn:
        board = _board(conn, board_id)
        cards = conn.execute(
            """SELECT bc.card_id, bc.x, bc.y, bc.w, bc.h, bc.z, c.title, c.body, c.card_type, c.curation_status, c.updated_at
               FROM board_cards bc JOIN cards c ON c.id = bc.card_id
               WHERE bc.board_id = ? ORDER BY bc.rowid""",
            (board_id,),
        ).fetchall()
        link_rows = conn.execute(
            """SELECT l.source_id, l.target_id, l.relation_type, l.status, l.reason
               FROM links l
               JOIN board_cards a ON a.card_id = l.source_id AND a.board_id = ?
               JOIN board_cards b ON b.card_id = l.target_id AND b.board_id = ?""",
            (board_id, board_id),
        ).fetchall()
        links = [
            {
                "source_id": r["source_id"],
                "target_id": r["target_id"],
                "card_a": r["source_id"],
                "card_b": r["target_id"],
                "relation_type": r["relation_type"],
                "status": r["status"],
                "reason": r["reason"] or "",
            }
            for r in link_rows
        ]
        groups = conn.execute(
            """SELECT id, board_id, label, x, y, w, h, color, created_at
               FROM board_groups WHERE board_id = ? ORDER BY created_at""",
            (board_id,),
        ).fetchall()
        notes = conn.execute(
            """SELECT id, board_id, text, x, y, w, h, color, created_at
               FROM board_notes WHERE board_id = ? ORDER BY created_at""",
            (board_id,),
        ).fetchall()
        question = _question_row(conn, board_id)
        elsewhere = _elsewhere(conn, board_id)
        # 這塊白板畫布上的子問題節點（不含已封存）；item_count＝卡片＋文獻＋靈感筆記
        questions = conn.execute(
            _QUESTION_NODE_SELECT + " WHERE bq.parent_board_id = ? AND bq.archived_at IS NULL ORDER BY bq.created_at",
            (board_id,),
        ).fetchall()
        sketch_nodes = conn.execute(
            """SELECT id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at
               FROM board_sketch_nodes WHERE board_id = ? ORDER BY created_at, rowid""",
            (board_id,),
        ).fetchall()
        sketch_edges = conn.execute(
            """SELECT id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at
               FROM board_sketch_edges WHERE board_id = ? ORDER BY created_at, rowid""",
            (board_id,),
        ).fetchall()
        return {
            "id": board["id"],
            "name": board["name"],
            "kind": board["kind"] or "board",
            "mindmap_title": board["mindmap_title"] or "",
            "question": _question_info(question),
            "questions": [dict(r) for r in questions],
            "cards": [{**dict(r), "elsewhere": _card_elsewhere(elsewhere, r["card_id"])} for r in cards],
            "links": links,
            "groups": [dict(g) for g in groups],
            "notes": [dict(n) for n in notes],
            "images": [
                dict(r)
                for r in conn.execute(BOARD_IMAGES_SELECT + " WHERE board_id = ? ORDER BY created_at, rowid", (board_id,))
            ],
            "image_links": [dict(r) for r in conn.execute(BOARD_IMAGE_LINKS_SELECT, (board_id,))],
            "literatures": [
                dict(r) for r in conn.execute(BOARD_LITERATURE_SELECT + " ORDER BY bl.rowid", (board_id,)).fetchall()
            ],
            "sketch_nodes": [dict(r) for r in sketch_nodes],
            "sketch_edges": [dict(r) for r in sketch_edges],
        }


@router.get("/boards/{board_id}/question-page")
def get_question_page(board_id: str, request: Request):
    """問題導航器的「一頁」：目前這塊白板（一般白板或問題）＋它的直接子問題＋由上而下的祖先路徑。 只讀、很輕：不載入卡片內容，只有各類數量。已封存的子問題不列。"""
    with session(request, write=False) as conn:
        board = _board(conn, board_id)
        me = conn.execute(_QUESTION_NODE_SELECT + " WHERE bq.board_id = ?", (board_id,)).fetchone()
        if me is not None:
            self_node = dict(me)
        else:  # 一般白板：沒有問題列，只有名稱與擺放數量
            n = _board_contents(conn, board_id)
            self_node = {
                "board_id": board["id"],
                "name": board["name"],
                "kind": None,
                "status": None,
                "reason": None,
                "x": None,
                "y": None,
                "w": None,
                "h": None,
                "child_count": conn.execute(
                    "SELECT COUNT(*) FROM board_questions WHERE parent_board_id = ? AND archived_at IS NULL", (board_id,)
                ).fetchone()[0],
                "card_count": n["cards"],
                "literature_count": n["literatures"],
                "note_count": n["notes"],
                "item_count": n["cards"] + n["literatures"] + n["notes"],
            }
        qrow = _question_row(conn, board_id)
        children = conn.execute(
            _QUESTION_NODE_SELECT + " WHERE bq.parent_board_id = ? AND bq.archived_at IS NULL ORDER BY bq.created_at, bq.rowid",
            (board_id,),
        ).fetchall()
        return {
            "self": self_node,
            "children": [dict(r) for r in children],
            "path": _ancestors(conn, board_id),
            "archived": qrow is not None and qrow["archived_at"] is not None,
        }

@router.post("/boards/{board_id}/questions", status_code=201)
def create_board_question(board_id: str, payload: BoardQuestionCreate, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        _board(conn, board_id)
        parent_q = _question_row(conn, board_id)
        if parent_q is not None and parent_q["archived_at"] is not None:
            raise AppError(ErrorCode.INVALID_STATE, "已封存的問題不能再拆出新問題", {"board_id": board_id})
        qid, now = new_id(), utc_now()
        conn.execute(
            "INSERT INTO boards (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (qid, payload.name, now, now),
        )
        conn.execute(
            """INSERT INTO board_questions (board_id, parent_board_id, kind, status, reason, x, y, w, h, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                qid,
                board_id,
                payload.kind.value,
                QuestionStatus.OPEN.value,
                payload.reason,
                payload.x,
                payload.y,
                payload.w,
                payload.h,
                now,
            ),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        record_threshold_event(
            conn,
            ActivityEventType.QUESTION_CREATED,
            "board",
            qid,
            "",
            payload.name,
            threshold=QUESTION_TITLE_THRESHOLD,
            origin=act.origin,
            device_id=act.device_id,
            occurred_at=now,
            meta={"title": payload.name},
        )
        return {"id": qid, "name": payload.name, "card_count": 0, "question": _question_info(_question_row(conn, qid))}


@router.patch("/boards/{board_id}/question")
def patch_board_question(board_id: str, payload: BoardQuestionPatch, request: Request):
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        board_row = _board(conn, board_id)
        row = _question_row(conn, board_id)
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "這塊白板不是問題白板", {"board_id": board_id})
        if row["archived_at"] is not None:
            raise AppError(ErrorCode.INVALID_STATE, "已封存的問題不能修改", {"board_id": board_id})
        kind = payload.kind.value if payload.kind is not None else row["question_kind"]
        status = payload.status.value if payload.status is not None else row["status"]
        reason = payload.reason if payload.reason is not None else row["reason"]
        x = payload.x if payload.x is not None else row["x"]
        y = payload.y if payload.y is not None else row["y"]
        w = payload.w if payload.w is not None else row["w"]
        h = payload.h if payload.h is not None else row["h"]
        conn.execute(
            "UPDATE board_questions SET kind = ?, status = ?, reason = ?, x = ?, y = ?, w = ?, h = ? WHERE board_id = ?",
            (kind, status, reason, x, y, w, h, board_id),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), row["parent_board_id"]))
        if row["status"] == QuestionStatus.OPEN.value and status == QuestionStatus.SPLITTING.value:
            record_event(
                conn,
                ActivityEventType.QUESTION_SPLITTING,
                "board",
                board_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": board_row["name"]},
            )
        if row["status"] != QuestionStatus.CONCLUDED.value and status == QuestionStatus.CONCLUDED.value:
            record_event(
                conn,
                ActivityEventType.QUESTION_CONCLUDED,
                "board",
                board_id,
                origin=act.origin,
                device_id=act.device_id,
                meta={"title": board_row["name"]},
            )
        return _question_info(_question_row(conn, board_id))


# 移動問題白板（連同子孫）到另一塊白板底下：只改 board_questions 的母白板與母畫布座標，卡片歸屬、關聯、子孫結構都不動。
# 已經在目標底下＝不動作、回成功（moved=False），重送安全。不含「移到最上層」。
# @depends-on api.ts::moveBoardQuestion / QuestionNavigator.tsx（樹狀圖拖曳）/ db.py::BOARD_QUESTIONS_DDL（非封存問題必有母白板）
@router.post("/boards/{board_id}/question/move")
def move_board_question(board_id: str, payload: BoardQuestionMove, request: Request):
    new_parent_id = payload.new_parent_board_id
    with session(request, write=True) as conn:
        _board(conn, board_id)
        row = _question_row(conn, board_id)
        if row is not None and row["archived_at"] is not None:
            raise AppError(ErrorCode.INVALID_STATE, "已封存的問題不能移動", {"board_id": board_id})

        if new_parent_id is None:
            if row is None:
                return {"moved": False, "board_id": board_id, "parent_board_id": None, "x": None, "y": None}
            old_parent_id = row["parent_board_id"]
            conn.execute("DELETE FROM board_questions WHERE board_id = ?", (board_id,))
            now = utc_now()
            for pid in {old_parent_id, board_id}:
                if pid is not None:
                    conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, pid))
            return {"moved": True, "board_id": board_id, "parent_board_id": None, "x": None, "y": None}

        _board(conn, new_parent_id)
        target = _question_row(conn, new_parent_id)
        if target is not None and target["archived_at"] is not None:
            raise AppError(ErrorCode.INVALID_STATE, "不能移到已封存的問題底下", {"board_id": new_parent_id})
        if new_parent_id == board_id or any(d["id"] == new_parent_id for d in _descendants(conn, board_id)):
            raise AppError(
                ErrorCode.CYCLE_DETECTED,
                "不能移到自己或自己的後代底下",
                {"board_id": board_id, "new_parent_board_id": new_parent_id},
            )

        old_parent_id = row["parent_board_id"] if row is not None else None
        if old_parent_id == new_parent_id:
            return {"moved": False, "board_id": board_id, "parent_board_id": new_parent_id, "x": row["x"], "y": row["y"]}

        last = conn.execute(
            "SELECT x, y, w FROM board_questions WHERE parent_board_id = ? AND archived_at IS NULL "
            "ORDER BY x + w DESC, created_at, rowid LIMIT 1",
            (new_parent_id,),
        ).fetchone()
        x, y = (last["x"] + last["w"] + QUESTION_NEW_GAP, last["y"]) if last else (QUESTION_FIRST_POS, QUESTION_FIRST_POS)
        now = utc_now()
        if row is None:
            conn.execute(
                """INSERT INTO board_questions (board_id, parent_board_id, kind, status, reason, x, y, w, h, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    board_id,
                    new_parent_id,
                    QuestionKind.QUESTION.value,
                    QuestionStatus.OPEN.value,
                    "",
                    x,
                    y,
                    260.0,
                    120.0,
                    now,
                ),
            )
        else:
            conn.execute(
                "UPDATE board_questions SET parent_board_id = ?, x = ?, y = ? WHERE board_id = ?",
                (new_parent_id, x, y, board_id),
            )
        for pid in {old_parent_id, new_parent_id, board_id}:
            if pid is not None:
                conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, pid))
        return {"moved": True, "board_id": board_id, "parent_board_id": new_parent_id, "x": x, "y": y}


@router.get("/questions/archived")
def list_archived_questions(request: Request):
    """已封存的問題（只列封存根節點；它的後代在 descendant_count 裡）。"""
    with session(request, write=False) as conn:
        roots = conn.execute(
            f"""SELECT b.id, b.name, {_QUESTION_COLUMNS}
                FROM board_questions bq JOIN boards b ON b.id = bq.board_id
                WHERE bq.archived_at IS NOT NULL AND bq.parent_board_id IS NULL
                ORDER BY bq.archived_at DESC"""
        ).fetchall()
        return {
            "questions": [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "question": _question_info(r),
                    "contents": _board_contents(conn, r["id"]),
                    "descendant_count": len(_descendants(conn, r["id"])),
                }
                for r in roots
            ]
        }


# 問題白板之間的人工關聯：獨立於 parent_board_id 的多對多層，不影響 get_question_page 的契約。
# 兩端可以是任何白板（含沒有問題列的一般白板、最上層母白板），但已封存的問題不能建立新關聯；已建立的關聯不因封存而消失，刪除則永遠允許（才能清掉過時的連結）。
# @depends-on db.py::QUESTION_RELATIONS_DDL（對稱類型 board_a < board_b、有方向類型 supports／extends 都由 CHECK 把關）
# @depends-on types.ts::QuestionRelation / QuestionNavigator.tsx（「相關」列）
# @depends-on cards.py::sync_export／sync_overwrite、schemas.SyncQuestionRelationItem（備份帶關聯；舊封包沒有此欄時覆蓋沿用本機的並回報 relations_pruned）
@router.get("/boards/{board_id}/relations")
def list_question_relations(board_id: str, request: Request):
    with session(request, write=False) as conn:
        _board(conn, board_id)
        rows = conn.execute(
            """SELECT r.id, r.board_a, r.relation_type, b.id AS other_id, b.name AS other_name, bq.archived_at
               FROM question_relations r
               JOIN boards b ON b.id = CASE WHEN r.board_a = ? THEN r.board_b ELSE r.board_a END
               LEFT JOIN board_questions bq ON bq.board_id = b.id
               WHERE r.board_a = ? OR r.board_b = ?
               ORDER BY r.created_at, r.id""",
            (board_id, board_id, board_id),
        ).fetchall()
        return {
            "relations": [
                {
                    "id": r["id"],
                    "other_board_id": r["other_id"],
                    "other_name": r["other_name"],
                    "relation_type": r["relation_type"],
                    "direction": (
                        ("outgoing" if r["board_a"] == board_id else "incoming")
                        if QuestionRelationType(r["relation_type"]) in QUESTION_DIRECTED_TYPES
                        else "symmetric"
                    ),
                    "archived": r["archived_at"] is not None,
                }
                for r in rows
            ]
        }


def _put_question_relation(conn, source_id, target_id, relation_type, act: Optional[ActivityContext] = None):
    """寫入一筆關聯，回傳 (id, existed)。單筆與批次共用這一個判定；任何拒絕都丟 AppError，由呼叫端的交易整批回滾。"""
    if source_id == target_id:
        raise AppError(ErrorCode.VALIDATION_ERROR, "問題不能和自己建立關聯", {"board_id": source_id})
    a, b = source_id, target_id
    # 對稱類型固定 a < b（與 DDL CHECK 同一個比較；id 是 ASCII uuid，Python 與 SQLite 的字串順序一致）
    if relation_type not in QUESTION_DIRECTED_TYPES and a > b:
        a, b = b, a
    for bid in (a, b):
        _board(conn, bid)
        q = _question_row(conn, bid)  # 一般白板沒有問題列（q 為 None），可以參與
        if q is not None and q["archived_at"] is not None:
            raise AppError(ErrorCode.INVALID_STATE, "已封存的問題不能建立新的關聯", {"board_id": bid})
    row = conn.execute(
        "SELECT id FROM question_relations WHERE board_a = ? AND board_b = ? AND relation_type = ?",
        (a, b, relation_type.value),
    ).fetchone()
    if row is not None:
        return row["id"], True
    rid = new_id()
    conn.execute(
        "INSERT INTO question_relations (id, board_a, board_b, relation_type, created_at) VALUES (?, ?, ?, ?, ?)",
        (rid, a, b, relation_type.value, utc_now()),
    )
    ctx = act or ActivityContext()
    record_event(
        conn,
        ActivityEventType.QUESTION_RELATION_CREATED,
        "question_relation",
        make_entity_key(a, b, relation_type.value),
        origin=ctx.origin,
        device_id=ctx.device_id,
        meta={"relation_type": relation_type.value},
    )
    return rid, False


# 全部關聯（唯讀）：樹狀圖的節點標記與概念圖譜的白板網絡一次取用。已封存白板的關聯也在內，前端以 boards 清單過濾。
# @depends-on types.ts::QuestionRelationEdge / QuestionNavigator.tsx（樹狀圖標記）
@router.get("/question-relations")
def list_all_question_relations(request: Request):
    with session(request, write=False) as conn:
        rows = conn.execute(
            "SELECT id, board_a, board_b, relation_type FROM question_relations ORDER BY created_at, id"
        ).fetchall()
        return {"relations": [dict(r) for r in rows]}


@router.post("/question-relations/batch")
def create_question_relations_batch(payload: QuestionRelationBatchCreate, request: Request):
    """星狀批次建立：單一交易，全成功或全回滾（任何一個目標被拒絕就一筆都不寫）。已存在的回報 existed，重送安全。"""
    act = parse_activity_context(request)
    targets = list(dict.fromkeys(payload.target_board_ids))  # 去重並保留順序
    with session(request, write=True) as conn:
        results = []
        for tid in targets:
            rid, existed = _put_question_relation(conn, payload.source_board_id, tid, payload.relation_type, act)
            results.append({"target_board_id": tid, "id": rid, "existed": existed})
        return {"results": results}


@router.post("/question-relations")
def create_question_relation(payload: QuestionRelationCreate, request: Request):
    """重送同一組得到 existed: True（不重複建立）。回 200 而非 201：新建與已存在共用同一個狀態碼，由 existed 區分。"""
    act = parse_activity_context(request)
    with session(request, write=True) as conn:
        rid, existed = _put_question_relation(
            conn, payload.source_board_id, payload.target_board_id, payload.relation_type, act
        )
        return {"id": rid, "existed": existed}


@router.delete("/question-relations/{relation_id}")
def delete_question_relation(relation_id: str, request: Request):
    with session(request, write=True) as conn:
        cur = conn.execute("DELETE FROM question_relations WHERE id = ?", (relation_id,))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "這筆關聯不存在", {"relation_id": relation_id})
        return {"deleted": True}


@router.post("/boards/{board_id}/cards", status_code=201)
def add_card_to_board(board_id: str, payload: BoardCardAdd, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        if conn.execute("SELECT 1 FROM cards WHERE id = ?", (payload.card_id,)).fetchone() is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不存在", {"card_id": payload.card_id})
        if conn.execute(
            "SELECT 1 FROM board_cards WHERE board_id = ? AND card_id = ?", (board_id, payload.card_id)
        ).fetchone():
            raise AppError(ErrorCode.CARD_ALREADY_ON_BOARD, "這張卡片已經在這塊白板上", {"card_id": payload.card_id})
        w = payload.w if payload.w is not None else DEFAULT_CARD_WIDTH
        conn.execute(
            "INSERT INTO board_cards (board_id, card_id, x, y, w, h, z) VALUES (?, ?, ?, ?, ?, ?, 0)",
            (board_id, payload.card_id, payload.x, payload.y, w, payload.h),
        )
        clear_tombstone(conn, "board_card", f"{board_id}|{payload.card_id}")
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {
            "card_id": payload.card_id,
            "x": payload.x,
            "y": payload.y,
            "w": w,
            "h": payload.h,
            "z": 0,
            "elsewhere": _card_elsewhere(_elsewhere(conn, board_id, payload.card_id), payload.card_id),
        }


@router.patch("/boards/{board_id}/cards")
def patch_board_cards(board_id: str, payload: BoardCardsPatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        for item in payload.items:
            # 原因：COALESCE(?, h) 把 NULL 當成「不變更」，前端明確傳 h:null（回自動高度）會被吞掉。
            # 比照 schemas.TagPatch 的慣例，用 model_fields_set 區分「有傳 h（含 null）」與「沒傳 h」；
            # 沒傳時行為與過去完全相同（拖曳、排版只送 x/y 不會洗掉尺寸）。
            set_h = "h" in item.model_fields_set
            cur = conn.execute(
                "UPDATE board_cards SET x = ?, y = ?, w = COALESCE(?, w), "
                "h = CASE WHEN ? THEN ? ELSE h END "
                "WHERE board_id = ? AND card_id = ?",
                (item.x, item.y, item.w, 1 if set_h else 0, item.h, board_id, item.card_id),
            )
            if cur.rowcount == 0:  # 任何一張不在白板上，整批回滾，不做部分更新
                raise AppError(ErrorCode.NOT_FOUND, "卡片不在這塊白板上", {"card_id": item.card_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"updated": len(payload.items)}


@router.delete("/boards/{board_id}/cards/{card_id}")
def remove_card_from_board(board_id: str, card_id: str, request: Request):
    with session(request, write=True) as conn:
        board = _writable_board(conn, board_id)
        c_row = conn.execute("SELECT title FROM cards WHERE id = ?", (card_id,)).fetchone()
        cur = conn.execute("DELETE FROM board_cards WHERE board_id = ? AND card_id = ?", (board_id, card_id))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不在這塊白板上", {"card_id": card_id})
        label = f"{board['name']} / {(c_row['title'] if c_row else '') or card_id[:8]}"
        record_tombstone(conn, "board_card", f"{board_id}|{card_id}", label)
        return {"removed": True}


@router.post("/boards/{board_id}/groups", status_code=201)
def create_board_group(board_id: str, payload: BoardGroupCreate, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        gid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO board_groups (id, board_id, label, x, y, w, h, color, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (gid, board_id, payload.label.strip(), payload.x, payload.y, payload.w, payload.h, payload.color, now),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        row = conn.execute("SELECT * FROM board_groups WHERE id = ?", (gid,)).fetchone()
        return dict(row)


@router.patch("/boards/{board_id}/groups/{group_id}")
def patch_board_group(board_id: str, group_id: str, payload: BoardGroupPatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT * FROM board_groups WHERE id = ? AND board_id = ?", (group_id, board_id)
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "分組框不存在", {"group_id": group_id})
        label = payload.label.strip() if payload.label is not None else row["label"]
        x = payload.x if payload.x is not None else row["x"]
        y = payload.y if payload.y is not None else row["y"]
        w = payload.w if payload.w is not None else row["w"]
        h = payload.h if payload.h is not None else row["h"]
        color = payload.color if payload.color is not None else row["color"]
        conn.execute(
            "UPDATE board_groups SET label = ?, x = ?, y = ?, w = ?, h = ?, color = ? WHERE id = ?",
            (label, x, y, w, h, color, group_id),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        updated = conn.execute("SELECT * FROM board_groups WHERE id = ?", (group_id,)).fetchone()
        return dict(updated)


@router.delete("/boards/{board_id}/groups/{group_id}")
def delete_board_group(board_id: str, group_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute("DELETE FROM board_groups WHERE id = ? AND board_id = ?", (group_id, board_id))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "分組框不存在", {"group_id": group_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"deleted": True}


@router.post("/boards/{board_id}/notes", status_code=201)
def create_board_note(board_id: str, payload: BoardNoteCreate, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        nid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO board_notes (id, board_id, text, x, y, w, h, color, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (nid, board_id, payload.text, payload.x, payload.y, payload.w, payload.h, payload.color, now),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        row = conn.execute("SELECT * FROM board_notes WHERE id = ?", (nid,)).fetchone()
        return dict(row)


@router.patch("/boards/{board_id}/notes/{note_id}")
def patch_board_note(board_id: str, note_id: str, payload: BoardNotePatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT * FROM board_notes WHERE id = ? AND board_id = ?", (note_id, board_id)
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "便利貼不存在", {"note_id": note_id})
        text = payload.text if payload.text is not None else row["text"]
        x = payload.x if payload.x is not None else row["x"]
        y = payload.y if payload.y is not None else row["y"]
        w = payload.w if payload.w is not None else row["w"]
        h = payload.h if payload.h is not None else row["h"]
        color = payload.color if payload.color is not None else row["color"]
        conn.execute(
            "UPDATE board_notes SET text = ?, x = ?, y = ?, w = ?, h = ?, color = ? WHERE id = ?",
            (text, x, y, w, h, color, note_id),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        updated = conn.execute("SELECT * FROM board_notes WHERE id = ?", (note_id,)).fetchone()
        return dict(updated)


@router.delete("/boards/{board_id}/notes/{note_id}")
def delete_board_note(board_id: str, note_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute("DELETE FROM board_notes WHERE id = ? AND board_id = ?", (note_id, board_id))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "便利貼不存在", {"note_id": note_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"deleted": True}


@router.post("/boards/{board_id}/literatures", status_code=201)
def add_literature_to_board(board_id: str, payload: BoardLiteratureAdd, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        if conn.execute("SELECT 1 FROM literature WHERE id = ?", (payload.literature_id,)).fetchone() is None:
            raise AppError(ErrorCode.NOT_FOUND, "文獻不存在", {"literature_id": payload.literature_id})
        if conn.execute(
            "SELECT 1 FROM board_literatures WHERE board_id = ? AND literature_id = ?",
            (board_id, payload.literature_id),
        ).fetchone():
            # 同一份文獻在同一塊白板只能放 1 次（已拍板）；errors.py 沒有專用錯誤碼，沿用 VALIDATION_ERROR
            raise AppError(ErrorCode.VALIDATION_ERROR, "這份文獻已經在這塊白板上", {"literature_id": payload.literature_id})
        w = payload.w if payload.w is not None else DEFAULT_CARD_WIDTH
        conn.execute(
            "INSERT INTO board_literatures (board_id, literature_id, x, y, w, h, z) VALUES (?, ?, ?, ?, ?, ?, 0)",
            (board_id, payload.literature_id, payload.x, payload.y, w, payload.h),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return dict(
            conn.execute(BOARD_LITERATURE_SELECT + " AND bl.literature_id = ?", (board_id, payload.literature_id)).fetchone()
        )


@router.patch("/boards/{board_id}/literatures/{literature_id}")
def patch_board_literature(board_id: str, literature_id: str, payload: BoardLiteraturePatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute(
            "UPDATE board_literatures SET x = COALESCE(?, x), y = COALESCE(?, y), w = COALESCE(?, w), h = COALESCE(?, h) "
            "WHERE board_id = ? AND literature_id = ?",
            (payload.x, payload.y, payload.w, payload.h, board_id, literature_id),
        )
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "這份文獻不在這塊白板上", {"literature_id": literature_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return dict(conn.execute(BOARD_LITERATURE_SELECT + " AND bl.literature_id = ?", (board_id, literature_id)).fetchone())


@router.delete("/boards/{board_id}/literatures/{literature_id}")
def remove_literature_from_board(board_id: str, literature_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute(
            "DELETE FROM board_literatures WHERE board_id = ? AND literature_id = ?", (board_id, literature_id)
        )
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "這份文獻不在這塊白板上", {"literature_id": literature_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"removed": True}  # 只移除白板上的節點，文獻本身不動


@router.post("/boards/{board_id}/images", status_code=201)
def create_board_image(board_id: str, payload: BoardImageCreate, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        # media_id 沒有外鍵，在這裡驗證：圖檔必須存在於媒體庫且是圖片，不留下指向不存在或影片檔的圖片
        media_row = conn.execute("SELECT kind FROM media WHERE id = ?", (payload.media_id,)).fetchone()
        if media_row is None:
            raise AppError(ErrorCode.NOT_FOUND, "圖檔不存在於媒體庫", {"media_id": payload.media_id})
        if media_row["kind"] != "image":
            raise AppError(ErrorCode.VALIDATION_ERROR, "只能放圖片，不能放影片", {"media_id": payload.media_id})
        iid, now = new_id(), utc_now()
        conn.execute(
            "INSERT INTO board_images (id, board_id, media_id, x, y, w, h, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (iid, board_id, payload.media_id, payload.x, payload.y, payload.w, payload.h, now),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return dict(conn.execute(BOARD_IMAGES_SELECT + " WHERE id = ?", (iid,)).fetchone())


@router.patch("/boards/{board_id}/images/{image_id}")
def patch_board_image(board_id: str, image_id: str, payload: BoardImagePatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(BOARD_IMAGES_SELECT + " WHERE id = ? AND board_id = ?", (image_id, board_id)).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "圖片不存在", {"image_id": image_id})
        vals = [getattr(payload, k) if getattr(payload, k) is not None else row[k] for k in _IMAGE_GEOMETRY]
        conn.execute(
            "UPDATE board_images SET " + ", ".join(f"{k} = ?" for k in _IMAGE_GEOMETRY) + " WHERE id = ?",
            (*vals, image_id),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return dict(conn.execute(BOARD_IMAGES_SELECT + " WHERE id = ?", (image_id,)).fetchone())


@router.delete("/boards/{board_id}/images/{image_id}")
def delete_board_image(board_id: str, image_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute("DELETE FROM board_images WHERE id = ? AND board_id = ?", (image_id, board_id))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "圖片不存在", {"image_id": image_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"deleted": True}  # 只刪擺放；圖檔留在媒體庫，沒有其他擺放引用時才會被清理媒體回收


# 圖片與卡片的視覺連線：兩端都必須在這塊白板上；重送回 existed，不重複建立
@router.put("/boards/{board_id}/image-links")
def put_board_image_link(board_id: str, payload: BoardImageLinkPut, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        if conn.execute(
            "SELECT 1 FROM board_images WHERE id = ? AND board_id = ?", (payload.image_id, board_id)
        ).fetchone() is None:
            raise AppError(ErrorCode.NOT_FOUND, "圖片不在這塊白板上", {"image_id": payload.image_id})
        if conn.execute(
            "SELECT 1 FROM board_cards WHERE board_id = ? AND card_id = ?", (board_id, payload.card_id)
        ).fetchone() is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不在這塊白板上", {"card_id": payload.card_id})
        if conn.execute(
            "SELECT 1 FROM board_image_links WHERE image_id = ? AND card_id = ?", (payload.image_id, payload.card_id)
        ).fetchone():
            return {"existed": True}
        now = utc_now()
        conn.execute(
            "INSERT INTO board_image_links (image_id, card_id, created_at) VALUES (?, ?, ?)",
            (payload.image_id, payload.card_id, now),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return {"existed": False}


@router.delete("/boards/{board_id}/image-links/{image_id}/{card_id}")
def delete_board_image_link(board_id: str, image_id: str, card_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute(
            "DELETE FROM board_image_links WHERE image_id = ? AND card_id = ? "
            "AND image_id IN (SELECT id FROM board_images WHERE board_id = ?)",
            (image_id, card_id, board_id),
        )
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "這條圖片連線不存在", {"image_id": image_id, "card_id": card_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"deleted": True}


# ============================================================
# 頭腦風暴分支格與視覺連線（獨立於 board_notes 與語意 links）
# ============================================================
def _assert_sketch_endpoint(conn, board_id: str, kind: str, eid: str) -> None:
    if kind == SketchEndpointKind.SKETCH.value:
        ok = conn.execute(
            "SELECT 1 FROM board_sketch_nodes WHERE id = ? AND board_id = ?", (eid, board_id)
        ).fetchone()
        if ok is None:
            raise AppError(ErrorCode.NOT_FOUND, "分支格或匯流點不在此白板上", {"id": eid})
    elif kind == SketchEndpointKind.CARD.value:
        ok = conn.execute(
            "SELECT 1 FROM board_cards WHERE board_id = ? AND card_id = ?", (board_id, eid)
        ).fetchone()
        if ok is None:
            raise AppError(ErrorCode.NOT_FOUND, "卡片不在此白板上", {"card_id": eid})
    elif kind == SketchEndpointKind.GROUP.value:
        ok = conn.execute(
            "SELECT 1 FROM board_groups WHERE id = ? AND board_id = ?", (eid, board_id)
        ).fetchone()
        if ok is None:
            raise AppError(ErrorCode.NOT_FOUND, "分組框不在此白板上", {"group_id": eid})
    else:
        raise AppError(ErrorCode.VALIDATION_ERROR, "無效的連線端點類型", {"kind": kind})


@router.post("/boards/{board_id}/sketch-nodes", status_code=201)
def create_board_sketch_node(board_id: str, payload: BoardSketchNodeCreate, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        nid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO board_sketch_nodes
               (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                nid,
                board_id,
                payload.text,
                payload.role.value,
                payload.style.value,
                payload.color,
                payload.done,
                payload.x,
                payload.y,
                payload.w,
                payload.h,
                now,
                now,
            ),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        row = conn.execute("SELECT * FROM board_sketch_nodes WHERE id = ?", (nid,)).fetchone()
        return dict(row)


@router.patch("/boards/{board_id}/sketch-nodes")
def patch_board_sketch_nodes(board_id: str, payload: BoardSketchNodesPatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        now = utc_now()
        for item in payload.items:
            cur = conn.execute(
                """UPDATE board_sketch_nodes
                   SET x = ?, y = ?, w = COALESCE(?, w), h = COALESCE(?, h), updated_at = ?
                   WHERE id = ? AND board_id = ?""",
                (item.x, item.y, item.w, item.h, now, item.id, board_id),
            )
            if cur.rowcount == 0:
                raise AppError(ErrorCode.NOT_FOUND, "分支格不存在", {"node_id": item.id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return {"updated": len(payload.items)}


@router.patch("/boards/{board_id}/sketch-nodes/{node_id}")
def patch_board_sketch_node(board_id: str, node_id: str, payload: BoardSketchNodePatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT * FROM board_sketch_nodes WHERE id = ? AND board_id = ?", (node_id, board_id)
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "分支格不存在", {"node_id": node_id})
        now = utc_now()
        conn.execute(
            """UPDATE board_sketch_nodes
               SET text = ?, role = ?, style = ?, color = ?, done = ?,
                   x = ?, y = ?, w = ?, h = ?, updated_at = ?
               WHERE id = ?""",
            (
                payload.text if payload.text is not None else row["text"],
                payload.role.value if payload.role is not None else row["role"],
                payload.style.value if payload.style is not None else row["style"],
                payload.color if payload.color is not None else row["color"],
                payload.done if payload.done is not None else row["done"],
                payload.x if payload.x is not None else row["x"],
                payload.y if payload.y is not None else row["y"],
                payload.w if payload.w is not None else row["w"],
                payload.h if payload.h is not None else row["h"],
                now,
                node_id,
            ),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        updated = conn.execute("SELECT * FROM board_sketch_nodes WHERE id = ?", (node_id,)).fetchone()
        return dict(updated)


@router.delete("/boards/{board_id}/sketch-nodes/{node_id}")
def delete_board_sketch_node(board_id: str, node_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute("DELETE FROM board_sketch_nodes WHERE id = ? AND board_id = ?", (node_id, board_id))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "分支格不存在", {"node_id": node_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"deleted": True}


@router.post("/boards/{board_id}/sketch-edges", status_code=201)
def create_board_sketch_edge(board_id: str, payload: BoardSketchEdgeCreate, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        sk = payload.source_kind.value
        tk = payload.target_kind.value
        _assert_sketch_endpoint(conn, board_id, sk, payload.source_id)
        _assert_sketch_endpoint(conn, board_id, tk, payload.target_id)
        existing = conn.execute(
            """SELECT * FROM board_sketch_edges
               WHERE board_id = ?
                 AND ((source_kind = ? AND source_id = ? AND target_kind = ? AND target_id = ?)
                   OR (source_kind = ? AND source_id = ? AND target_kind = ? AND target_id = ?))
               LIMIT 1""",
            (board_id, sk, payload.source_id, tk, payload.target_id, tk, payload.target_id, sk, payload.source_id),
        ).fetchone()
        if existing is not None:
            return dict(existing)
        eid, now = new_id(), utc_now()
        conn.execute(
            """INSERT INTO board_sketch_edges
               (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (eid, board_id, sk, payload.source_id, tk, payload.target_id, payload.line_style.value, payload.label, now, now),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        row = conn.execute("SELECT * FROM board_sketch_edges WHERE id = ?", (eid,)).fetchone()
        return dict(row)


@router.patch("/boards/{board_id}/sketch-edges/{edge_id}")
def patch_board_sketch_edge(board_id: str, edge_id: str, payload: BoardSketchEdgePatch, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        row = conn.execute(
            "SELECT * FROM board_sketch_edges WHERE id = ? AND board_id = ?", (edge_id, board_id)
        ).fetchone()
        if row is None:
            raise AppError(ErrorCode.NOT_FOUND, "視覺連線不存在", {"edge_id": edge_id})
        sk = payload.source_kind.value if payload.source_kind is not None else row["source_kind"]
        sid = payload.source_id if payload.source_id is not None else row["source_id"]
        tk = payload.target_kind.value if payload.target_kind is not None else row["target_kind"]
        tid = payload.target_id if payload.target_id is not None else row["target_id"]
        if sk != SketchEndpointKind.SKETCH.value and tk != SketchEndpointKind.SKETCH.value:
            raise AppError(ErrorCode.VALIDATION_ERROR, "視覺連線至少一端必須是分支格或匯流點")
        if sk == tk and sid == tid:
            raise AppError(ErrorCode.VALIDATION_ERROR, "視覺連線不可連回自己")
        _assert_sketch_endpoint(conn, board_id, sk, sid)
        _assert_sketch_endpoint(conn, board_id, tk, tid)
        now = utc_now()
        conn.execute(
            """UPDATE board_sketch_edges
               SET source_kind = ?, source_id = ?, target_kind = ?, target_id = ?,
                   line_style = ?, label = ?, updated_at = ?
               WHERE id = ?""",
            (
                sk,
                sid,
                tk,
                tid,
                payload.line_style.value if payload.line_style is not None else row["line_style"],
                payload.label if payload.label is not None else row["label"],
                now,
                edge_id,
            ),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        updated = conn.execute("SELECT * FROM board_sketch_edges WHERE id = ?", (edge_id,)).fetchone()
        return dict(updated)


@router.delete("/boards/{board_id}/sketch-edges/{edge_id}")
def delete_board_sketch_edge(board_id: str, edge_id: str, request: Request):
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        cur = conn.execute("DELETE FROM board_sketch_edges WHERE id = ? AND board_id = ?", (edge_id, board_id))
        if cur.rowcount == 0:
            raise AppError(ErrorCode.NOT_FOUND, "視覺連線不存在", {"edge_id": edge_id})
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (utc_now(), board_id))
        return {"deleted": True}


@router.post("/boards/{board_id}/sketch-edges/{edge_id}/branch", status_code=201)
def branch_board_sketch_edge(board_id: str, edge_id: str, payload: BoardSketchEdgeBranch, request: Request):
    """方案 1A：在既有線段上插入極小匯流點 J，原子拆分 A--B 為 A--J--B 並長出旁支 J--C。"""
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        orig = conn.execute(
            "SELECT * FROM board_sketch_edges WHERE id = ? AND board_id = ?", (edge_id, board_id)
        ).fetchone()
        if orig is None:
            raise AppError(ErrorCode.NOT_FOUND, "視覺連線不存在", {"edge_id": edge_id})
        now = utc_now()
        jid = new_id()
        cid = new_id()
        e_jb_id = new_id()
        e_jc_id = new_id()
        j_half = SKETCH_JUNCTION_SIZE / 2.0
        line_style = payload.line_style.value if payload.line_style is not None else orig["line_style"]

        conn.execute(
            """INSERT INTO board_sketch_nodes
               (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
               VALUES (?, ?, '', ?, 'minimal', ?, 0, ?, ?, ?, ?, ?, ?)""",
            (
                jid,
                board_id,
                SketchNodeRole.JUNCTION.value,
                payload.color,
                payload.jx - j_half,
                payload.jy - j_half,
                SKETCH_JUNCTION_SIZE,
                SKETCH_JUNCTION_SIZE,
                now,
                now,
            ),
        )
        conn.execute(
            """INSERT INTO board_sketch_nodes
               (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)""",
            (
                cid,
                board_id,
                payload.text,
                payload.role.value,
                payload.style.value,
                payload.color,
                payload.cx,
                payload.cy,
                payload.w,
                payload.h,
                now,
                now,
            ),
        )
        conn.execute(
            """UPDATE board_sketch_edges
               SET target_kind = 'sketch', target_id = ?, updated_at = ?
               WHERE id = ?""",
            (jid, now, edge_id),
        )
        conn.execute(
            """INSERT INTO board_sketch_edges
               (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
               VALUES (?, ?, 'sketch', ?, ?, ?, ?, '', ?, ?)""",
            (e_jb_id, board_id, jid, orig["target_kind"], orig["target_id"], orig["line_style"], now, now),
        )
        conn.execute(
            """INSERT INTO board_sketch_edges
               (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
               VALUES (?, ?, 'sketch', ?, 'sketch', ?, ?, '', ?, ?)""",
            (e_jc_id, board_id, jid, cid, line_style, now, now),
        )
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return {
            "junction": dict(conn.execute("SELECT * FROM board_sketch_nodes WHERE id = ?", (jid,)).fetchone()),
            "child": dict(conn.execute("SELECT * FROM board_sketch_nodes WHERE id = ?", (cid,)).fetchone()),
            "edge_updated": dict(conn.execute("SELECT * FROM board_sketch_edges WHERE id = ?", (edge_id,)).fetchone()),
            "edges_created": [
                dict(conn.execute("SELECT * FROM board_sketch_edges WHERE id = ?", (e_jb_id,)).fetchone()),
                dict(conn.execute("SELECT * FROM board_sketch_edges WHERE id = ?", (e_jc_id,)).fetchone()),
            ],
        }


@router.post("/boards/{board_id}/sketch-batch", status_code=201)
def batch_create_board_sketch(board_id: str, payload: BoardSketchBatchCreate, request: Request):
    """預設心智圖範本產生器用：單一交易建立多個分支格／匯流點與連線。"""
    with session(request, write=True) as conn:
        _writable_board(conn, board_id)
        now = utc_now()
        temp_to_real: dict[str, str] = {}
        created_nodes = []
        for n in payload.nodes:
            nid = new_id()
            temp_to_real[n.temp_id] = nid
            conn.execute(
                """INSERT INTO board_sketch_nodes
                   (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (nid, board_id, n.text, n.role.value, n.style.value, n.color, n.done, n.x, n.y, n.w, n.h, now, now),
            )
            created_nodes.append(dict(conn.execute("SELECT * FROM board_sketch_nodes WHERE id = ?", (nid,)).fetchone()))

        created_edges = []
        for e in payload.edges:
            sk = e.source_kind.value
            tk = e.target_kind.value
            sid = temp_to_real.get(e.source_id, e.source_id) if sk == SketchEndpointKind.SKETCH.value else e.source_id
            tid = temp_to_real.get(e.target_id, e.target_id) if tk == SketchEndpointKind.SKETCH.value else e.target_id
            if sk != SketchEndpointKind.SKETCH.value and tk != SketchEndpointKind.SKETCH.value:
                raise AppError(ErrorCode.VALIDATION_ERROR, "視覺連線至少一端必須是分支格或匯流點")
            if sk == tk and sid == tid:
                raise AppError(ErrorCode.VALIDATION_ERROR, "視覺連線不可連回自己")
            _assert_sketch_endpoint(conn, board_id, sk, sid)
            _assert_sketch_endpoint(conn, board_id, tk, tid)
            eid = new_id()
            conn.execute(
                """INSERT INTO board_sketch_edges
                   (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (eid, board_id, sk, sid, tk, tid, e.line_style.value, e.label, now, now),
            )
            created_edges.append(dict(conn.execute("SELECT * FROM board_sketch_edges WHERE id = ?", (eid,)).fetchone()))

        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, board_id))
        return {"nodes": created_nodes, "edges": created_edges}


@router.post("/boards/{board_id}/transfer-sketch")
def transfer_sketch(board_id: str, payload: BoardSketchTransferRequest, request: Request):
    """將自由心智圖草稿升格為正式白板，或整組平移轉入既有白板。"""
    with session(request, write=True) as conn:
        src = _writable_board(conn, board_id)
        now = utc_now()
        if payload.mode == "promote":
            conn.execute("UPDATE boards SET kind = 'board', updated_at = ? WHERE id = ?", (now, board_id))
            return {
                "transferred": True,
                "mode": "promote",
                "target_board_id": board_id,
                "moved_nodes": 0,
                "moved_edges": 0,
                "moved_groups": 0,
                "moved_notes": 0,
                "dropped_edges": 0,
                "source_deleted": False,
            }

        target_id = payload.target_board_id
        if not target_id:
            raise AppError(ErrorCode.VALIDATION_ERROR, "轉入白板時必須指定目標白板")
        if target_id == board_id:
            raise AppError(ErrorCode.VALIDATION_ERROR, "目標白板不可與來源草稿相同")
        _writable_board(conn, target_id)

        # 計算目標白板既有元素的下緣，讓草稿整組落在下方空位不互相遮蓋
        target_boxes = conn.execute(
            """SELECT x, y, COALESCE(h, 140) AS h FROM board_cards WHERE board_id = ?
               UNION ALL SELECT x, y, COALESCE(h, 210) AS h FROM board_literatures WHERE board_id = ?
               UNION ALL SELECT x, y, h FROM board_images WHERE board_id = ?
               UNION ALL SELECT x, y, h FROM board_notes WHERE board_id = ?
               UNION ALL SELECT x, y, h FROM board_groups WHERE board_id = ?
               UNION ALL SELECT x, y, h FROM board_questions WHERE parent_board_id = ? AND archived_at IS NULL
               UNION ALL SELECT x, y, h FROM board_sketch_nodes WHERE board_id = ?""",
            (target_id, target_id, target_id, target_id, target_id, target_id, target_id),
        ).fetchall()
        if target_boxes:
            anchor_x = min(r["x"] for r in target_boxes)
            anchor_y = max(r["y"] + r["h"] for r in target_boxes) + 80.0
        else:
            anchor_x, anchor_y = 100.0, 100.0

        src_boxes = conn.execute(
            """SELECT x, y FROM board_sketch_nodes WHERE board_id = ?
               UNION ALL SELECT x, y FROM board_groups WHERE board_id = ?
               UNION ALL SELECT x, y FROM board_notes WHERE board_id = ?""",
            (board_id, board_id, board_id),
        ).fetchall()
        if src_boxes:
            dx = anchor_x - min(r["x"] for r in src_boxes)
            dy = anchor_y - min(r["y"] for r in src_boxes)
        else:
            dx, dy = 0.0, 0.0

        # 搬移時一律重配新 ID 並重對應邊端點，避免日後舊 iPad 封包套用同 ID 撞主鍵 500；
        # 先讀後寫再刪來源列，避免 SQLite AFTER DELETE trigger 提前刪掉要搬移的連線。
        src_nodes = conn.execute("SELECT * FROM board_sketch_nodes WHERE board_id = ?", (board_id,)).fetchall()
        src_groups = conn.execute("SELECT * FROM board_groups WHERE board_id = ?", (board_id,)).fetchall()
        src_notes = conn.execute("SELECT * FROM board_notes WHERE board_id = ?", (board_id,)).fetchall()
        src_edges = conn.execute("SELECT * FROM board_sketch_edges WHERE board_id = ?", (board_id,)).fetchall()

        node_id_map: dict[str, str] = {}
        for sn in src_nodes:
            nid = new_id()
            node_id_map[sn["id"]] = nid
            conn.execute(
                """INSERT INTO board_sketch_nodes
                   (id, board_id, text, role, style, color, done, x, y, w, h, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    nid,
                    target_id,
                    sn["text"],
                    sn["role"],
                    sn["style"],
                    sn["color"],
                    sn["done"],
                    sn["x"] + dx,
                    sn["y"] + dy,
                    sn["w"],
                    sn["h"],
                    sn["created_at"],
                    now,
                ),
            )

        group_id_map: dict[str, str] = {}
        for g in src_groups:
            gid = new_id()
            group_id_map[g["id"]] = gid
            conn.execute(
                """INSERT INTO board_groups (id, board_id, label, x, y, w, h, color, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (gid, target_id, g["label"], g["x"] + dx, g["y"] + dy, g["w"], g["h"], g["color"], g["created_at"]),
            )

        for nt in src_notes:
            conn.execute(
                """INSERT INTO board_notes (id, board_id, text, x, y, w, h, color, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    new_id(),
                    target_id,
                    nt["text"],
                    nt["x"] + dx,
                    nt["y"] + dy,
                    nt["w"],
                    nt["h"],
                    nt["color"],
                    nt["created_at"],
                ),
            )

        # 搬移視覺連線：重對應 sketch／group 端點新 ID；若端點為 card 且不在目標白板上則捨棄並回報 dropped_edges
        target_cards = {
            r["card_id"] for r in conn.execute("SELECT card_id FROM board_cards WHERE board_id = ?", (target_id,))
        }
        moved_edges = 0
        dropped_edges = 0
        for e in src_edges:
            sk, sid = e["source_kind"], e["source_id"]
            tk, tid = e["target_kind"], e["target_id"]
            new_sid = node_id_map.get(sid) if sk == "sketch" else (group_id_map.get(sid) if sk == "group" else (sid if sid in target_cards else None))
            new_tid = node_id_map.get(tid) if tk == "sketch" else (group_id_map.get(tid) if tk == "group" else (tid if tid in target_cards else None))
            if new_sid is not None and new_tid is not None:
                conn.execute(
                    """INSERT INTO board_sketch_edges
                       (id, board_id, source_kind, source_id, target_kind, target_id, line_style, label, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (new_id(), target_id, sk, new_sid, tk, new_tid, e["line_style"], e["label"], e["created_at"], now),
                )
                moved_edges += 1
            else:
                dropped_edges += 1

        conn.execute("DELETE FROM board_sketch_edges WHERE board_id = ?", (board_id,))
        conn.execute("DELETE FROM board_sketch_nodes WHERE board_id = ?", (board_id,))
        conn.execute("DELETE FROM board_groups WHERE board_id = ?", (board_id,))
        conn.execute("DELETE FROM board_notes WHERE board_id = ?", (board_id,))
        conn.execute("UPDATE boards SET updated_at = ? WHERE id = ?", (now, target_id))

        source_deleted = False
        if payload.delete_source:
            has_other = (
                conn.execute("SELECT 1 FROM board_cards WHERE board_id = ? LIMIT 1", (board_id,)).fetchone() is not None
                or conn.execute("SELECT 1 FROM board_literatures WHERE board_id = ? LIMIT 1", (board_id,)).fetchone() is not None
                or conn.execute("SELECT 1 FROM board_images WHERE board_id = ? LIMIT 1", (board_id,)).fetchone() is not None
                or conn.execute("SELECT 1 FROM mind_nodes WHERE board_id = ? LIMIT 1", (board_id,)).fetchone() is not None
                or conn.execute("SELECT 1 FROM board_questions WHERE board_id = ? OR parent_board_id = ? LIMIT 1", (board_id, board_id)).fetchone() is not None
            )
            if not has_other:
                conn.execute("DELETE FROM boards WHERE id = ?", (board_id,))
                record_tombstone(conn, "board", board_id, src["name"], now)
                source_deleted = True

        return {
            "transferred": True,
            "mode": "transfer",
            "target_board_id": target_id,
            "moved_nodes": len(src_nodes),
            "moved_edges": moved_edges,
            "moved_groups": len(src_groups),
            "moved_notes": len(src_notes),
            "dropped_edges": dropped_edges,
            "source_deleted": source_deleted,
        }


