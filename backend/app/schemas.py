import re
from datetime import date, datetime
from enum import Enum
from typing import Annotated, Any, Optional

from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

from .relation_types import (
    LEGACY_FORCE_HYPOTHESIS,
    LEGACY_RELATION_MAP,
    canonical_endpoints,
)

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Id = Annotated[str, StringConstraints(min_length=1, max_length=64)]
Coord = Annotated[float, Field(allow_inf_nan=False)]
Size = Annotated[float, Field(gt=0, allow_inf_nan=False)]
Sources = Annotated[list[Annotated[str, StringConstraints(max_length=2000)]], Field(max_length=20)]


class Axis(str, Enum):
    LOCATION = "location"
    DOMAIN = "domain"  # 向後相容別名，寫入時正規化為 location
    TYPE = "type"
    CONCEPT = "concept"
    FREE = "free"

    def normalized(self) -> str:
        if self == Axis.DOMAIN:
            return Axis.LOCATION.value
        return self.value


class CardType(str, Enum):
    UNTYPED = "untyped"
    CONCEPT = "concept"
    MECHANISM = "mechanism"
    HYPOTHESIS = "hypothesis"
    METHOD = "method"
    CASE = "case"
    SOURCE = "source"
    QUESTION = "question"


class CurationStatus(str, Enum):
    INBOX = "inbox"
    CURATED = "curated"


class CardCreate(BaseModel):
    title: str = Field("", max_length=500)
    body: str = ""
    card_type: CardType = CardType.UNTYPED
    curation_status: CurationStatus = CurationStatus.INBOX
    tag_ids: list[Id] = []


class CardPatch(BaseModel):
    title: Optional[str] = Field(None, max_length=500)
    body: Optional[str] = None
    card_type: Optional[CardType] = None
    curation_status: Optional[CurationStatus] = None
    sources: Optional[Sources] = None  # None＝不變更；[] 代表清空
    file_path: Optional[str] = None    # None＝不變更；空字串代表解除綁定
    expected_updated_at: str

class CardFileWriteRequest(BaseModel):
    expected_updated_at: str
    force: bool = False


class CardFileRestoreRequest(BaseModel):
    backup_filename: Optional[str] = None

class TagCreate(BaseModel):
    name: Name
    axis: Axis
    facet: Optional[Name] = None
    definition: str = Field("", max_length=1000)
    parent_id: Optional[Id] = None


class TagPatch(BaseModel):
    name: Optional[Name] = None
    facet: Optional[Name] = None
    definition: Optional[str] = Field(None, max_length=1000)
    parent_id: Optional[Id] = None  # 明確傳 null 代表移到最上層（用 model_fields_set 判斷有沒有傳）


class TagAliasCreate(BaseModel):
    alias: Name


class TagResolveRequest(BaseModel):
    query: Name
    axis: Optional[Axis] = None


class TagMergeRequest(BaseModel):
    target_id: Id


class RelationType(str, Enum):
    """值必須等於 relation_types.RELATION_TYPE_KEYS（逐項同序）；由 test_relation_contract.py 把關。"""

    DEPENDS = "依賴"
    EXTEND = "延伸"
    CONTAINS = "包含"
    ANALOGY = "類比"
    COMPLEMENT = "互補"
    APPLIED_TO = "應用於"
    CAUSES = "導致"
    IMPROVES = "改善"
    TENSION = "張力"
    REPLACES = "取代"
    LIMITS = "限制"
    ADJACENT = "鄰接"
    INDICATOR = "指標於"
    PROTECTIVE_LIMIT = "保護性限制"
    SUPPORT = "支持"
    REFUTE = "反駁"
    INSTANCE_OF = "實例"


def _upgrade_legacy_relation(data: Any, fields: tuple[str, ...]) -> Any:
    """舊值（support／influence／extend…）轉成新值；舊的 influence 同時降為 hypothesis。"""
    if not isinstance(data, dict):
        return data
    out = dict(data)
    for f in fields:
        v = out.get(f)
        if isinstance(v, str) and v in LEGACY_RELATION_MAP:
            out[f] = LEGACY_RELATION_MAP[v]
            if f == "relation_type" and v in LEGACY_FORCE_HYPOTHESIS and out.get("status") in (None, "confirmed"):
                out["status"] = "hypothesis"
    return out


class LinkStatus(str, Enum):
    CONFIRMED = "confirmed"
    HYPOTHESIS = "hypothesis"


class LinkPut(BaseModel):
    source_id: Optional[Id] = None
    target_id: Optional[Id] = None
    card_id: Optional[Id] = None  # 相容舊呼叫端
    other_id: Optional[Id] = None  # 相容舊呼叫端
    relation_type: RelationType = RelationType.EXTEND
    status: LinkStatus = LinkStatus.CONFIRMED
    reason: str = Field("", max_length=1000)

    @model_validator(mode="before")
    @classmethod
    def _legacy(cls, data: Any) -> Any:
        return _upgrade_legacy_relation(data, ("relation_type",))


class LinkPatch(BaseModel):
    old_relation_type: Optional[RelationType] = None
    relation_type: Optional[RelationType] = None
    status: Optional[LinkStatus] = None
    reason: Optional[str] = Field(None, max_length=1000)

    @model_validator(mode="before")
    @classmethod
    def _legacy(cls, data: Any) -> Any:
        return _upgrade_legacy_relation(data, ("old_relation_type", "relation_type"))


class BoardGroupCreate(BaseModel):
    label: str = Field("", max_length=200)
    x: Coord
    y: Coord
    w: Size = 360.0
    h: Size = 240.0
    color: str = Field("slate", max_length=32)


class BoardGroupPatch(BaseModel):
    label: Optional[str] = Field(None, max_length=200)
    x: Optional[Coord] = None
    y: Optional[Coord] = None
    w: Optional[Size] = None
    h: Optional[Size] = None
    color: Optional[str] = Field(None, max_length=32)


# 便利貼文字上限：前端輸入框的 maxLength 必須同值（Dexie 端沒有此限制，只能靠 UI 擋）
NOTE_TEXT_MAX = 2000
# 便利貼預設高度＝前端 lib/layout.ts 的 DEFAULT_CARD_H(140) × 3；db.py::_ensure_board_notes 的欄位預設、indexedDbDriver.createBoardNote 必須同值
NOTE_DEFAULT_H = 420.0


class BoardNoteCreate(BaseModel):
    text: str = Field("", max_length=NOTE_TEXT_MAX)
    x: Coord
    y: Coord
    w: Size = 220.0  # 預設值必須與 indexedDbDriver.createBoardNote 一致
    h: Size = NOTE_DEFAULT_H
    color: str = Field("amber", max_length=32)


class BoardNotePatch(BaseModel):
    text: Optional[str] = Field(None, max_length=NOTE_TEXT_MAX)
    x: Optional[Coord] = None
    y: Optional[Coord] = None
    w: Optional[Size] = None
    h: Optional[Size] = None
    color: Optional[str] = Field(None, max_length=32)


# 裁切框容差（浮點誤差）：必須等於 db.py::BOARD_IMAGES_DDL 的 1.000001
CROP_EPS = 1e-6
Crop01 = Annotated[float, Field(allow_inf_nan=False, ge=0, le=1)]
CropSize = Annotated[float, Field(allow_inf_nan=False, gt=0, le=1)]


class BoardImageCreate(BaseModel):
    media_id: Id
    x: Coord
    y: Coord
    w: Size
    h: Size


class BoardImagePatch(BaseModel):
    x: Optional[Coord] = None
    y: Optional[Coord] = None
    w: Optional[Size] = None
    h: Optional[Size] = None
    crop_x: Optional[Crop01] = None
    crop_y: Optional[Crop01] = None
    crop_w: Optional[CropSize] = None
    crop_h: Optional[CropSize] = None

    @model_validator(mode="after")
    def _crop_all_or_none(self) -> "BoardImagePatch":
        # 只送一部分會與資料庫現值合成超出圖片的框，所以四個必須一起送
        crops = (self.crop_x, self.crop_y, self.crop_w, self.crop_h)
        if any(c is not None for c in crops):
            if any(c is None for c in crops):
                raise ValueError("crop_x／crop_y／crop_w／crop_h 必須一起提供")
            if self.crop_x + self.crop_w > 1 + CROP_EPS or self.crop_y + self.crop_h > 1 + CROP_EPS:
                raise ValueError("裁切範圍超出圖片")
        return self


class BoardImageLinkPut(BaseModel):
    image_id: Id
    card_id: Id


class QuestionKind(str, Enum):
    """值必須等於 db.py::BOARD_QUESTIONS_DDL 的 kind CHECK 清單。"""

    QUESTION = "question"  # 問題
    IDEA = "idea"  # 想法


class QuestionStatus(str, Enum):
    """值必須等於 db.py::BOARD_QUESTIONS_DDL 的 status CHECK 清單。"""

    OPEN = "open"  # 研究中
    SPLITTING = "splitting"  # 拆分中
    CONCLUDED = "concluded"  # 已有結論


class BoardChildrenMode(str, Enum):
    """刪除白板時，底下還有問題白板要怎麼處理。block＝擋下並列出（預設）；subtree＝整支一起處理；promote＝子問題改掛到被刪問題的母白板。"""

    BLOCK = "block"
    SUBTREE = "subtree"
    PROMOTE = "promote"


class BoardQuestionCreate(BaseModel):
    name: Name
    kind: QuestionKind = QuestionKind.QUESTION
    reason: str = Field("", max_length=1000)  # 為什麼從母白板拆出這個問題
    x: Coord
    y: Coord
    w: Size = 260.0
    h: Size = 120.0


class BoardQuestionPatch(BaseModel):
    kind: Optional[QuestionKind] = None
    status: Optional[QuestionStatus] = None
    reason: Optional[str] = Field(None, max_length=1000)
    x: Optional[Coord] = None
    y: Optional[Coord] = None
    w: Optional[Size] = None
    h: Optional[Size] = None


class BoardQuestionMove(BaseModel):
    new_parent_board_id: Optional[Id] = None


class QuestionRelationType(str, Enum):
    """值必須等於 db.py::QUESTION_RELATIONS_DDL 的 relation_type CHECK 清單（逐項同序）、前端 types.ts::QUESTION_RELATION_TYPES。"""

    RELATED = "related"  # 相關（對稱）
    ANALOGY = "analogy"  # 類比（對稱）
    EXTENDS = "extends"  # 來源延伸目標（有方向）
    SUPPORTS = "supports"  # 來源支持目標（有方向）
    CONTRADICTS = "contradicts"  # 矛盾（對稱）


# 有方向的類型：資料庫保留 board_a → board_b，其餘一律正規化成 board_a < board_b。
# 必須等於 db.py::QUESTION_RELATIONS_DDL 第二條 CHECK 的 IN 清單、前端 types.ts::QUESTION_DIRECTED_RELATIONS
QUESTION_DIRECTED_TYPES = frozenset({QuestionRelationType.EXTENDS, QuestionRelationType.SUPPORTS})


class QuestionRelationCreate(BaseModel):
    source_board_id: Id
    target_board_id: Id
    relation_type: QuestionRelationType


class QuestionRelationBatchCreate(BaseModel):
    """星狀：一個來源對多個目標。有方向的類型一律是「來源 → 每個目標」；對稱類型方向由後端正規化。"""

    source_board_id: Id
    target_board_ids: list[Id] = Field(min_length=1, max_length=100)
    relation_type: QuestionRelationType


class BoardLiteratureAdd(BaseModel):
    literature_id: Id
    x: Coord
    y: Coord
    w: Optional[Size] = None  # None＝後端用預設寬度；前端新增時一律明確送出
    h: Optional[Size] = None


class BoardLiteraturePatch(BaseModel):
    x: Optional[Coord] = None
    y: Optional[Coord] = None
    w: Optional[Size] = None
    h: Optional[Size] = None


class BoardKind(str, Enum):
    """值必須等於 db.py::_ensure_board_kind 的 kind CHECK 清單。"""

    BOARD = "board"
    SKETCH = "sketch"


class BoardCreate(BaseModel):
    name: Name
    kind: BoardKind = BoardKind.BOARD


class BoardPatch(BaseModel):
    name: Name


SKETCH_TEXT_MAX = 1000
SKETCH_LABEL_MAX = 80
SKETCH_DEFAULT_W = 180.0
SKETCH_DEFAULT_H = 56.0
SKETCH_JUNCTION_SIZE = 14.0


class SketchNodeRole(str, Enum):
    IDEA = "idea"
    GOAL = "goal"
    ACTION = "action"
    QUESTION = "question"
    RISK = "risk"
    DECISION = "decision"
    JUNCTION = "junction"


class SketchNodeStyle(str, Enum):
    BOX = "box"
    MINIMAL = "minimal"


class SketchEndpointKind(str, Enum):
    SKETCH = "sketch"
    CARD = "card"
    GROUP = "group"


class SketchLineStyle(str, Enum):
    SMOOTHSTEP = "smoothstep"
    STRAIGHT = "straight"
    BEZIER = "bezier"


class BoardSketchNodeCreate(BaseModel):
    text: str = Field("", max_length=SKETCH_TEXT_MAX)
    role: SketchNodeRole = SketchNodeRole.IDEA
    style: SketchNodeStyle = SketchNodeStyle.BOX
    color: str = Field("slate", max_length=32)
    done: int = Field(0, ge=0, le=1)
    x: Coord
    y: Coord
    w: Size = SKETCH_DEFAULT_W
    h: Size = SKETCH_DEFAULT_H


class BoardSketchNodePatch(BaseModel):
    text: Optional[str] = Field(None, max_length=SKETCH_TEXT_MAX)
    role: Optional[SketchNodeRole] = None
    style: Optional[SketchNodeStyle] = None
    color: Optional[str] = Field(None, max_length=32)
    done: Optional[int] = Field(None, ge=0, le=1)
    x: Optional[Coord] = None
    y: Optional[Coord] = None
    w: Optional[Size] = None
    h: Optional[Size] = None


class BoardSketchNodePos(BaseModel):
    id: Id
    x: Coord
    y: Coord
    w: Optional[Size] = None
    h: Optional[Size] = None


class BoardSketchNodesPatch(BaseModel):
    items: list[BoardSketchNodePos] = Field(min_length=1, max_length=500)


class BoardSketchEdgeCreate(BaseModel):
    source_kind: SketchEndpointKind
    source_id: Id
    target_kind: SketchEndpointKind
    target_id: Id
    line_style: SketchLineStyle = SketchLineStyle.SMOOTHSTEP
    label: str = Field("", max_length=SKETCH_LABEL_MAX)

    @model_validator(mode="after")
    def _check_endpoints(self) -> "BoardSketchEdgeCreate":
        if self.source_kind != SketchEndpointKind.SKETCH and self.target_kind != SketchEndpointKind.SKETCH:
            raise ValueError("視覺連線至少一端必須是分支格或匯流點")
        if self.source_kind == self.target_kind and self.source_id == self.target_id:
            raise ValueError("視覺連線不可連回自己")
        return self


class BoardSketchEdgePatch(BaseModel):
    source_kind: Optional[SketchEndpointKind] = None
    source_id: Optional[Id] = None
    target_kind: Optional[SketchEndpointKind] = None
    target_id: Optional[Id] = None
    line_style: Optional[SketchLineStyle] = None
    label: Optional[str] = Field(None, max_length=SKETCH_LABEL_MAX)


class BoardSketchEdgeBranch(BaseModel):
    jx: Coord
    jy: Coord
    cx: Coord
    cy: Coord
    text: str = Field("", max_length=SKETCH_TEXT_MAX)
    role: SketchNodeRole = SketchNodeRole.IDEA
    style: SketchNodeStyle = SketchNodeStyle.BOX
    color: str = Field("slate", max_length=32)
    w: Size = SKETCH_DEFAULT_W
    h: Size = SKETCH_DEFAULT_H
    line_style: Optional[SketchLineStyle] = None


class BoardSketchBatchNodeItem(BaseModel):
    temp_id: Id
    text: str = Field("", max_length=SKETCH_TEXT_MAX)
    role: SketchNodeRole = SketchNodeRole.IDEA
    style: SketchNodeStyle = SketchNodeStyle.BOX
    color: str = Field("slate", max_length=32)
    done: int = Field(0, ge=0, le=1)
    x: Coord
    y: Coord
    w: Size = SKETCH_DEFAULT_W
    h: Size = SKETCH_DEFAULT_H


class BoardSketchBatchEdgeItem(BaseModel):
    source_kind: SketchEndpointKind = SketchEndpointKind.SKETCH
    source_id: Id
    target_kind: SketchEndpointKind = SketchEndpointKind.SKETCH
    target_id: Id
    line_style: SketchLineStyle = SketchLineStyle.SMOOTHSTEP
    label: str = Field("", max_length=SKETCH_LABEL_MAX)


class BoardSketchBatchCreate(BaseModel):
    nodes: list[BoardSketchBatchNodeItem] = Field(min_length=1, max_length=200)
    edges: list[BoardSketchBatchEdgeItem] = Field(default_factory=list, max_length=400)


class BoardSketchTransferRequest(BaseModel):
    mode: str = Field("transfer", pattern="^(transfer|promote)$")
    target_board_id: Optional[Id] = None
    delete_source: bool = True


EDGE_LABEL_MAX = 40


class MindNodeType(str, Enum):
    TEXT = "text"
    CARD = "card"
    BOARD = "board"


class MindNodeChildrenMode(str, Enum):
    BLOCK = "block"
    SUBTREE = "subtree"
    PROMOTE = "promote"


class MindMapTitlePatch(BaseModel):
    mindmap_title: str = Field("", max_length=200)


class MindNodeCreate(BaseModel):
    parent_id: Optional[Id] = None
    type: MindNodeType = MindNodeType.TEXT
    text: str = Field("", max_length=2000)
    edge_label: str = Field("", max_length=EDGE_LABEL_MAX)
    ref_id: Optional[Id] = None
    position: Optional[int] = Field(None, ge=0)

    @model_validator(mode="after")
    def _check_ref(self) -> "MindNodeCreate":
        if self.type == MindNodeType.TEXT:
            if self.ref_id is not None:
                raise ValueError("純文字節點不可指定 ref_id")
        elif not self.ref_id or not self.ref_id.strip():
            raise ValueError("卡片或白板參照節點必須指定 ref_id")
        return self


class MindNodePatch(BaseModel):
    text: Optional[str] = Field(None, max_length=2000)
    edge_label: Optional[str] = Field(None, max_length=EDGE_LABEL_MAX)
    collapsed: Optional[int] = Field(None, ge=0, le=1)


class MindNodeCollapsedItem(BaseModel):
    id: Id
    collapsed: int = Field(ge=0, le=1)


class MindNodesCollapsedPatch(BaseModel):
    items: list[MindNodeCollapsedItem] = Field(min_length=1, max_length=2000)


class MindNodeMove(BaseModel):
    parent_id: Optional[Id] = None
    position: int = Field(ge=0)


class BoardCardAdd(BaseModel):
    card_id: Id
    x: Coord
    y: Coord
    w: Optional[Size] = None
    h: Optional[Size] = None


class BoardCardPos(BaseModel):
    card_id: Id
    x: Coord
    y: Coord
    w: Optional[Size] = None
    h: Optional[Size] = None


class BoardCardsPatch(BaseModel):
    items: list[BoardCardPos] = Field(min_length=1, max_length=500)


class SyncCardItem(BaseModel):
    id: Id
    title: str = ""
    body: str = ""
    card_type: CardType = CardType.UNTYPED
    curation_status: CurationStatus = CurationStatus.INBOX
    created_at: str
    updated_at: str
    sources: Optional[Sources] = None  # 舊版封包沒有此欄：None＝套用更新時不動現有出處


class SyncTagItem(BaseModel):
    id: Id
    name: str
    axis: Axis
    facet: Optional[str] = None
    definition: str = ""
    parent_id: Optional[Id] = None
    aliases: list[str] = []
    created_at: Optional[str] = None  # None＝封包沒帶（舊備份、iPad 封包）：覆蓋時沿用本機同一筆的時間戳


class SyncCardTagItem(BaseModel):
    card_id: Id
    tag_id: Id


class SyncLinkItem(BaseModel):
    source_id: Id
    target_id: Id
    relation_type: RelationType = RelationType.EXTEND
    status: LinkStatus = LinkStatus.CONFIRMED
    reason: str = ""
    created_at: Optional[str] = None  # None＝封包沒帶：覆蓋時沿用本機同一筆的時間戳

    @model_validator(mode="before")
    @classmethod
    def _legacy(cls, data: Any) -> Any:
        return _upgrade_legacy_relation(data, ("relation_type",))

    @model_validator(mode="after")
    def _canonical_direction(self) -> "SyncLinkItem":
        # 對稱類型在資料庫只有 source_id < target_id 一種寫法；封包裡的方向可能相反
        self.source_id, self.target_id = canonical_endpoints(
            self.relation_type.value, self.source_id, self.target_id
        )
        return self


class SyncBoardItem(BaseModel):
    id: Id
    name: str
    kind: Optional[BoardKind] = None  # None＝舊封包未含此欄，覆蓋時沿用本機既有 kind 或預設 'board'
    mindmap_title: Optional[str] = None
    created_at: Optional[str] = None  # None＝封包沒帶（iPad 封包、舊備份）：覆蓋時沿用本機同一塊白板的時間戳
    updated_at: Optional[str] = None


class SyncMindNodeItem(BaseModel):
    id: Id
    board_id: Id
    parent_id: Optional[Id] = None
    sort_order: int = Field(ge=0)
    type: MindNodeType = MindNodeType.TEXT
    text: str = ""
    edge_label: str = Field("", max_length=EDGE_LABEL_MAX)
    ref_id: Optional[Id] = None
    ref_title_snapshot: str = ""
    collapsed: int = Field(0, ge=0, le=1)
    created_at: str
    updated_at: str

    @model_validator(mode="after")
    def _check_invariants(self) -> "SyncMindNodeItem":
        if self.parent_id is not None and self.parent_id == self.id:
            raise ValueError("心智圖節點的 parent_id 不可指向自己")
        if self.type == MindNodeType.TEXT:
            if self.ref_id is not None:
                raise ValueError("純文字節點不可指定 ref_id")
        elif not self.ref_id or not self.ref_id.strip():
            raise ValueError("卡片或白板參照節點必須指定 ref_id")
        return self


class SyncBoardCardItem(BaseModel):
    board_id: Id
    card_id: Id
    x: Optional[float] = None
    y: Optional[float] = None
    w: Optional[float] = None
    h: Optional[float] = None
    # 疊放順序。None＝封包沒帶（舊備份、iPad 封包）：覆蓋時沿用本機同一張卡在同一塊白板上的 z，本機沒有就是 0
    z: Optional[int] = None


class SyncBoardGroupItem(BaseModel):
    id: Id
    board_id: Id
    label: str = ""
    x: float
    y: float
    w: float
    h: float
    color: str = "slate"
    created_at: Optional[str] = None  # None＝封包沒帶：覆蓋時沿用本機同一筆的時間戳


class SyncBoardNoteItem(BaseModel):
    id: Id
    board_id: Id
    text: str = ""
    x: float
    y: float
    w: float = Field(gt=0)
    h: Optional[float] = Field(None, gt=0)  # None＝舊封包沒有高度，套用時用預設高度
    color: str = "amber"
    created_at: Optional[str] = None


class SyncBoardSketchNodeItem(BaseModel):
    id: Id
    board_id: Id
    text: str = ""
    role: SketchNodeRole = SketchNodeRole.IDEA
    style: SketchNodeStyle = SketchNodeStyle.BOX
    color: str = "slate"
    done: int = Field(0, ge=0, le=1)
    x: Coord
    y: Coord
    w: Size
    h: Size
    created_at: str
    updated_at: str


class SyncBoardSketchEdgeItem(BaseModel):
    id: Id
    board_id: Id
    source_kind: SketchEndpointKind
    source_id: Id
    target_kind: SketchEndpointKind
    target_id: Id
    line_style: SketchLineStyle = SketchLineStyle.SMOOTHSTEP
    label: str = Field("", max_length=SKETCH_LABEL_MAX)
    created_at: str
    updated_at: str

    @model_validator(mode="after")
    def _check_endpoints(self) -> "SyncBoardSketchEdgeItem":
        if self.source_kind != SketchEndpointKind.SKETCH and self.target_kind != SketchEndpointKind.SKETCH:
            raise ValueError("視覺連線至少一端必須是分支格或匯流點")
        if self.source_kind == self.target_kind and self.source_id == self.target_id:
            raise ValueError("視覺連線不可連回自己")
        return self


class SyncBoardQuestionItem(BaseModel):
    board_id: Id
    parent_board_id: Optional[Id] = None  # None 只允許出現在已封存的根節點（資料庫 CHECK 把關）
    kind: QuestionKind = QuestionKind.QUESTION
    status: QuestionStatus = QuestionStatus.OPEN
    reason: str = ""
    x: float
    y: float
    w: float = Field(gt=0)
    h: float = Field(gt=0)
    archived_at: Optional[str] = None
    archive_reason: str = ""
    archive_path: str = ""
    created_at: str

    @model_validator(mode="after")
    def _check_parent_invariants(self) -> "SyncBoardQuestionItem":
        # CONTRACT: 與 db.py::BOARD_QUESTIONS_DDL 兩條 CHECK 約束一致，違反時於驗證層回 422。來源: db.py::BOARD_QUESTIONS_DDL；守護: schemas.py::SyncBoardQuestionItem._check_parent_invariants
        if self.parent_board_id is not None and self.parent_board_id == self.board_id:
            raise ValueError("問題白板的 parent_board_id 不可指向自己")
        if self.parent_board_id is None and self.archived_at is None:
            raise ValueError("非封存的問題白板必須指定 parent_board_id")
        return self


class SyncBoardImageItem(BaseModel):
    id: Id
    board_id: Id
    media_id: Id
    x: Coord
    y: Coord
    w: Size
    h: Size
    crop_x: Crop01 = 0.0
    crop_y: Crop01 = 0.0
    crop_w: CropSize = 1.0
    crop_h: CropSize = 1.0
    created_at: str

    @model_validator(mode="after")
    def _crop_inside(self) -> "SyncBoardImageItem":
        # 與 db.py::BOARD_IMAGES_DDL 的 CHECK 同一條件，違反時在這裡回 422，不要等到寫入才讓整個還原失敗成 500
        if self.crop_x + self.crop_w > 1 + CROP_EPS or self.crop_y + self.crop_h > 1 + CROP_EPS:
            raise ValueError("裁切範圍超出圖片")
        return self


class SyncBoardImageLinkItem(BaseModel):
    image_id: Id
    card_id: Id
    created_at: str


class SyncRelationPatternItem(BaseModel):
    id: Id
    label: str
    template: str
    bridge_tag_id: Id
    note: str = ""
    family: Optional[str] = None
    created_at: Optional[str] = None  # None＝封包沒帶：覆蓋時沿用本機同一筆的時間戳


class SyncCardRelationItem(BaseModel):
    card_id: Id
    pattern_id: Optional[Id] = None
    role_a: str = ""
    role_b: str = ""
    result: str = ""
    free_sentence: str = ""
    updated_at: str


DAILY_TEXT_MAX = 100_000


class DailyStreamKind(str, Enum):
    """值必須等於 db.py::DAILY_TABLES_DDL 的 kind CHECK 清單、前端 types.ts::DailyStreamKind。"""

    CARD = "card"  # 卡片總結（盲寫 → 對照 → 完成）
    JOURNAL = "journal"  # 靈感日記（自由書寫，無盲寫鎖定）


class DailyStatus(str, Enum):
    """值必須等於 db.py::DAILY_TABLES_DDL 的 status CHECK 清單。"""

    RECALLING = "recalling"  # 階段 1：盲寫中，今日異動清單遮蔽
    COMPARING = "comparing"  # 階段 2：已解鎖，盲寫文字凍結
    DONE = "done"


class DailyChangeKind(str, Enum):
    NEW = "new"
    UPDATED = "updated"


class SyncDailyStreamItem(BaseModel):
    id: Id
    day: str
    position: int
    kind: DailyStreamKind = DailyStreamKind.CARD
    title: str = ""
    status: DailyStatus = DailyStatus.RECALLING
    recall_text: str = ""
    review_text: str = ""
    peeked_at: Optional[str] = None
    unlocked_at: Optional[str] = None
    converted_card_id: Optional[Id] = None
    created_at: str
    updated_at: str

    @model_validator(mode="after")
    def _check_kind_invariants(self) -> "SyncDailyStreamItem":
        # 與 db.py::DAILY_TABLES_DDL 的 CHECK 同一條件，違反時在這裡回 422，不要等到寫入才讓整個還原失敗成 500
        if self.kind == DailyStreamKind.JOURNAL:
            if (
                self.status != DailyStatus.DONE
                or self.unlocked_at is not None
                or self.peeked_at is not None
                or self.recall_text != ""
            ):
                raise ValueError("靈感日記（journal）必須為 done 狀態且不可有盲寫或解鎖紀錄")
        else:
            if (self.status == DailyStatus.RECALLING) != (self.unlocked_at is None):
                raise ValueError("卡片總結（card）的 recalling 狀態與 unlocked_at 必須一致")
        if self.converted_card_id is not None and self.status != DailyStatus.DONE:
            raise ValueError("已轉為卡片的紀錄必須為 done 狀態")
        return self


class SyncDailyStreamCardItem(BaseModel):
    stream_id: Id
    card_id: Id
    created_at: str


LITERATURE_BODY_MAX = 500_000
# 只收 http(s)：前端會把網址渲染成連結，不能放行 javascript: 等協定
LITERATURE_URL_PATTERN = r"^(https?://\S+)?$"
# 只擋格式；日期真假（如 2026-13-45）由 literature.py 驗證
LITERATURE_DATE_PATTERN = r"^(\d{4}-\d{2}-\d{2})?$"


class SyncLiteratureItem(BaseModel):
    id: Id
    title: str = ""
    body: str = ""
    author: str = ""
    url: str = Field("", pattern=LITERATURE_URL_PATTERN)
    captured_on: str = Field("", pattern=LITERATURE_DATE_PATTERN)
    created_at: str
    updated_at: str


class SyncLiteratureCollectionItem(BaseModel):
    id: Id
    name: str
    created_at: str


class SyncLiteratureMemberItem(BaseModel):
    collection_id: Id
    literature_id: Id


class SyncCardLiteratureItem(BaseModel):
    id: Id
    card_id: Id
    literature_id: Id
    locator: str = ""
    created_at: str


class SyncBoardLiteratureItem(BaseModel):
    board_id: Id
    literature_id: Id
    x: float
    y: float
    w: Optional[float] = Field(None, gt=0)
    h: Optional[float] = Field(None, gt=0)
    z: int = 0


class SyncLiteratureBundle(BaseModel):
    items: list[SyncLiteratureItem] = []
    collections: list[SyncLiteratureCollectionItem] = []
    collection_items: list[SyncLiteratureMemberItem] = []
    citations: list[SyncCardLiteratureItem] = []
    # None＝舊備份的文獻區塊沒有白板座標：覆蓋時保留本機原有的；與「空清單＝座標被清空」不同
    board_placements: Optional[list[SyncBoardLiteratureItem]] = None


class DedupScope(str, Enum):
    ONCE = "once"
    DAILY = "daily"


class ActivityOrigin(str, Enum):
    USER = "user"
    CODE_SYNC = "code_sync"
    SYNC = "sync"
    BACKFILL = "backfill"


class SyncActivityEventItem(BaseModel):
    id: Id
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    occurred_at: str
    event_type: str = Field(min_length=1, max_length=64)
    dedup_scope: DedupScope
    entity_type: str = Field(min_length=1, max_length=64)
    entity_id: str = Field(min_length=1, max_length=300)
    origin: ActivityOrigin = ActivityOrigin.USER
    device_id: str = Field("pc", max_length=64)
    meta: str = "{}"


class TombstoneEntityType(str, Enum):
    CARD = "card"
    TAG = "tag"
    CARD_TAG = "card_tag"
    LINK = "link"
    BOARD = "board"
    BOARD_CARD = "board_card"
    DAILY_STREAM = "daily_stream"
    DAILY_STREAM_CARD = "daily_stream_card"


class SyncTombstoneItem(BaseModel):
    entity_type: TombstoneEntityType
    entity_key: str = Field(min_length=1, max_length=300)
    deleted_at: str
    label_snapshot: str = Field("", max_length=500)


class SyncQuestionRelationItem(BaseModel):
    id: Id
    board_a: Id
    board_b: Id
    relation_type: QuestionRelationType
    created_at: str

    @model_validator(mode="after")
    def _canonical_direction(self) -> "SyncQuestionRelationItem":
        # 與 db.py::QUESTION_RELATIONS_DDL 的 CHECK 同一條件，違反時在這裡回 422，不要等到寫入才讓整個還原失敗成 500；
        # 對稱類型在資料庫只有 board_a < board_b 一種寫法，封包裡的方向可能相反，比照 SyncLinkItem 正規化
        if self.board_a == self.board_b:
            raise ValueError("關聯的兩端不能是同一塊白板")
        if self.relation_type not in QUESTION_DIRECTED_TYPES and self.board_a > self.board_b:
            self.board_a, self.board_b = self.board_b, self.board_a
        return self


class SyncPackage(BaseModel):
    version: int = 1
    exported_at: str
    source_device: str = "pc"
    # 原因：pydantic 會丟棄未宣告的欄位，後端因此看不到前端加的差異封包旗標；補上宣告後，覆蓋還原才能在後端自己擋下，不必只靠前端。
    is_partial: bool = False
    cards: list[SyncCardItem] = []
    tags: list[SyncTagItem] = []
    card_tags: list[SyncCardTagItem] = []
    links: list[SyncLinkItem] = []
    boards: list[SyncBoardItem] = []
    board_cards: list[SyncBoardCardItem] = []
    board_groups: list[SyncBoardGroupItem] = []
    # None＝封包不含便利貼（舊版匯出），覆蓋時要保留本機原有的；與「空清單＝便利貼被清空」不同
    board_notes: Optional[list[SyncBoardNoteItem]] = None
    # None＝封包不含問題白板（舊備份、iPad 封包），覆蓋時要保留本機原有的；與「空清單＝問題結構被清空」不同
    board_questions: Optional[list[SyncBoardQuestionItem]] = None
    # None＝封包不含問題關聯（舊備份、iPad 封包），覆蓋時要保留本機原有的；與「空清單＝關聯被清空」不同
    question_relations: Optional[list[SyncQuestionRelationItem]] = None
    # None＝封包不含關係句型與卡片關係句（iPad 封包、此功能之前的舊備份），覆蓋時要保留本機原有的；
    # 與「空清單＝本來就沒有，還原後也要清空」不同；兩欄必須同進同出
    relation_patterns: Optional[list[SyncRelationPatternItem]] = None
    card_relations: Optional[list[SyncCardRelationItem]] = None
    # None＝封包不含日誌（iPad 封包、本功能之前的舊備份），與「空清單＝日誌被清空」不同；兩欄必須同進同出
    daily_streams: Optional[list[SyncDailyStreamItem]] = None
    daily_stream_cards: Optional[list[SyncDailyStreamCardItem]] = None
    # None＝封包不含白板圖片（舊備份、iPad 封包），覆蓋時要保留本機原有的；與「空清單＝圖片被清空」不同；兩欄必須同進同出
    board_images: Optional[list[SyncBoardImageItem]] = None
    board_image_links: Optional[list[SyncBoardImageLinkItem]] = None
    # None＝舊封包不含頭腦風暴分支格與視覺連線，覆蓋時保留本機既有資料；兩欄必須同進同出
    board_sketch_nodes: Optional[list[SyncBoardSketchNodeItem]] = None
    board_sketch_edges: Optional[list[SyncBoardSketchEdgeItem]] = None
    # 明確標示哪些白板的自由心智圖／分組框／便利貼集合參與差異比對（含被清空的容器）；None 時由節點／連線推導
    sketch_board_ids: Optional[list[Id]] = None
    # None＝封包不含文獻（舊備份、iPad 封包），覆蓋時要保留本機原有的；與「空資料＝文獻被清空」不同
    literature: Optional[SyncLiteratureBundle] = None
    # None＝舊封包不含心智圖節點，覆蓋時保留本機既有心智圖並修剪已消失白板的孤兒節點
    mind_nodes: Optional[list[SyncMindNodeItem]] = None
    # 差量封包明確標示哪些白板的心智圖有異動（包含節點被全數刪除的空心智圖）；None 時依 mind_nodes 推導
    mindmap_board_ids: Optional[list[Id]] = None
    # None＝舊封包不含刪除紀錄，覆蓋時保留本機墓碑並清掉與還原資料衝突者
    tombstones: Optional[list[SyncTombstoneItem]] = None
    # None＝舊封包或 iPad 封包不含行動軌跡，覆蓋時保留本機既有事件；空清單＝清空
    activity_events: Optional[list[SyncActivityEventItem]] = None
    # None＝舊封包或 iPad 封包不含計畫、任務、維持項與提醒，覆蓋時保留本機既有資料；四欄必須同進同出
    activity_plans: Optional[list["SyncActivityPlanItem"]] = None
    activity_tasks: Optional[list["SyncActivityTaskItem"]] = None
    activity_routines: Optional[list["SyncActivityRoutineItem"]] = None
    activity_routine_logs: Optional[list["SyncActivityRoutineLogItem"]] = None
    # None＝舊封包或 iPad 封包不含 3D 解剖標記點，覆蓋時保留本機既有標記；兩欄必須同進同出
    anatomy_pins: Optional[list["SyncAnatomyPinItem"]] = None
    anatomy_pin_cards: Optional[list["SyncAnatomyPinCardItem"]] = None

    @model_validator(mode="after")
    def _activity_plans_quad(self) -> "SyncPackage":
        fields = (self.activity_plans, self.activity_tasks, self.activity_routines, self.activity_routine_logs)
        if any(f is None for f in fields) and any(f is not None for f in fields):
            raise ValueError(
                "activity_plans、activity_tasks、activity_routines、activity_routine_logs 必須同時提供或同時省略"
            )
        return self

    @model_validator(mode="after")
    def _anatomy_pair(self) -> "SyncPackage":
        if (self.anatomy_pins is None) != (self.anatomy_pin_cards is None):
            raise ValueError("anatomy_pins 與 anatomy_pin_cards 必須同時提供或同時省略")
        return self

    @model_validator(mode="after")
    def _daily_pair(self) -> "SyncPackage":
        if (self.daily_streams is None) != (self.daily_stream_cards is None):
            raise ValueError("daily_streams 與 daily_stream_cards 必須同時提供或同時省略")
        return self

    @model_validator(mode="after")
    def _relation_pair(self) -> "SyncPackage":
        if (self.relation_patterns is None) != (self.card_relations is None):
            raise ValueError("relation_patterns 與 card_relations 必須同時提供或同時省略")
        return self

    @model_validator(mode="after")
    def _image_pair(self) -> "SyncPackage":
        if (self.board_images is None) != (self.board_image_links is None):
            raise ValueError("board_images 與 board_image_links 必須同時提供或同時省略")
        return self

    @model_validator(mode="after")
    def _sketch_pair(self) -> "SyncPackage":
        if (self.board_sketch_nodes is None) != (self.board_sketch_edges is None):
            raise ValueError("board_sketch_nodes 與 board_sketch_edges 必須同時提供或同時省略")
        return self


class SyncSaveFileRequest(BaseModel):
    target_path: str = Field(min_length=1, max_length=1000)


class SystemFilePickRequest(BaseModel):
    mode: str = Field("open", pattern="^(open|save)$")
    title: str = Field("選取檔案", max_length=200)
    initial_path: Optional[str] = Field(None, max_length=1000)
    default_name: Optional[str] = Field(None, max_length=255)


class SyncApplyRequest(BaseModel):
    card_ids_to_add: list[Id] = []
    card_ids_to_update: list[Id] = []
    tag_ids_to_add: list[Id] = []
    tag_ids_to_update: list[Id] = []
    card_tags_to_add: list[SyncCardTagItem] = []
    links_to_add: list[SyncLinkItem] = []
    board_cards_to_add: list[SyncBoardCardItem] = []
    # 原因：套用更新時要和「比對差異當下看到的電腦端 updated_at」做相等比較，才能偵測比對後被改動或刪除的卡片；key＝card_ids_to_update 內的卡片 id。
    card_expected_updated_at: dict[str, Id] = {}
    daily_stream_ids_to_add: list[Id] = []
    daily_stream_ids_to_update: list[Id] = []
    daily_stream_expected_updated_at: dict[str, Id] = {}
    daily_stream_cards_to_add: list[SyncDailyStreamCardItem] = []
    mind_node_ids_to_add: list[Id] = []
    mind_node_ids_to_update: list[Id] = []
    mind_node_expected_updated_at: dict[str, Id] = {}
    mindmap_title_board_ids_to_update: list[Id] = []
    links_to_update: list[SyncLinkItem] = []
    mindmap_board_ids_to_apply: list[Id] = []
    mindmap_expected_updated_at: dict[str, str] = {}
    sketch_board_ids_to_apply: list[Id] = []
    sketch_expected_versions: dict[str, str] = {}
    tombstones_to_apply: list[SyncTombstoneItem] = []
    package: SyncPackage


class PatternFamily(str, Enum):
    """關係句型的導引分類。值必須與前端 types.ts 的 PatternFamily、種子腳本一致；資料庫不設 CHECK，只由此列舉把關。"""

    FAILURE = "failure"  # 失效與承載
    CONSTRAINT = "constraint"  # 卡住與限制
    FEEDBACK = "feedback"  # 回饋與調節
    CHANGE = "change"  # 變化的形狀
    EVIDENCE = "evidence"  # 判讀與證據


class RelationPatternCreate(BaseModel):
    label: Name
    template: str = Field(max_length=1000)
    bridge_tag_id: Id
    note: str = Field("", max_length=1000)
    family: Optional[PatternFamily] = None


class RelationPatternPatch(BaseModel):
    label: Optional[Name] = None
    template: Optional[str] = Field(None, max_length=1000)
    note: Optional[str] = Field(None, max_length=1000)
    family: Optional[PatternFamily] = None  # None＝不變更；目前不支援清回未分類


class CardRelationPut(BaseModel):
    pattern_id: Optional[Id] = None
    role_a: str = Field("", max_length=1000)
    role_b: str = Field("", max_length=1000)
    result: str = Field("", max_length=1000)
    free_sentence: str = Field("", max_length=1000)


class LiteratureCreate(BaseModel):
    title: str = Field("", max_length=500)
    body: str = Field("", max_length=LITERATURE_BODY_MAX)
    author: str = Field("", max_length=500)  # 作者／來源說明
    url: str = Field("", max_length=2000, pattern=LITERATURE_URL_PATTERN)
    captured_on: str = Field("", pattern=LITERATURE_DATE_PATTERN)  # 空字串＝未填
    collection_id: Optional[Id] = None  # 建立時順便放進這個收藏夾


class LiteraturePatch(BaseModel):
    title: Optional[str] = Field(None, max_length=500)
    body: Optional[str] = Field(None, max_length=LITERATURE_BODY_MAX)
    author: Optional[str] = Field(None, max_length=500)
    url: Optional[str] = Field(None, max_length=2000, pattern=LITERATURE_URL_PATTERN)
    captured_on: Optional[str] = Field(None, pattern=LITERATURE_DATE_PATTERN)
    expected_updated_at: str


class LiteratureCollectionCreate(BaseModel):
    name: Name


class LiteratureCollectionPatch(BaseModel):
    name: Name


class CardLiteraturePut(BaseModel):
    literature_id: Id
    locator: str = Field("", max_length=200)  # 頁碼、章節、影片時間點等自由文字；空字串＝整份


class LiteratureCitationPatch(BaseModel):
    locator: str = Field(max_length=200)


class DailyStreamCreate(BaseModel):
    day: str = Field(min_length=10, max_length=10)  # YYYY-MM-DD，真假由 daily.py 驗證
    kind: DailyStreamKind = DailyStreamKind.CARD
    title: str = Field("", max_length=500)
    review_text: str = Field("", max_length=DAILY_TEXT_MAX)


class DailyStreamPatch(BaseModel):
    title: Optional[str] = Field(None, max_length=500)
    recall_text: Optional[str] = Field(None, max_length=DAILY_TEXT_MAX)
    review_text: Optional[str] = Field(None, max_length=DAILY_TEXT_MAX)
    expected_updated_at: str


class DailyStreamUnlock(BaseModel):
    recall_text: str = Field(max_length=DAILY_TEXT_MAX)  # 空字串＝略過盲寫
    expected_updated_at: str


class DailyStreamFinish(BaseModel):
    review_text: str = Field(max_length=DAILY_TEXT_MAX)
    expected_updated_at: str


class DailyStreamVersion(BaseModel):
    expected_updated_at: str


class PlanHorizon(str, Enum):
    SHORT = "short"
    MID = "mid"
    LONG = "long"


class PlanStatus(str, Enum):
    ACTIVE = "active"
    COMPLETED = "completed"
    ARCHIVED = "archived"


class TaskCadence(str, Enum):
    MONTH = "month"
    WEEK = "week"
    DAY = "day"


class TaskStatus(str, Enum):
    TODO = "todo"
    DONE = "done"
    DROPPED = "dropped"


class ActivityPlanCreate(BaseModel):
    title: Name
    horizon: PlanHorizon = PlanHorizon.SHORT
    target_day: str = Field("", pattern=LITERATURE_DATE_PATTERN)


class ActivityPlanPatch(BaseModel):
    title: Optional[Name] = None
    horizon: Optional[PlanHorizon] = None
    target_day: Optional[str] = Field(None, pattern=LITERATURE_DATE_PATTERN)
    status: Optional[PlanStatus] = None


class ActivityPlanReset(BaseModel):
    title: Optional[Name] = None
    horizon: Optional[PlanHorizon] = None
    target_day: Optional[str] = Field(None, pattern=LITERATURE_DATE_PATTERN)
    carry_over_todos: bool = True


REMIND_TIME_PATTERN = r"^([01]\d|2[0-3]):[0-5]\d$"


class ActivityTaskCreate(BaseModel):
    title: Name
    cadence: TaskCadence = TaskCadence.DAY
    period_key: str = Field(min_length=7, max_length=10)
    plan_id: Optional[Id] = None
    remind_at: Optional[str] = Field(None, max_length=64)


class ActivityTaskPatch(BaseModel):
    title: Optional[Name] = None
    plan_id: Optional[Id] = None
    period_key: Optional[str] = Field(None, min_length=7, max_length=10)
    status: Optional[TaskStatus] = None
    remind_at: Optional[str] = Field(None, max_length=64)
    remind_acked: Optional[bool] = None


class ActivityRoutineCreate(BaseModel):
    plan_id: Id
    title: Name
    remind_time: Optional[str] = Field(None, pattern=REMIND_TIME_PATTERN)


class ActivityRoutinePatch(BaseModel):
    title: Optional[Name] = None
    archived: Optional[bool] = None
    remind_time: Optional[str] = Field(None, pattern=REMIND_TIME_PATTERN)
    remind_acked_day: Optional[str] = Field(None, min_length=10, max_length=10)
    remind_snooze_until: Optional[str] = Field(None, max_length=64)


class ActivityRoutineToggle(BaseModel):
    day: str = Field(min_length=10, max_length=10)
    done: bool


def _validate_iso_timestamp(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    try:
        # CONTRACT: 與讀取端 parse_utc_iso 採相同解析標準（將 Z 轉 +00:00 並接受無時區字串），確保系統已寫出的備份絕不被拒。來源: activity.py::parse_utc_iso；守護: tests/test_sync_activity_plans.py::test_sync_overwrite_rejects_invalid_activity_payload_and_rolls_back
        datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("不是有效的 ISO-8601 時間格式") from None
    return v


def _validate_iso_day(v: Optional[str], allow_empty: bool = False) -> Optional[str]:
    if v is None:
        return None
    if allow_empty and v == "":
        return ""
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        raise ValueError("日期格式必須為 YYYY-MM-DD")
    try:
        date.fromisoformat(v)
    except ValueError:
        raise ValueError("不是有效的日曆日期") from None
    return v


def _validate_task_period(cadence: TaskCadence, val: str) -> None:
    if cadence == TaskCadence.DAY:
        _validate_iso_day(val, allow_empty=False)
    elif cadence == TaskCadence.MONTH:
        m = re.fullmatch(r"(\d{4})-(\d{2})", val)
        if not m or not (1 <= int(m.group(2)) <= 12):
            raise ValueError("月任務週期格式必須為 YYYY-MM")
    else:
        m = re.fullmatch(r"(\d{4})-W(\d{2})", val)
        if not m:
            raise ValueError("週任務週期格式必須為 YYYY-Www")
        try:
            date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1)
        except ValueError:
            raise ValueError("週任務週次無效") from None


class SyncActivityPlanItem(BaseModel):
    id: Id
    title: Name
    horizon: PlanHorizon
    status: PlanStatus = PlanStatus.ACTIVE
    target_day: str = Field("", pattern=LITERATURE_DATE_PATTERN)
    created_at: str
    closed_at: Optional[str] = None

    @field_validator("target_day")
    @classmethod
    def _check_target_day(cls, v: str) -> str:
        res = _validate_iso_day(v, allow_empty=True)
        return res if res is not None else ""

    @model_validator(mode="after")
    def _check_status_closed(self) -> "SyncActivityPlanItem":
        # CONTRACT: 與 db.py::ACTIVITY_TABLES_DDL 的 activity_plans CHECK 一致，違反時於驗證層回 422。來源: db.py::ACTIVITY_TABLES_DDL；守護: schemas.py::SyncActivityPlanItem._check_status_closed
        if (self.status == PlanStatus.ACTIVE) != (self.closed_at is None):
            raise ValueError("active 計畫的 closed_at 必須為空，非 active 計畫必須提供 closed_at")
        return self


class SyncActivityTaskItem(BaseModel):
    id: Id
    plan_id: Optional[Id] = None
    title: Name
    cadence: TaskCadence
    period_key: str = Field(min_length=7, max_length=10)
    original_period: str = Field(min_length=7, max_length=10)
    postpone_count: int = Field(0, ge=0)
    status: TaskStatus = TaskStatus.TODO
    created_at: str
    completed_at: Optional[str] = None
    remind_at: Optional[str] = Field(None, max_length=64)
    remind_acked_at: Optional[str] = Field(None, max_length=64)

    @field_validator("remind_at", "remind_acked_at")
    @classmethod
    def _check_remind_iso(cls, v: Optional[str]) -> Optional[str]:
        return _validate_iso_timestamp(v)

    @model_validator(mode="after")
    def _check_task_invariants(self) -> "SyncActivityTaskItem":
        # CONTRACT: 與 db.py::ACTIVITY_TABLES_DDL 的 activity_tasks CHECK 一致，違反時於驗證層回 422。來源: db.py::ACTIVITY_TABLES_DDL；守護: schemas.py::SyncActivityTaskItem._check_task_invariants
        if (self.status == TaskStatus.DONE) != (self.completed_at is not None):
            raise ValueError("done 任務必須提供 completed_at，非 done 任務的 completed_at 必須為空")
        _validate_task_period(self.cadence, self.period_key)
        _validate_task_period(self.cadence, self.original_period)
        return self


class SyncActivityRoutineItem(BaseModel):
    id: Id
    plan_id: Id
    title: Name
    created_at: str
    archived_at: Optional[str] = None
    remind_time: Optional[str] = Field(None, pattern=REMIND_TIME_PATTERN)
    remind_acked_day: Optional[str] = None
    remind_snooze_until: Optional[str] = Field(None, max_length=64)

    @field_validator("remind_acked_day")
    @classmethod
    def _check_acked_day(cls, v: Optional[str]) -> Optional[str]:
        return _validate_iso_day(v, allow_empty=False)

    @field_validator("remind_snooze_until")
    @classmethod
    def _check_snooze_iso(cls, v: Optional[str]) -> Optional[str]:
        return _validate_iso_timestamp(v)


class SyncActivityRoutineLogItem(BaseModel):
    routine_id: Id
    day: str
    completed_at: str

    @field_validator("day")
    @classmethod
    def _check_log_day(cls, v: str) -> str:
        res = _validate_iso_day(v, allow_empty=False)
        assert res is not None
        return res


# ============================================================
# 3D 解剖標記點（激痛點／Stecco CC 點／穴道）
# @depends-on db.py::ANATOMY_TABLES_DDL / anatomy.py / frontend anatomyTypes.ts::AnatomyPinWire
# ============================================================
AnatomyPinId = Annotated[str, StringConstraints(min_length=1, max_length=128)]


class AnatomyLayerId(str, Enum):
    SKIN = "skin"
    SKELETON = "skeleton"
    MUSCLES = "muscles"
    LIGAMENTS = "ligaments"
    NERVES = "nerves"
    BRAIN_SENSE = "brain_sense"


class AnatomyPinLayerType(str, Enum):
    TRP = "trp"
    CC = "cc"
    ACUPOINT = "acupoint"


class AnatomyPinSide(str, Enum):
    RIGHT = "r"
    LEFT = "l"
    MID = "mid"


class AnatomyPinStatus(str, Enum):
    PENDING = "pending"
    PLACED = "placed"


class ReferredPainLevel(str, Enum):
    ESSENTIAL = "essential"
    SPILLOVER = "spillover"
    ERASE = "erase"


class CunFromEnd(str, Enum):
    A = "A"
    B = "B"


class CunUnitMode(str, Enum):
    CUN = "cun"
    CM = "cm"
    RATIO = "ratio"


class ReferredPainSpot(BaseModel):
    position: tuple[Coord, Coord, Coord]
    radius: Size
    level: ReferredPainLevel = ReferredPainLevel.ESSENTIAL
    stroke_id: Optional[int] = Field(None, ge=0)


class CunMeasurementRef(BaseModel):
    landmark_a_name: str = Field("", max_length=200)
    landmark_a_pos: tuple[Coord, Coord, Coord]
    landmark_b_name: str = Field("", max_length=200)
    landmark_b_pos: tuple[Coord, Coord, Coord]
    total_cun: Size
    offset_cun: Annotated[float, Field(ge=0, allow_inf_nan=False)]
    from_end: CunFromEnd = CunFromEnd.A
    unit_mode: CunUnitMode = CunUnitMode.RATIO
    cm_per_cun: Optional[Size] = None
    distance_cm: Optional[Annotated[float, Field(ge=0, allow_inf_nan=False)]] = None
    ratio_numerator: Optional[Annotated[float, Field(ge=0, allow_inf_nan=False)]] = None
    ratio_denominator: Optional[Size] = None
    note: str = Field("", max_length=1000)


class AnatomyPinUpsert(BaseModel):
    seed_code: Optional[str] = Field(None, max_length=128)
    layer_type: AnatomyPinLayerType
    label: Name
    side: AnatomyPinSide = AnatomyPinSide.RIGHT
    status: AnatomyPinStatus = AnatomyPinStatus.PLACED
    position: Optional[tuple[Coord, Coord, Coord]] = None
    normal: Optional[tuple[Coord, Coord, Coord]] = None
    anchor_system: AnatomyLayerId = AnatomyLayerId.MUSCLES
    mesh_name: str = Field("", max_length=300)
    sequence_codes: list[Annotated[str, StringConstraints(min_length=1, max_length=32)]] = Field(
        default_factory=list, max_length=32
    )
    # CONTRACT: 單肌轉移痛點數上限必須與前端常數一致。來源: frontend/src/features/anatomy/anatomyTypes.ts::MAX_REFERRED_SPOTS；守護: 無（此契約缺少守護）
    referred_zones: list[ReferredPainSpot] = Field(default_factory=list, max_length=256)
    cun_ref: Optional[CunMeasurementRef] = None
    localization_note: str = Field("", max_length=2000)
    # None＝不變動既有卡片綁定；傳陣列（含空陣列）則以該清單覆蓋此點位的卡片綁定
    card_ids: Optional[list[Id]] = Field(None, max_length=200)

    @model_validator(mode="after")
    def _check_placed_position(self) -> "AnatomyPinUpsert":
        if self.status == AnatomyPinStatus.PLACED and self.position is None:
            raise ValueError("已定位點位（placed）必須提供有效 3D 座標 position")
        return self


class AnatomyPinImportItem(AnatomyPinUpsert):
    id: AnatomyPinId
    updated_at: Optional[str] = Field(None, max_length=64)


class AnatomyPinsImportRequest(BaseModel):
    pins: list[AnatomyPinImportItem] = Field(max_length=2000)


class SyncAnatomyPinItem(BaseModel):
    id: AnatomyPinId
    seed_code: Optional[str] = Field(None, max_length=128)
    layer_type: AnatomyPinLayerType
    label: Name
    side: AnatomyPinSide = AnatomyPinSide.RIGHT
    status: AnatomyPinStatus = AnatomyPinStatus.PLACED
    pos_x: Optional[Coord] = None
    pos_y: Optional[Coord] = None
    pos_z: Optional[Coord] = None
    normal_x: Optional[Coord] = None
    normal_y: Optional[Coord] = None
    normal_z: Optional[Coord] = None
    anchor_system: AnatomyLayerId = AnatomyLayerId.MUSCLES
    mesh_name: str = Field("", max_length=300)
    sequence_codes: str = "[]"
    referred_zones: str = "[]"
    cun_ref: Optional[str] = None
    localization_note: str = Field("", max_length=2000)
    updated_at: str

    @model_validator(mode="after")
    def _check_sync_coords(self) -> "SyncAnatomyPinItem":
        pos = (self.pos_x, self.pos_y, self.pos_z)
        if any(v is not None for v in pos) and any(v is None for v in pos):
            raise ValueError("pos_x／pos_y／pos_z 必須同時有值或同時為空")
        norm = (self.normal_x, self.normal_y, self.normal_z)
        if any(v is not None for v in norm) and any(v is None for v in norm):
            raise ValueError("normal_x／normal_y／normal_z 必須同時有值或同時為空")
        if self.status == AnatomyPinStatus.PLACED and self.pos_x is None:
            raise ValueError("已定位點位（placed）必須包含座標")
        return self


class SyncAnatomyPinCardItem(BaseModel):
    pin_id: AnatomyPinId
    card_id: Id
    created_at: str


SyncPackage.model_rebuild()


