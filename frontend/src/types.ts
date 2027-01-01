export type Axis = "location" | "domain" | "type" | "concept" | "free";
export type CardType = "untyped" | "concept" | "mechanism" | "hypothesis" | "method" | "case" | "source" | "question";
export type CurationStatus = "inbox" | "curated";

export const CARD_TYPE_LABELS: Record<CardType, string> = {
  untyped: "未指定型態",
  concept: "概念",
  mechanism: "機制／過程",
  hypothesis: "主張／假說",
  method: "方法／技術",
  case: "案例",
  source: "來源",
  question: "問題",
};

export const DEFAULT_FACETS = [
  "結構／實體",
  "功能／過程",
  "問題／現象",
  "方法／工具",
  "屬性／原則",
] as const;

export type FacetName = (typeof DEFAULT_FACETS)[number];

export interface FacetGuide {
  name: FacetName;
  role: string;
  essence: string;
  criterion: string;
  examples: string;
  color: string;
}

export const FACET_GUIDES: Record<FacetName, FacetGuide> = {
  "結構／實體": {
    name: "結構／實體",
    role: "靜態載體",
    essence: "系統中客觀存在的部位、硬體、組件、資料結構或作用對象。若把時間暫停，它依然存在於某處。",
    criterion: "它是事件發生的場所、零件、組件或被操作的實體對象嗎？",
    examples: "身體：橫膈膜、肩胛骨、胸椎｜軟體：SQLite、IndexedDB、DOM｜策略：期貨合約、底池 (Pot)",
    color: "#2563eb",
  },
  "功能／過程": {
    name: "功能／過程",
    role: "動態運作",
    essence: "結構所具備的「正常職責／能力」，或隨時間展開的「運作機制、階段與狀態變化」。",
    criterion: "它是在描述系統如何正常運作、某項生理／運算能力，或某個時間階段的動作嗎？",
    examples: "身體：吸氣、離心收縮、腹內壓調節｜軟體：非同步渲染、樂觀鎖｜策略：均值回歸、資金輪動",
    color: "#059669",
  },
  "問題／現象": {
    name: "問題／現象",
    role: "異常與表現",
    essence: "系統偏離預期時的失能、症狀、代償、錯誤狀態，或觀察到的特殊現象。",
    criterion: "它是需要被解釋、被除錯或被改善的異常現象、症狀、瓶頸或錯誤嗎？",
    examples: "身體：肩頸代償、翼狀肩胛、拉扯感｜軟體：版本衝突、記憶體洩漏｜策略：最大回撤 (MDD)、波動率暴增",
    color: "#d97706",
  },
  "方法／工具": {
    name: "方法／工具",
    role: "人為手段",
    essence: "我們主動施加於系統，用來「觀測、評估、測試、治療、訓練或最佳化」的技術、演算法與工具。",
    criterion: "它是我們用來「檢測問題」或「改變系統狀態」的人為技術、測試、演算法或工具嗎？",
    examples: "身體：呼吸訓練、關節活動度測試｜軟體：正規表達式、力導向演算法｜策略：動態波動率調整、GTO 策略",
    color: "#7c3aed",
  },
  "屬性／原則": {
    name: "屬性／原則",
    role: "抽象尺度與法則",
    essence: "用來衡量系統的「指標、物理／數學性質」，或跨領域的「底層理論、公理與設計原則」。",
    criterion: "它既不是具體零件也不是操作方法，而是用來「衡量狀態的指標／性質」或「底層法則」嗎？",
    examples: "身體：張力、活動度、力偶關係｜軟體：冪等性、原子性、時間複雜度｜策略：期望值 (EV)、賠率、隱含波動率",
    color: "#0891b2",
  },
};

export const FACET_ELIMINATION_STEPS: {
  step: number;
  question: string;
  targetFacet: FacetName;
  tip: string;
}[] = [
  {
    step: 1,
    question: "它是我們「主動拿來用」的技術、測試、處方或工具嗎？",
    targetFacet: "方法／工具",
    tip: "例：「深蹲」若當作評估動作或訓練處方 ➔ 選【方法／工具】；若分析下蹲動作階段本身 ➔ 往步驟 4。",
  },
  {
    step: 2,
    question: "它是在描述「出狀況、失衡、代償或需要解決的異常表現」嗎？",
    targetFacet: "問題／現象",
    tip: "例：「呼吸輔助肌過度活化」雖是動態過程，但本質是異常代償表現 ➔ 優先選【問題／現象】。",
  },
  {
    step: 3,
    question: "它是看得見摸得著（或架構中明確存在）的「部位、組件、資料載體」嗎？",
    targetFacet: "結構／實體",
    tip: "把時間暫停依然存在的客觀組件或部位 ➔ 選【結構／實體】。",
  },
  {
    step: 4,
    question: "它是在描述「隨時間發生的動態變化或正常運作職責」嗎？",
    targetFacet: "功能／過程",
    tip: "系統正常的運作階段、動作過程或生理／運算職責 ➔ 選【功能／過程】。",
  },
  {
    step: 5,
    question: "以上皆非，它是某種「程度、指標、性質或抽象定律」嗎？",
    targetFacet: "屬性／原則",
    tip: "注意：若只是「當下還沒想清楚」，請維持【未指定（待定）】，避免把未定概念塞進屬性／原則。",
  },
];

// 值必須等於後端 relation_types.py 的 RELATION_TYPE_KEYS（逐項同序）：
// 前 14 項與知識庫 RELATION_TAXONOMY 同文，後 3 項是 cardnote 擴充（支持、反駁＝論證立場；實例＝舊 instance_of）
export const RELATION_TYPES = [
  "依賴",
  "延伸",
  "包含",
  "類比",
  "互補",
  "應用於",
  "導致",
  "改善",
  "張力",
  "取代",
  "限制",
  "鄰接",
  "指標於",
  "保護性限制",
  "支持",
  "反駁",
  "實例",
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];
export type LinkStatus = "confirmed" | "hypothesis";

export const RELATION_LABELS: Record<RelationType, string> = {
  依賴: "依賴",
  延伸: "延伸／補充",
  包含: "包含",
  類比: "類比",
  互補: "互補",
  應用於: "應用於",
  導致: "導致",
  改善: "改善",
  張力: "張力（權衡／拮抗）",
  取代: "取代",
  限制: "限制",
  鄰接: "鄰接",
  指標於: "指標於",
  保護性限制: "保護性限制",
  支持: "支持",
  反駁: "反駁",
  實例: "是……的實例",
};

// 對稱類型沒有方向（與後端 SYMMETRIC_TYPES 同）：畫圖時不畫箭頭，資料庫只存 source_id < target_id 一種寫法
export const SYMMETRIC_RELATIONS: ReadonlySet<RelationType> = new Set<RelationType>(["類比", "互補", "鄰接", "張力"]);

// 與後端 CARD_RELATION_TYPES 的 category／is_tension 同文
export const RELATION_CATEGORIES: Record<RelationType, { category: string; isTension: boolean }> = {
  依賴: { category: "dependency", isTension: false },
  延伸: { category: "hierarchy", isTension: false },
  包含: { category: "hierarchy", isTension: false },
  類比: { category: "similarity", isTension: false },
  互補: { category: "complementary", isTension: false },
  應用於: { category: "application", isTension: false },
  導致: { category: "causality", isTension: false },
  改善: { category: "enhancement", isTension: false },
  張力: { category: "tension", isTension: true },
  取代: { category: "tension", isTension: true },
  限制: { category: "tension", isTension: true },
  鄰接: { category: "spatial", isTension: false },
  指標於: { category: "evidential", isTension: false },
  保護性限制: { category: "compensatory", isTension: false },
  支持: { category: "stance", isTension: false },
  反駁: { category: "stance", isTension: false },
  實例: { category: "instantiation", isTension: false },
};

// 顏色是暫定值：沿用舊六種的顏色，新增的依類別挑色，之後可依畫面調整
export const RELATION_COLORS: Record<RelationType, string> = {
  依賴: "#64748b",
  延伸: "#2f6fed",
  包含: "#1d4ed8",
  類比: "#0ea5e9",
  互補: "#14b8a6",
  應用於: "#0891b2",
  導致: "#d97706",
  改善: "#65a30d",
  張力: "#e11d48",
  取代: "#be123c",
  限制: "#9f1239",
  鄰接: "#94a3b8",
  指標於: "#8b5cf6",
  保護性限制: "#ca8a04",
  支持: "#16a34a",
  反駁: "#dc2626",
  實例: "#7c3aed",
};

export const LINK_STATUS_LABELS: Record<LinkStatus, string> = {
  confirmed: "已確認",
  hypothesis: "待驗證假說",
};

export interface CardLink {
  id: string;
  title: string;
  source_id?: string;
  target_id?: string;
  direction?: "outgoing" | "incoming";
  relation_type?: RelationType;
  status?: LinkStatus;
  reason?: string;
}

export interface BoardLink {
  source_id: string;
  target_id: string;
  card_a?: string;
  card_b?: string;
  relation_type: RelationType;
  status: LinkStatus;
  reason: string;
}

export interface BoardGroup {
  id: string;
  board_id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  created_at?: string;
}

export interface BoardNote {
  id: string;
  board_id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h?: number; // 後端一定有值；只有舊的 Dexie 資料沒有，前端視為預設高度
  color: string;
  created_at?: string;
}

// 白板／自由心智圖草稿容器類型（必須等於後端 schemas.BoardKind）
export type BoardKind = "board" | "sketch";

// 頭腦風暴分支格與視覺連線（獨立於靈感筆記 boardNote 與語意 links；值必須等於後端 schemas.py）
export type SketchNodeRole = "idea" | "goal" | "action" | "question" | "risk" | "decision" | "junction";
export type SketchNodeStyle = "box" | "minimal";
export type SketchEndpointKind = "sketch" | "card" | "group";
export type SketchLineStyle = "smoothstep" | "straight" | "bezier";

export const SKETCH_TEXT_MAX = 1000;
export const SKETCH_LABEL_MAX = 80;
export const SKETCH_DEFAULT_W = 240;
export const SKETCH_DEFAULT_H = 76;
export const SKETCH_JUNCTION_SIZE = 14;
export const SKETCH_COLORS = ["slate", "blue", "green", "amber", "red", "purple"] as const;

export const SKETCH_ROLE_ORDER: readonly Exclude<SketchNodeRole, "junction">[] = [
  "idea",
  "goal",
  "action",
  "question",
  "risk",
  "decision",
];

export const SKETCH_ROLE_META: Record<
  SketchNodeRole,
  { label: string; short: string; icon: string; defaultColor: string; accent: string }
> = {
  idea: { label: "想法", short: "想法", icon: "💡", defaultColor: "slate", accent: "#64748b" },
  goal: { label: "目標", short: "目標", icon: "🎯", defaultColor: "blue", accent: "#3b82f6" },
  action: { label: "行動待辦", short: "行動", icon: "☑", defaultColor: "green", accent: "#10b981" },
  question: { label: "疑問", short: "疑問", icon: "❓", defaultColor: "amber", accent: "#f59e0b" },
  risk: { label: "風險", short: "風險", icon: "⚠", defaultColor: "red", accent: "#ef4444" },
  decision: { label: "決策", short: "決策", icon: "◆", defaultColor: "purple", accent: "#8b5cf6" },
  junction: { label: "匯流點", short: "", icon: "", defaultColor: "slate", accent: "#64748b" },
};

export const SKETCH_LINE_STYLE_LABELS: Record<SketchLineStyle, string> = {
  smoothstep: "折線",
  straight: "直線",
  bezier: "曲線",
};

export interface BoardSketchNode {
  id: string;
  board_id: string;
  text: string;
  role: SketchNodeRole;
  style: SketchNodeStyle;
  color: string;
  done: 0 | 1;
  x: number;
  y: number;
  w: number;
  h: number;
  created_at: string;
  updated_at: string;
}

export interface BoardSketchEdge {
  id: string;
  board_id: string;
  source_kind: SketchEndpointKind;
  source_id: string;
  target_kind: SketchEndpointKind;
  target_id: string;
  line_style: SketchLineStyle;
  label: string;
  created_at: string;
  updated_at: string;
}

export interface BoardSketchBranchResult {
  junction: BoardSketchNode;
  child: BoardSketchNode;
  edge_updated: BoardSketchEdge;
  edges_created: BoardSketchEdge[];
}

export interface BoardSketchTransferResult {
  transferred: boolean;
  mode: "transfer" | "promote";
  target_board_id: string;
  moved_nodes: number;
  moved_edges: number;
  moved_groups: number;
  moved_notes: number;
  dropped_edges: number;
  source_deleted: boolean;
}

// 白板圖片（僅電腦端）：圖檔在媒體庫，這裡只存 media_id＋位置＋大小＋裁切。
// 裁切是相對原圖的 0–1 比例（非破壞式）：w／h 是「裁切後」的顯示大小，其長寬比必須等於裁切區域的長寬比。
// 欄位必須等於後端 db.py::BOARD_IMAGES_DDL
export interface BoardImage {
  id: string;
  board_id: string;
  media_id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  crop_x: number;
  crop_y: number;
  crop_w: number;
  crop_h: number;
  created_at: string;
}
// 圖片與卡片的純視覺連線：無方向、無類型；只屬於圖片所在的白板
export interface BoardImageLink {
  image_id: string;
  card_id: string;
}

// 白板上的文獻節點（參照）：只有 x/y/w/h/z 是白板自己的，title/author/snippet 來自文獻庫現況
export interface BoardLiterature {
  literature_id: string;
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  z: number;
  title: string;
  author: string;
  snippet: string;
  updated_at: string;
}

export interface Tag {
  id: string;
  name: string;
  axis: Axis;
  facet?: string | null;
  definition?: string;
  parent_id: string | null;
  aliases?: string[];
}
export interface TagsResponse {
  tags: Tag[];
  unclassified_count: number;
  inbox_count?: number;
}
export interface TagResolveResponse {
  status: "exact_tag" | "exact_alias" | "ambiguous" | "similar" | "not_found";
  matched_alias?: string;
  tag: Tag | null;
  candidates: Tag[];
}
export interface Warning {
  code: string;
  ids: string[];
}
export interface CardDetail {
  id: string;
  title: string;
  body: string;
  card_type?: CardType;
  curation_status?: CurationStatus;
  file_path?: string | null;
  file_hash?: string | null;
  file_mtime?: number | null;
  updated_at: string;
  created_at: string;
  sources?: string[]; // 出處（多筆）；舊資料沒有此欄時視為 []
  tags: Tag[];
  links: CardLink[];
  // created_at／updated_at 僅電腦端匯出會帶；沒有＝iPad 封包或舊備份，電腦端覆蓋時沿用本機同一塊白板的時間戳（iPad 匯出不帶，避免把已被重設的時間蓋過電腦端的）
  boards: { id: string; name: string; created_at?: string; updated_at?: string }[];
  // z＝疊放順序
  warnings: Warning[];
}

export interface FileSyncResult {
  success: boolean;
  file_path: string;
  file_hash: string;
  mtime: number;
  has_backup: boolean;
  message: string;
}
export interface CardSummary {
  id: string;
  title: string;
  snippet: string;
  card_type?: CardType;
  curation_status?: CurationStatus;
  tags?: { id: string; name: string; axis: Axis; facet?: string | null }[];
  updated_at: string;
}

export interface ConceptGraphNode {
  id: string;
  name: string;
  axis: Axis;
  facet?: string | null;
  definition?: string;
  parent_id: string | null;
  aliases?: string[];
  card_count: number;
  is_bridge?: boolean;
}

export interface ConceptGraphEdge {
  source_id: string;
  target_id: string;
  co_count: number;
  jaccard: number;
}

export interface ConceptGraphResponse {
  nodes: ConceptGraphNode[];
  edges: ConceptGraphEdge[];
  hidden_edges: ConceptGraphEdge[];
}
// 問題白板：一塊問題白板＝一塊普通白板加這組欄位；一般白板沒有（undefined 或 null）。
// 值必須等於後端 schemas.QuestionKind／QuestionStatus。Dexie 沒有問題白板，不會有此欄
export type QuestionKind = "question" | "idea";
export type QuestionStatus = "open" | "splitting" | "concluded";
export interface BoardQuestion {
  parent_board_id: string | null; // null 只會出現在已封存的根節點
  kind: QuestionKind;
  status: QuestionStatus;
  reason: string; // 為什麼從母白板拆出這個問題
  x: number; // 以下四個是這個問題節點在「母白板畫布」上的座標與大小
  y: number;
  w: number;
  h: number;
  archived_at: string | null;
  archive_reason: string;
  archive_path: string; // 封存當下的完整路徑文字快照，例如「母白板 / 1 / 1A」
  created_at: string;
}
// 母白板畫布上的子問題節點（get_board 的 questions）；item_count＝卡片＋文獻＋靈感筆記
export interface BoardQuestionNode {
  board_id: string;
  name: string;
  kind: QuestionKind;
  status: QuestionStatus;
  reason: string;
  x: number;
  y: number;
  w: number;
  h: number;
  child_count: number;
  card_count: number;
  literature_count: number;
  note_count: number;
  item_count: number;
}
// 問題導航器的「一頁」（後端 get_question_page）。self 可能是一般白板：此時 kind／status／x／y／w／h／reason 為 null
export interface QuestionPageSelf {
  board_id: string;
  name: string;
  kind: QuestionKind | null;
  status: QuestionStatus | null;
  reason: string | null;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  child_count: number;
  card_count: number;
  literature_count: number;
  note_count: number;
  item_count: number;
}
export interface QuestionPage {
  self: QuestionPageSelf;
  children: BoardQuestionNode[]; // 直接子問題，依建立順序，不含已封存者
  path: { id: string; name: string }[]; // 祖先，由最上層到母白板，不含自己
  archived: boolean;
}
// 問題白板之間的人工關聯（與 parent_board_id 的思考路徑分開）。值必須等於後端 schemas 的 QuestionRelationType
// related／analogy／contradicts 沒有方向；extends（來源延伸目標）、supports（來源支持目標）有方向。順序必須等於後端 schemas.QuestionRelationType
export const QUESTION_RELATION_TYPES = ["related", "analogy", "extends", "supports", "contradicts"] as const;
export type QuestionRelationType = (typeof QUESTION_RELATION_TYPES)[number];
export const QUESTION_RELATION_LABELS: Record<QuestionRelationType, string> = {
  related: "相關",
  analogy: "類比",
  extends: "延伸",
  supports: "支持",
  contradicts: "矛盾",
};
// 有方向的類型（與後端 schemas.QUESTION_DIRECTED_TYPES、db.py 的 CHECK 同）
export const QUESTION_DIRECTED_RELATIONS: ReadonlySet<QuestionRelationType> = new Set<QuestionRelationType>(["extends", "supports"]);
// 後端 GET /boards/{id}/relations 的一列，已換算成「相對於這塊白板」：outgoing＝這塊支持對方，incoming＝對方支持這塊
export interface QuestionRelation {
  id: string;
  other_board_id: string;
  other_name: string;
  relation_type: QuestionRelationType;
  direction: "outgoing" | "incoming" | "symmetric";
  archived: boolean; // 對方是已封存的問題：保留顯示，但不在 boards 清單裡
}
// 後端 GET /question-relations 的一列（資料庫原樣）：有方向的類型是 board_a → board_b；對稱類型 board_a < board_b
export interface QuestionRelationEdge {
  id: string;
  board_a: string;
  board_b: string;
  relation_type: QuestionRelationType;
}
export interface BoardSummary {
  id: string;
  name: string;
  kind?: BoardKind;
  mindmap_title?: string;
  card_count: number;
  sketch_node_count?: number;
  sketch_edge_count?: number;
  question?: BoardQuestion | null;
}
// 白板自己擁有、刪除時會隨白板消失的內容；卡片與文獻本體不在其中
export interface BoardContents {
  images: number; // 圖片的擺放位置（圖檔留在媒體庫，由清理媒體回收）
  cards: number; // 卡片的擺放位置
  literatures: number; // 文獻的擺放位置
  notes: number; // 靈感筆記（文字會消失）
  groups: number;
  mind_nodes: number; // 心智圖節點
  sketch_nodes?: number;
  sketch_edges?: number;
}
export interface BoardDeletePreview {
  id: string;
  name: string;
  is_question: boolean;
  archived: boolean;
  contents: BoardContents;
  descendants: { id: string; name: string; parent_board_id: string | null; depth: number; archived: boolean; contents: BoardContents }[];
}
export interface ArchivedQuestion {
  id: string;
  name: string;
  question: BoardQuestion;
  contents: BoardContents;
  descendant_count: number;
}
// block＝擋下；subtree＝整支一起處理；promote＝子問題改掛到被刪問題的母白板
export type BoardChildrenMode = "block" | "subtree" | "promote";
export interface BoardCard {
  card_id: string;
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  z: number;
  title: string;
  body: string;
  updated_at: string;
  elsewhere?: BoardElsewhere; // 僅電腦端；Dexie 沒有，視為沒有資料
}
// 這張卡片還出現在哪些白板。同支＝目前白板的祖先或後代問題白板；他支＝其餘（不含已封存）。
// 值必須等於後端 boards.py::_elsewhere
export interface BoardRef {
  id: string;
  name: string;
}
export interface BoardElsewhere {
  same: BoardRef[];
  other: BoardRef[];
}
// 以整塊白板為錨點的推薦（僅電腦端）。欄位必須等於後端 boards.py::get_board_recommendations
export interface RecommendReason {
  tag_id: string;
  label: string; // 位置標籤是完整路徑，例如「櫃A / 抽屜1」
  axis: Axis;
  support: number; // 板上有幾張卡片帶有這個標籤
}
export interface CardRecommendation {
  id: string;
  title: string;
  snippet: string;
  card_type: CardType;
  curation_status: CurationStatus;
  updated_at: string;
  reasons: RecommendReason[];
  related_boards?: { id: string; name: string; kind: "tree" | "relation" }[]; // 這張卡片還在哪些相關白板上（同支或人工關聯）；必須等於 boards.py::_related_boards
}
export interface LiteratureRecommendation {
  id: string;
  title: string;
  author: string;
  snippet: string;
  updated_at: string;
  cited_by: number; // 板上有幾張卡片引用它
}
export interface BoardRecommendations {
  board_card_count: number;
  cards: CardRecommendation[];
  cards_total: number; // 截斷前的候選數
  literatures: LiteratureRecommendation[];
}
export interface BoardData {
  id: string;
  name: string;
  kind?: BoardKind;
  mindmap_title?: string;
  question?: BoardQuestion | null; // 一般白板沒有；Dexie 也沒有
  questions?: BoardQuestionNode[]; // 這塊白板畫布上的子問題節點（不含已封存）
  cards: BoardCard[];
  links: BoardLink[];
  groups?: BoardGroup[];
  notes?: BoardNote[];
  sketch_nodes?: BoardSketchNode[];
  sketch_edges?: BoardSketchEdge[];
  literatures?: BoardLiterature[]; // Dexie 沒有文獻，不會有此欄
  images?: BoardImage[]; // Dexie 沒有圖片，不會有此欄
  image_links?: BoardImageLink[];
}
export interface MediaInfo {
  id: string;
  kind: "image" | "video";
  mime: string;
  byte_size: number;
  width: number | null;
  height: number | null;
  existed?: boolean;
}
export interface DeletePreview {
  child_count: number;
  card_count: number;
  new_parent: { id: string; name: string } | null;
  conflicts: string[];
}
export interface CardImpact {
  board_count: number;
  board_names: string[];
  link_count: number;
}
export interface CleanupResult {
  dry_run: boolean;
  orphans: { id: string; rel_path: string; byte_size: number }[];
  stray_files: string[];
}

export interface SyncMediaEntry {
  id: string;
  kind: "image" | "video";
  mime: string;
  byte_size: number;
}

export interface SyncPackage {
  version: number;
  exported_at: string;
  source_device: string;
  // true 代表僅包含篩選變更的局部差異封包，嚴禁用於整庫覆蓋還原
  is_partial?: boolean;
  cards: CardDetail[];
  tags: Tag[];
  card_tags: { card_id: string; tag_id: string }[];
  links: BoardLink[];
  boards: { id: string; name: string; kind?: BoardKind; mindmap_title?: string }[];
  // z＝疊放順序，僅電腦端匯出會帶；沒有 z＝iPad 封包或舊備份，覆蓋時沿用本機同一張卡在同一塊白板上的 z（iPad 無法調整 z，匯出不帶）
  board_cards: { board_id: string; card_id: string; x?: number; y?: number; w?: number; h?: number; z?: number }[];
  board_groups?: BoardGroup[];
  // 問題白板的母子結構（僅電腦端匯出會帶）。沒有此欄＝iPad 封包或舊備份，覆蓋時沿用本機白板上已有的 question
  // 原因：平板側欄要靠 parent_board_id 組出樹；沒有它，所有子白板會被當成一般白板平鋪
  board_questions?: (BoardQuestion & { board_id: string })[];
  // 問題關聯（兩端可以是一般白板）。沒有此欄＝舊備份或 iPad 封包，覆蓋時保留本機原有的；與「空陣列＝關聯被清空」不同
  question_relations?: { id: string; board_a: string; board_b: string; relation_type: QuestionRelationType; created_at: string }[];
  // 沒有此欄＝舊版匯出；覆蓋匯入時要保留本機原有的便利貼，不可當成「清空」
  board_notes?: BoardNote[];
  // 自由心智圖分支格與視覺連線（雙端支援，兩欄必須同進同出）
  board_sketch_nodes?: BoardSketchNode[];
  board_sketch_edges?: BoardSketchEdge[];
  sketch_board_ids?: string[];
  // 白板圖片（僅電腦端）。沒有這兩欄＝舊備份或 iPad 封包，覆蓋時保留本機原有的；兩欄必須同進同出（後端 schemas.SyncPackage 驗證）
  board_images?: BoardImage[];
  board_image_links?: { image_id: string; card_id: string; created_at: string }[];
  // 後端 sync_export 的文獻區塊：完整 5 鍵巢狀物件；board_placements 省略代表舊備份（沿用本機座標），空陣列代表明確清空
  literature?: SyncLiteratureBundle;
  // 日誌（卡片總結與靈感日記）：兩欄必須同進同出（後端 schemas.SyncPackage._daily_pair 驗證）
  daily_streams?: DailyStreamSyncItem[];
  daily_stream_cards?: DailyStreamCardSyncItem[];
  // 心智圖節點（雙端支援）；沒有此欄＝舊備份，覆蓋時保留本機既有心智圖並修剪已消失白板的孤兒節點
  mind_nodes?: MindNodeSyncItem[];
  mindmap_board_ids?: string[];
  tombstones?: SyncTombstoneItem[];
  // 行動計畫、任務、每日維持項與打卡紀錄（僅電腦端）；沒有這四欄＝舊備份或 iPad 封包，覆蓋時保留本機既有資料，四欄必須同進同出
  activity_plans?: SyncActivityPlanItem[];
  activity_tasks?: SyncActivityTaskItem[];
  activity_routines?: SyncActivityRoutineItem[];
  activity_routine_logs?: SyncActivityRoutineLogItem[];
  // 3D 解剖標記點與卡片綁定（僅電腦端）；沒有這兩欄＝舊備份或 iPad 封包，覆蓋時保留本機既有標記，兩欄必須同進同出
  anatomy_pins?: SyncAnatomyPinItem[];
  anatomy_pin_cards?: SyncAnatomyPinCardItem[];
  // 電腦端雲端備份才有：卡片內文與白板圖片引用的圖檔清單；iPad 據此下載缺少的圖片（iPad 不渲染白板圖片，不會下載它們）
  media?: SyncMediaEntry[];
}

export interface SyncAnatomyPinItem {
  id: string;
  seed_code: string | null;
  layer_type: "trp" | "cc" | "acupoint";
  label: string;
  side: "r" | "l" | "mid";
  status: "pending" | "placed";
  pos_x: number | null;
  pos_y: number | null;
  pos_z: number | null;
  normal_x: number | null;
  normal_y: number | null;
  normal_z: number | null;
  anchor_system: "skin" | "skeleton" | "muscles" | "ligaments" | "nerves" | "brain_sense";
  mesh_name: string;
  sequence_codes: string;
  referred_zones: string;
  cun_ref: string | null;
  localization_note: string;
  updated_at: string;
}

export interface SyncAnatomyPinCardItem {
  pin_id: string;
  card_id: string;
  created_at: string;
}

export interface SyncActivityPlanItem {
  id: string;
  title: string;
  horizon: PlanHorizon;
  status: PlanStatus;
  target_day: string;
  created_at: string;
  closed_at: string | null;
}

export interface SyncActivityTaskItem {
  id: string;
  plan_id: string | null;
  title: string;
  cadence: TaskCadence;
  period_key: string;
  original_period: string;
  postpone_count: number;
  status: TaskStatus;
  created_at: string;
  completed_at: string | null;
  remind_at: string | null;
  remind_acked_at: string | null;
}

export interface SyncActivityRoutineItem {
  id: string;
  plan_id: string;
  title: string;
  created_at: string;
  archived_at: string | null;
  remind_time: string | null;
  remind_acked_day: string | null;
  remind_snooze_until: string | null;
}

export interface SyncActivityRoutineLogItem {
  routine_id: string;
  day: string;
  completed_at: string;
}

export type MindNodeType = "text" | "card" | "board";
export type MindNodeRefStatus = "ok" | "archived" | "missing";
export type MindNodeChildrenMode = "block" | "subtree" | "promote";

export interface MindNode {
  id: string;
  board_id: string;
  parent_id: string | null;
  sort_order: number;
  type: MindNodeType;
  text: string;
  edge_label: string;
  ref_id: string | null;
  ref_title_snapshot: string;
  collapsed: 0 | 1;
  created_at: string;
  updated_at: string;
  ref_status: MindNodeRefStatus | null;
  ref_title: string | null;
}

export interface MindMapData {
  board_id: string;
  board_name: string;
  mindmap_title: string;
  display_title: string;
  nodes: MindNode[];
}

export interface MindNodeSyncItem {
  id: string;
  board_id: string;
  parent_id: string | null;
  sort_order: number;
  type: MindNodeType;
  text: string;
  edge_label: string;
  ref_id: string | null;
  ref_title_snapshot: string;
  collapsed: 0 | 1;
  created_at: string;
  updated_at: string;
}

export type TombstoneEntityType =
  | "card"
  | "tag"
  | "card_tag"
  | "link"
  | "board"
  | "board_card"
  | "daily_stream"
  | "daily_stream_card";

export interface SyncTombstoneItem {
  entity_type: TombstoneEntityType;
  entity_key: string;
  deleted_at: string;
  label_snapshot: string;
}

export interface SyncTombstonePending extends SyncTombstoneItem {
  local_updated_at: string | null;
  has_conflict: boolean;
}

export interface SyncLinkUpdateDiff extends BoardLink {
  old_status: LinkStatus;
  old_reason: string;
}

export interface SyncMindMapDiff {
  board_id: string;
  board_name: string;
  old_mindmap_title: string;
  new_mindmap_title: string;
  title_changed: boolean;
  added_count: number;
  updated_count: number;
  removed_count: number;
  old_node_count: number;
  new_node_count: number;
  old_updated_at: string;
  new_updated_at: string;
  is_newer: boolean;
}

export interface SyncMindNodeDiff {
  id: string;
  board_id: string;
  board_name: string;
  old_text: string;
  new_text: string;
  old_updated_at: string;
  new_updated_at: string;
  diff_fields: string[];
}

export interface SyncMindmapTitleDiff {
  board_id: string;
  board_name: string;
  old_mindmap_title: string;
  new_mindmap_title: string;
}

export interface DailyStreamSyncItem {
  id: string;
  day: string;
  position: number;
  kind: DailyStreamKind;
  title: string;
  status: DailyStatus;
  recall_text: string;
  review_text: string;
  peeked_at: string | null;
  unlocked_at: string | null;
  converted_card_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DailyStreamCardSyncItem {
  stream_id: string;
  card_id: string;
  created_at: string;
}

export interface SyncDailyStreamDiff {
  id: string;
  day: string;
  kind: DailyStreamKind;
  title: string;
  old_title: string;
  new_title: string;
  old_status: DailyStatus;
  new_status: DailyStatus;
  old_recall_text: string;
  new_recall_text: string;
  old_review_text: string;
  new_review_text: string;
  old_converted_card_id: string | null;
  new_converted_card_id: string | null;
  diff_fields: string[];
  old_updated_at: string;
  new_updated_at: string;
}

export interface SyncCardDiff {
  id: string;
  title: string;
  old_title?: string;
  new_title?: string;
  old_body?: string;
  new_body?: string;
  old_updated_at?: string;
  new_updated_at?: string;
}

export interface SyncSketchBoardDiff {
  board_id: string;
  board_name: string;
  board_kind: BoardKind;
  is_new_board: boolean;
  nodes_added: number;
  nodes_updated: number;
  nodes_removed: number;
  edges_added: number;
  edges_updated: number;
  edges_removed: number;
  groups_changed: number;
  notes_changed: number;
  old_version: string;
  old_updated_at: string;
  new_updated_at: string;
  is_newer: boolean;
}

export interface SyncDiffReport {
  source_device: string;
  exported_at: string;
  cards_new: { id: string; title: string; body: string; updated_at: string }[];
  cards_updated: SyncCardDiff[];
  cards_unchanged_count: number;
  tags_new: Tag[];
  tags_updated: Tag[];
  card_tags_new: { card_id: string; tag_id: string }[];
  links_new: BoardLink[];
  board_cards_new: { board_id: string; card_id: string }[];
  daily_streams_new?: DailyStreamSyncItem[];
  daily_streams_updated?: SyncDailyStreamDiff[];
  daily_streams_unchanged_count?: number;
  daily_stream_cards_new?: DailyStreamCardSyncItem[];
  links_updated?: SyncLinkUpdateDiff[];
  mindmaps_updated?: SyncMindMapDiff[];
  mind_nodes_new?: MindNodeSyncItem[];
  mind_nodes_updated?: SyncMindNodeDiff[];
  mindmap_titles_updated?: SyncMindmapTitleDiff[];
  sketch_boards_updated?: SyncSketchBoardDiff[];
  tombstones_pending?: SyncTombstonePending[];
}

export interface SyncApplyRequest {
  card_ids_to_add: string[];
  card_ids_to_update: string[];
  tag_ids_to_add: string[];
  tag_ids_to_update: string[];
  card_tags_to_add: { card_id: string; tag_id: string }[];
  links_to_add: BoardLink[];
  links_to_update?: BoardLink[];
  board_cards_to_add: { board_id: string; card_id: string }[];
  // 比對差異當下的電腦端 updated_at（key＝card_ids_to_update 內的卡片 id）；後端以相等比較偵測比對後被改動的卡片，見 cards.py::sync_apply
  card_expected_updated_at: Record<string, string>;
  daily_stream_ids_to_add?: string[];
  daily_stream_ids_to_update?: string[];
  daily_stream_expected_updated_at?: Record<string, string>;
  daily_stream_cards_to_add?: DailyStreamCardSyncItem[];
  mindmap_board_ids_to_apply?: string[];
  mindmap_expected_updated_at?: Record<string, string>;
  mind_node_ids_to_add?: string[];
  mind_node_ids_to_update?: string[];
  mind_node_expected_updated_at?: Record<string, string>;
  mindmap_title_board_ids_to_update?: string[];
  sketch_board_ids_to_apply?: string[];
  sketch_expected_versions?: Record<string, string>;
  tombstones_to_apply?: SyncTombstoneItem[];
  package: SyncPackage;
}


export interface SyncApplyResult {
  applied: {
    cards_added: number;
    cards_updated: number;
    tags_added: number;
    tags_updated: number;
    card_tags_added: number;
    links_added: number;
    links_updated?: number;
    board_cards_added: number;
    tags_merged?: number;
    board_cards_skipped?: number;
    boards_created?: number;
    daily_streams_added?: number;
    daily_streams_updated?: number;
    daily_stream_cards_added?: number;
    mindmaps_applied?: number;
    mind_nodes_added?: number;
    mind_nodes_updated?: number;
    mindmap_titles_updated?: number;
    sketch_boards_applied?: number;
    sketch_edges_skipped?: number;
    tombstones_applied?: number;
  };
}

// 關係句型的導引分類。值必須與後端 schemas.py 的 PatternFamily、種子腳本一致
export type PatternFamily = "failure" | "constraint" | "feedback" | "change" | "evidence";

export const PATTERN_FAMILIES: readonly PatternFamily[] = [
  "failure",
  "constraint",
  "feedback",
  "change",
  "evidence",
];

export interface PatternFamilyGuide {
  name: string;
  question: string;
  resultHint: string;
}

export const PATTERN_FAMILY_GUIDES: Record<PatternFamily, PatternFamilyGuide> = {
  failure: {
    name: "失效與承載",
    question: "有東西壞了、撐不住，或被拖累？",
    resultHint: "結果欄在寫：壞掉、過載、擴散",
  },
  constraint: {
    name: "卡住與限制",
    question: "被什麼卡住、限制，或要在兩件事之間選一個？",
    resultHint: "結果欄在寫：受限、付出代價",
  },
  feedback: {
    name: "回饋與調節",
    question: "這件事會回頭影響自己（拉回、放大、過頭、慢半拍）？",
    resultHint: "結果欄在寫：反覆、穩定、失控",
  },
  change: {
    name: "變化的形狀",
    question: "變化和原因不成比例，或到某個點突然改變？",
    resultHint: "結果欄在寫：突變、不成比例",
  },
  evidence: {
    name: "判讀與證據",
    question: "我看到的結果可能不是真的（不準、被誤導）？",
    resultHint: "結果欄在寫：誤判、失準",
  },
};

export interface RelationPattern {
  id: string;
  label: string;
  template: string;
  bridge_tag_id: string;
  bridge_name: string;
  note: string;
  family?: PatternFamily | null;
  use_count: number;
}

export interface RelationPatternCreate {
  label: string;
  template: string;
  bridge_tag_id: string;
  note?: string;
  family?: PatternFamily | null;
}

export interface RelationPatternPatch {
  label?: string;
  template?: string;
  note?: string;
  family?: PatternFamily;
}

export interface CardRelation {
  card_id: string;
  pattern_id: string | null;
  role_a: string;
  role_b: string;
  result: string;
  free_sentence: string;
  updated_at: string;
}

export interface CardRelationPut {
  pattern_id: string | null;
  role_a: string;
  role_b: string;
  result: string;
  free_sentence: string;
}

export interface BridgeCabinetStat {
  id: string;
  name: string;
  card_count: number;
}

export interface BridgeStat {
  id: string;
  name: string;
  card_count: number;
  card_ratio: number;
  unfiled_count: number;
  cabinet_count: number;
  cabinets: BridgeCabinetStat[];
}

export interface RelationInconsistency {
  card_id: string;
  title: string;
  pattern_id: string;
  pattern_label: string;
  bridge_tag_id: string;
  bridge_name: string;
}

export interface RelationCandidate {
  card_id: string;
  title: string;
  free_sentence: string;
  updated_at: string;
}

export interface RelationsReport {
  total_cards: number;
  bridges: BridgeStat[];
  inconsistencies: RelationInconsistency[];
  candidates: RelationCandidate[];
}

// 文獻庫（僅電腦端）。欄位必須與後端 literature.py 的回傳一致
export interface LiteratureSummary {
  id: string;
  title: string;
  author: string;
  url: string;
  captured_on: string; // YYYY-MM-DD；空字串＝未填
  updated_at: string;
  snippet: string;
  cited_card_count: number;
}

export interface LiteratureCitation {
  id: string;
  card_id: string;
  card_title: string;
  locator: string; // 空字串＝整份引用
}

export interface Literature {
  id: string;
  title: string;
  body: string;
  author: string;
  url: string;
  captured_on: string;
  created_at: string;
  updated_at: string;
  citations: LiteratureCitation[];
  collections: { id: string; name: string }[];
  warnings: Warning[];
}

export interface LiteratureCollection {
  id: string;
  name: string;
  item_count: number;
}

export interface CardLiteratureRef {
  id: string; // 引用本身的 id（同一份文獻可被同一張卡片引用多個位置）
  literature_id: string;
  title: string;
  author: string;
  locator: string;
}

export interface SyncLiteratureItem {
  id: string;
  title: string;
  body: string;
  author: string;
  url: string;
  captured_on: string;
  created_at: string;
  updated_at: string;
}

export interface SyncLiteratureCollectionItem {
  id: string;
  name: string;
  created_at: string;
}

export interface SyncLiteratureMemberItem {
  collection_id: string;
  literature_id: string;
}

export interface SyncCardLiteratureItem {
  id: string;
  card_id: string;
  literature_id: string;
  locator: string;
  created_at: string;
}

export interface SyncBoardLiteratureItem {
  board_id: string;
  literature_id: string;
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  z: number;
}

export interface SyncLiteratureBundle {
  items: SyncLiteratureItem[];
  collections: SyncLiteratureCollectionItem[];
  collection_items: SyncLiteratureMemberItem[];
  citations: SyncCardLiteratureItem[];
  board_placements?: SyncBoardLiteratureItem[];
}

export interface LiteratureDeleteImpact {
  card_count: number;
  citation_count: number;
  board_count: number;
  board_names: string[];
}

// 今日總結（日誌）。值必須與後端 schemas.py 的 DailyStatus／DailyStreamKind／DailyChangeKind 一致
export type DailyStatus = "recalling" | "comparing" | "done";
export type DailyStreamKind = "card" | "journal";
export type DailyChangeKind = "new" | "updated";

export interface DailyStream {
  id: string;
  day: string; // 用戶端本地日期 YYYY-MM-DD
  position: number;
  kind: DailyStreamKind;
  title: string;
  status: DailyStatus;
  recall_text: string;
  review_text: string;
  peeked_at: string | null;
  unlocked_at: string | null;
  converted_card_id: string | null;
  created_at: string;
  updated_at: string;
  cards: { id: string; title: string }[];
}

export interface DailyStreamsRangeResponse {
  items: DailyStream[];
  truncated: boolean;
}

export interface DailyChange {
  id: string;
  title: string;
  body: string;
  card_type: CardType;
  created_at: string;
  updated_at: string;
  kind: DailyChangeKind;
}

export interface DailyChangesResponse {
  items: DailyChange[];
  truncated: boolean;
}

// 行動軌跡與統計（僅電腦端 SQLite；值必須與後端 schemas.py／activity.py 一致）
export type ActivityOrigin = "user" | "code_sync" | "sync" | "backfill";
export type ActivityAction = "note_promote";

export interface ActivityRequestContext {
  origin?: ActivityOrigin;
  action?: ActivityAction;
  deviceId?: string;
}

export interface ActivityEventItem {
  id: string;
  logical_day: string;
  occurred_at: string;
  event_type: string;
  level: 1 | 2 | 3 | 4;
  entity_type: string;
  entity_id: string;
  origin: ActivityOrigin;
  meta: Record<string, any>;
}

export interface ActivityDaySummary {
  day: string;
  l1_count: number;
  l2_count: number;
  l3_count: number;
  l4_count: number;
  total_count: number;
  is_action_day: boolean;
  events: ActivityEventItem[];
}

export interface ActivityWeekSummary {
  week_start: string;
  week_end: string;
  action_days: number;
  target_days: number;
}

export interface ActivityStockSnapshot {
  total_cards: number;
  curated_cards: number;
  typed_cards: number;
  sourced_cards: number;
  orphan_cards: number;
  total_links: number;
  confirmed_links: number;
  hypothesis_links: number;
  reasoned_links: number;
  relation_cards: number;
  total_tags: number;
  defined_tags: number;
  total_literature: number;
  cited_literature: number;
  total_questions: number;
  concluded_questions: number;
  total_mind_nodes: number;
  daily_reviews_done: number;
  journals_count: number;
}

export interface ActivityDailySnapshot extends ActivityStockSnapshot {
  day: string;
  captured_at: string;
}

export interface ActivitySummaryResponse {
  current_logical_day: string;
  days: ActivityDaySummary[];
  current_week: ActivityWeekSummary;
  recent_weeks: ActivityWeekSummary[];
  snapshots: ActivityDailySnapshot[];
  stock: ActivityStockSnapshot;
}

export interface ActivityFlashbackItem {
  id: string;
  logical_day: string;
  occurred_at: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  meta: Record<string, any>;
}

export interface ActivityRevisitCard {
  id: string;
  title: string;
  snippet: string;
  curation_status: CurationStatus;
  created_at: string;
  updated_at: string;
}

export interface ActivityFlashbackResponse {
  current_logical_day: string;
  on_this_day: ActivityFlashbackItem[];
  revisit_cards: ActivityRevisitCard[];
}

export type PlanHorizon = "short" | "mid" | "long";
export type PlanStatus = "active" | "completed" | "archived";
export type TaskCadence = "month" | "week" | "day";
export type TaskStatus = "todo" | "done" | "dropped";

export interface ActivityPlan {
  id: string;
  title: string;
  horizon: PlanHorizon;
  status: PlanStatus;
  target_day: string;
  created_at: string;
  closed_at: string | null;
  todo_count: number;
  done_count: number;
  dropped_count: number;
}

export interface ActivityTask {
  id: string;
  plan_id: string | null;
  title: string;
  cadence: TaskCadence;
  period_key: string;
  original_period: string;
  postpone_count: number;
  status: TaskStatus;
  created_at: string;
  completed_at: string | null;
  remind_at: string | null;
  remind_acked_at: string | null;
  plan_title: string | null;
  plan_horizon: PlanHorizon | null;
  plan_status: PlanStatus | null;
}

export interface ActivityRoutine {
  id: string;
  plan_id: string;
  title: string;
  created_at: string;
  archived_at: string | null;
  remind_time: string | null;
  remind_acked_day: string | null;
  remind_snooze_until: string | null;
  plan_title: string;
  plan_horizon: PlanHorizon;
  plan_status: PlanStatus;
  done_today: boolean;
  week_done_days: number;
}

export type ReminderItemKind = "task" | "routine";

export interface ActivityDueReminder {
  kind: ReminderItemKind;
  id: string;
  title: string;
  plan_title: string | null;
  cadence: TaskCadence | null;
  period_key: string;
  scheduled_at: string;
  effective_due_at: string;
  remind_time: string | null;
}

export interface ActivityDueRemindersResponse {
  server_now: string;
  current_logical_day: string;
  items: ActivityDueReminder[];
}

export interface ActivityPlansResponse {
  current_logical_day: string;
  current_week: string;
  current_month: string;
  plans: ActivityPlan[];
  tasks: ActivityTask[];
  overdue_day_tasks: ActivityTask[];
  routines: ActivityRoutine[];
}

export interface ActivityPlanResetResponse {
  archived_plan: ActivityPlan;
  new_plan: ActivityPlan;
  carried_count: number;
  carried_routines: number;
}

export interface ActivityResetAllResponse {
  archived_plans: number;
  dropped_tasks: number;
  archived_routines: number;
}

export interface ActivityTasksResponse {
  day: string | null;
  items: ActivityTask[];
  routines: ActivityRoutine[];
}

