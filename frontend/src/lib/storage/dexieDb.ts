// @depends-on ../../types.ts
// @depends-on ../relations.ts (upgradeLinkRelation)
import Dexie, { type Table } from "dexie";
import type {
  Axis,
  BoardGroup,
  BoardImage,
  BoardKind,
  BoardNote,
  BoardQuestion,
  BoardSketchEdge,
  BoardSketchNode,
  CardType,
  CurationStatus,
  DailyStatus,
  DailyStreamKind,
  MindNodeType,
  QuestionRelationType,
  SyncBoardLiteratureItem,
  SyncCardLiteratureItem,
  SyncLiteratureCollectionItem,
  SyncLiteratureItem,
  SyncLiteratureMemberItem,
  TombstoneEntityType,
} from "../../types";
import { upgradeLinkRelation } from "../relations";

export interface DbCard {
  id: string;
  title: string;
  body: string;
  card_type: CardType;
  curation_status: CurationStatus;
  created_at: string;
  updated_at: string;
  sources?: string[]; // 非索引欄位，Dexie 不需要升版；舊資料沒有此欄
}

export interface DbTag {
  id: string;
  name: string;
  axis: Axis;
  facet: string | null;
  definition: string;
  parent_id: string | null;
}

export interface DbTagAlias {
  id?: number;
  tag_id: string;
  alias: string;
}

export interface DbCardTag {
  id?: number;
  card_id: string;
  tag_id: string;
}

export interface DbBoard {
  id: string;
  name: string;
  kind?: BoardKind; // 非索引欄位，Dexie 不需要升版；舊資料視為 'board'
  mindmap_title?: string;
  created_at?: string;
  updated_at?: string;
  // 電腦端問題白板的母子結構；一般白板沒有。非索引欄位，Dexie 不需要升版，舊資料沒有此欄
  question?: BoardQuestion | null;
}

export interface DbMindNode {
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

export interface DbSyncTombstone {
  key: string;
  entity_type: TombstoneEntityType;
  entity_key: string;
  deleted_at: string;
  label_snapshot: string;
}

export interface DbBoardCard {
  id?: number;
  board_id: string;
  card_id: string;
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  z: number;
}

export interface DbLink {
  id?: number;
  source_id: string;
  target_id: string;
  relation_type: string;
  status: string;
  reason: string;
}

export interface DbQuestionRelation {
  id: string;
  board_a: string;
  board_b: string;
  relation_type: QuestionRelationType;
  created_at: string;
}

export interface DbBoardImageLink {
  image_id: string;
  card_id: string;
  created_at: string;
}

export interface DbMedia {
  id: string;
  kind: "image" | "video";
  mime: string;
  byte_size: number;
  data_blob: Blob;
  created_at: string;
}

export interface DbDailyStream {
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

export interface DbDailyStreamCard {
  id?: number;
  stream_id: string;
  card_id: string;
  created_at: string;
}

export interface DbSyncMeta {
  key: string;
  value: unknown;
}

export class CardboardDatabase extends Dexie {
  cards!: Table<DbCard, string>;
  tags!: Table<DbTag, string>;
  tag_aliases!: Table<DbTagAlias, number>;
  card_tags!: Table<DbCardTag, number>;
  links!: Table<DbLink, number>;
  boards!: Table<DbBoard, string>;
  board_cards!: Table<DbBoardCard, number>;
  board_groups!: Table<BoardGroup, string>;
  board_notes!: Table<BoardNote, string>;
  board_sketch_nodes!: Table<BoardSketchNode, string>;
  board_sketch_edges!: Table<BoardSketchEdge, string>;
  board_images!: Table<BoardImage, string>;
  board_image_links!: Table<DbBoardImageLink, [string, string]>;
  question_relations!: Table<DbQuestionRelation, string>;
  literature!: Table<SyncLiteratureItem, string>;
  literature_collections!: Table<SyncLiteratureCollectionItem, string>;
  literature_collection_items!: Table<SyncLiteratureMemberItem, [string, string]>;
  card_literature!: Table<SyncCardLiteratureItem, string>;
  board_literatures!: Table<SyncBoardLiteratureItem, [string, string]>;
  media!: Table<DbMedia, string>;
  daily_streams!: Table<DbDailyStream, string>;
  daily_stream_cards!: Table<DbDailyStreamCard, number>;
  sync_meta!: Table<DbSyncMeta, string>;
  mind_nodes!: Table<DbMindNode, string>;
  sync_tombstones!: Table<DbSyncTombstone, string>;

  constructor() {
    super("cardboard_db");
    this.version(1).stores({
      cards: "id, updated_at, card_type, curation_status",
      tags: "id, axis, parent_id, name",
      tag_aliases: "++id, tag_id, alias",
      card_tags: "++id, card_id, tag_id, [card_id+tag_id]",
      links: "++id, source_id, target_id, relation_type, [source_id+target_id+relation_type]",
      boards: "id, name",
      board_cards: "++id, board_id, card_id, [board_id+card_id]",
      board_groups: "id, board_id",
      media: "id, kind, created_at",
    });
    // v2：links.relation_type 改用知識庫分類表的值（extend→延伸、support→支持…；舊的 influence 降為待驗證假說）。
    // 索引不變，只轉資料；已是新值的連結原樣保留；不認得的值丟錯讓升級失敗，不靜默改成別的類型。
    this.version(2)
      .stores({})
      .upgrade(async (tx) => {
        await tx
          .table("links")
          .toCollection()
          .modify((l: DbLink) => {
            const up = upgradeLinkRelation(l.relation_type, l.status);
            l.relation_type = up.relation_type;
            l.status = up.status ?? "confirmed";
          });
      });
    // v3：新增白板便利貼資料表（只加表，不動既有資料）
    this.version(3).stores({
      board_notes: "id, board_id",
    });
    // v4：cards 加 [title+id] 複合索引，讓 listAllCardTitles 只讀索引鍵、不載入內文。
    // 只加索引不轉資料，不需要 upgrade；stores 必須完整重寫 cards 既有的索引字串。
    // @depends-on indexedDbDriver.ts::listAllCardTitles（orderBy("[title+id]")，索引改名或移除時一起改）
    this.version(4).stores({
      cards: "id, updated_at, card_type, curation_status, [title+id]",
    });
    // v5：新增 sync_meta 存放同步基準線，確保與卡片資料同存於 IndexedDB，不會因 Safari 單獨清理 localStorage 而遺失
    this.version(5).stores({
      sync_meta: "key",
    });
    // v6：新增日誌資料表（daily_streams、daily_stream_cards），供網頁／iPad 端離線記錄與同步
    this.version(6).stores({
      daily_streams: "id, day, kind, [day+position]",
      daily_stream_cards: "++id, [stream_id+card_id], stream_id, card_id",
    });
    // v7：新增心智圖資料表 mind_nodes，索引避開可為 null 的 parent_id
    this.version(7).stores({
      mind_nodes: "id, board_id, ref_id",
    });
    this.version(8).stores({
      sync_tombstones: "key, entity_type, deleted_at",
    });
    // v9：新增頭腦風暴分支格與視覺連線資料表
    this.version(9).stores({
      board_sketch_nodes: "id, board_id",
      board_sketch_edges: "id, board_id, [source_kind+source_id], [target_kind+target_id]",
    });
    // v10：新增白板圖片與圖片連線資料表（僅增量加表，不動既有 17 張表與 v1–v9 定義）
    this.version(10).stores({
      board_images: "id, board_id, media_id",
      board_image_links: "[image_id+card_id], image_id, card_id",
    });
    // v11：新增文獻庫、收藏夾、卡片引用與白板文獻節點資料表（僅增量加表，不動既有 19 張表與 v1–v10 定義）
    this.version(11).stores({
      literature: "id, updated_at",
      literature_collections: "id, name",
      literature_collection_items: "[collection_id+literature_id], collection_id, literature_id",
      card_literature: "id, [card_id+literature_id+locator], card_id, literature_id",
      board_literatures: "[board_id+literature_id], board_id, literature_id",
    });
    // v12：僅新增問題關聯表 question_relations（board_questions 沿用 db.boards[].question，不動既有 24 張表與 v1–v11 定義）
    this.version(12).stores({
      question_relations: "id, board_a, board_b, [board_a+board_b+relation_type]",
    });
  }
}

export const db = new CardboardDatabase();