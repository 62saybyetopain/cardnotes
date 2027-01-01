// @depends-on ../../types.ts
import type {
  ActivityDueRemindersResponse,
  ActivityFlashbackResponse,
  ActivityPlan,
  ActivityPlanResetResponse,
  ActivityPlansResponse,
  ActivityRequestContext,
  ActivityResetAllResponse,
  ActivityRoutine,
  ActivitySummaryResponse,
  ActivityTask,
  ActivityTasksResponse,
  ArchivedQuestion,
  PlanHorizon,
  PlanStatus,
  TaskCadence,
  TaskStatus,
  BoardCard,
  BoardChildrenMode,
  BoardData,
  BoardDeletePreview,
  BoardGroup,
  BoardImage,
  BoardKind,
  BoardLink,
  BoardLiterature,
  BoardNote,
  BoardQuestion,
  BoardSketchBranchResult,
  BoardSketchEdge,
  BoardSketchNode,
  BoardSketchTransferResult,
  BoardSummary,
  QuestionPage,
  QuestionRelation,
  QuestionRelationEdge,
  QuestionRelationType,
  SketchEndpointKind,
  SketchLineStyle,
  SketchNodeRole,
  SketchNodeStyle,
  CardDetail,
  CardImpact,
  CardLiteratureRef,
  CardRelation,
  CardRelationPut,
  CardSummary,
  CardType,
  CleanupResult,
  ConceptGraphResponse,
  CurationStatus,
  DailyChangesResponse,
  DailyStream,
  DailyStreamKind,
  DailyStreamsRangeResponse,
  DeletePreview,
  LinkStatus,
  Literature,
  LiteratureCollection,
  LiteratureDeleteImpact,
  LiteratureSummary,
  MediaInfo,
  MindMapData,
  MindNodeChildrenMode,
  MindNodeType,
  RelationPattern,
  RelationPatternCreate,
  RelationPatternPatch,
  RelationsReport,
  RelationType,
  SyncApplyRequest,
  SyncApplyResult,
  SyncDiffReport,
  SyncPackage,
  Tag,
  TagResolveResponse,
  TagsResponse,
} from "../../types";
import type {
  AnatomyPinUpsertWire,
  AnatomyPinWire,
  AnatomyPinsImportResult,
} from "../../features/anatomy/anatomyTypes";

export interface StorageDriver {
  // 行動軌跡、計畫與任務（僅電腦端 SQLite；Dexie 端丟 UNSUPPORTED_ON_DEXIE）
  getActivitySummary(p?: { days?: number; include_code_sync?: boolean }): Promise<ActivitySummaryResponse>;
  getActivityFlashback(limit?: number): Promise<ActivityFlashbackResponse>;
  listActivityPlans(): Promise<ActivityPlansResponse>;
  createActivityPlan(body: { title: string; horizon?: PlanHorizon; target_day?: string }): Promise<ActivityPlan>;
  patchActivityPlan(
    id: string,
    patch: { title?: string; horizon?: PlanHorizon; target_day?: string; status?: PlanStatus },
  ): Promise<ActivityPlan>;
  resetActivityPlan(
    id: string,
    body?: { title?: string; horizon?: PlanHorizon; target_day?: string; carry_over_todos?: boolean },
  ): Promise<ActivityPlanResetResponse>;
  resetAllActivityPlans(): Promise<ActivityResetAllResponse>;
  deleteActivityPlan(id: string): Promise<{ deleted: boolean }>;
  listActivityTasks(p?: { day?: string; include_dropped?: boolean }): Promise<ActivityTasksResponse>;
  createActivityTask(body: {
    title: string;
    cadence?: TaskCadence;
    period_key: string;
    plan_id?: string | null;
    remind_at?: string | null;
  }): Promise<ActivityTask>;
  patchActivityTask(
    id: string,
    patch: {
      title?: string;
      plan_id?: string | null;
      period_key?: string;
      status?: TaskStatus;
      remind_at?: string | null;
      remind_acked?: boolean;
    },
  ): Promise<ActivityTask>;
  deleteActivityTask(id: string): Promise<{ deleted: boolean }>;
  createActivityRoutine(body: { plan_id: string; title: string; remind_time?: string | null }): Promise<ActivityRoutine>;
  patchActivityRoutine(
    id: string,
    patch: {
      title?: string;
      archived?: boolean;
      remind_time?: string | null;
      remind_acked_day?: string | null;
      remind_snooze_until?: string | null;
    },
  ): Promise<ActivityRoutine>;
  toggleActivityRoutine(id: string, body: { day: string; done: boolean }): Promise<ActivityRoutine>;
  deleteActivityRoutine(id: string): Promise<{ deleted: boolean }>;
  listDueActivityReminders(): Promise<ActivityDueRemindersResponse>;

  // 卡片操作
  createCard(tag_ids?: string[], activity?: ActivityRequestContext): Promise<CardDetail>;
  getCard(id: string): Promise<CardDetail>;
  cardTitle(id: string): Promise<{ id: string; title: string }>;
  cardTitles(ids: string[]): Promise<{ titles: Record<string, string> }>;
  listAllCardTitles(): Promise<{ items: { id: string; title: string }[] }>;
  patchCard(
    id: string,
    patch: {
      title?: string;
      body?: string;
      card_type?: CardType;
      curation_status?: CurationStatus;
      sources?: string[];
      file_path?: string | null;
    },
    expected_updated_at: string,
    activity?: ActivityRequestContext,
  ): Promise<CardDetail>;
  cardImpact(id: string): Promise<CardImpact>;
  deleteCard(id: string): Promise<{ deleted: boolean }>;
  listCards(p: {
    q?: string;
    tag_id?: string;
    unclassified?: boolean;
    curation_status?: CurationStatus;
    card_type?: CardType;
    limit?: number;
  }): Promise<{ items: CardSummary[] }>;

  // 語意連結操作
  putLink(
    source_id: string,
    target_id: string,
    opts?: { relation_type?: RelationType; status?: LinkStatus; reason?: string },
  ): Promise<BoardLink & { existed: boolean }>;
  patchLink(
    source_id: string,
    target_id: string,
    patch: { old_relation_type?: RelationType; relation_type?: RelationType; status?: LinkStatus; reason?: string },
  ): Promise<BoardLink>;
  deleteLink(source_id: string, target_id: string, relation_type?: RelationType): Promise<{ deleted: boolean }>;

  // 標籤操作
  listTags(): Promise<TagsResponse>;
  createTag(
    name: string,
    axis: Tag["axis"],
    parent_id: string | null,
    extra?: { facet?: string | null; definition?: string },
  ): Promise<Tag>;
  patchTag(
    id: string,
    patch: { name?: string; facet?: string | null; definition?: string; parent_id?: string | null },
  ): Promise<Tag>;
  addTagAlias(tag_id: string, alias: string): Promise<Tag>;
  removeTagAlias(tag_id: string, alias: string): Promise<Tag>;
  resolveTag(query: string, axis?: Tag["axis"]): Promise<TagResolveResponse>;
  mergeTag(source_id: string, target_id: string): Promise<Tag>;
  deletePreview(id: string): Promise<DeletePreview>;
  deleteTag(id: string): Promise<{ deleted: boolean }>;
  assignTag(card_id: string, tag_id: string): Promise<{ existed: boolean }>;
  unassignTag(card_id: string, tag_id: string): Promise<{ removed: boolean }>;

  // 白板操作
  listBoards(): Promise<{ boards: BoardSummary[] }>;
  createBoard(name: string, kind?: BoardKind): Promise<BoardSummary>;
  renameBoard(id: string, name: string): Promise<{ id: string; name: string }>;
  deleteBoard(
    id: string,
    opts?: { children?: BoardChildrenMode; keep_record?: boolean; reason?: string },
  ): Promise<{ deleted: boolean; deleted_count?: number; archived_count?: number; promoted_count?: number }>;
  boardDeletePreview(id: string): Promise<BoardDeletePreview>;
  createBoardQuestion(
    parent_board_id: string,
    body: { name: string; kind?: BoardQuestion["kind"]; reason?: string; x: number; y: number; w?: number; h?: number },
  ): Promise<BoardSummary>;
  patchBoardQuestion(
    board_id: string,
    patch: {
      kind?: BoardQuestion["kind"];
      status?: BoardQuestion["status"];
      reason?: string;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
    },
  ): Promise<BoardQuestion>;
  listArchivedQuestions(): Promise<{ questions: ArchivedQuestion[] }>;
  boardQuestionPage(id: string): Promise<QuestionPage>;
  moveBoardQuestion(
    board_id: string,
    new_parent_board_id: string | null,
  ): Promise<{ moved: boolean; board_id: string; parent_board_id: string | null; x: number | null; y: number | null }>;
  listQuestionRelations(board_id: string): Promise<{ relations: QuestionRelation[] }>;
  createQuestionRelation(body: {
    source_board_id: string;
    target_board_id: string;
    relation_type: QuestionRelationType;
  }): Promise<{ id: string; existed: boolean }>;
  deleteQuestionRelation(id: string): Promise<{ deleted: boolean }>;
  listAllQuestionRelations(): Promise<{ relations: QuestionRelationEdge[] }>;
  createQuestionRelationsBatch(body: {
    source_board_id: string;
    target_board_ids: string[];
    relation_type: QuestionRelationType;
  }): Promise<{ results: { target_board_id: string; id: string; existed: boolean }[] }>;
  getBoard(id: string): Promise<BoardData>;
  addToBoard(board_id: string, card_id: string, x: number, y: number): Promise<Omit<BoardCard, "title" | "body" | "updated_at">>;
  patchBoardCards(board_id: string, items: { card_id: string; x: number; y: number; w?: number; h?: number | null }[]): Promise<{ updated: number }>;
  removeFromBoard(board_id: string, card_id: string): Promise<{ removed: boolean }>;
  createBoardGroup(board_id: string, body: { label?: string; x: number; y: number; w?: number; h?: number; color?: string }): Promise<BoardGroup>;
  patchBoardGroup(board_id: string, group_id: string, patch: { label?: string; x?: number; y?: number; w?: number; h?: number; color?: string }): Promise<BoardGroup>;
  deleteBoardGroup(board_id: string, group_id: string): Promise<{ deleted: boolean }>;
  createBoardNote(board_id: string, body: { text?: string; x: number; y: number; w?: number; h?: number; color?: string }): Promise<BoardNote>;
  patchBoardNote(board_id: string, note_id: string, patch: { text?: string; x?: number; y?: number; w?: number; h?: number; color?: string }): Promise<BoardNote>;
  deleteBoardNote(board_id: string, note_id: string): Promise<{ deleted: boolean }>;
  // 頭腦風暴分支格與視覺連線（雙端支援：SQLite 與 IndexedDB）
  createBoardSketchNode(
    board_id: string,
    body: {
      text?: string;
      role?: SketchNodeRole;
      style?: SketchNodeStyle;
      color?: string;
      done?: 0 | 1;
      x: number;
      y: number;
      w?: number;
      h?: number;
    },
  ): Promise<BoardSketchNode>;
  patchBoardSketchNodes(
    board_id: string,
    items: { id: string; x: number; y: number; w?: number; h?: number }[],
  ): Promise<{ updated: number }>;
  patchBoardSketchNode(
    board_id: string,
    node_id: string,
    patch: {
      text?: string;
      role?: SketchNodeRole;
      style?: SketchNodeStyle;
      color?: string;
      done?: 0 | 1;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
    },
  ): Promise<BoardSketchNode>;
  deleteBoardSketchNode(board_id: string, node_id: string): Promise<{ deleted: boolean }>;
  createBoardSketchEdge(
    board_id: string,
    body: {
      source_kind: SketchEndpointKind;
      source_id: string;
      target_kind: SketchEndpointKind;
      target_id: string;
      line_style?: SketchLineStyle;
      label?: string;
    },
  ): Promise<BoardSketchEdge>;
  patchBoardSketchEdge(
    board_id: string,
    edge_id: string,
    patch: {
      source_kind?: SketchEndpointKind;
      source_id?: string;
      target_kind?: SketchEndpointKind;
      target_id?: string;
      line_style?: SketchLineStyle;
      label?: string;
    },
  ): Promise<BoardSketchEdge>;
  deleteBoardSketchEdge(board_id: string, edge_id: string): Promise<{ deleted: boolean }>;
  branchBoardSketchEdge(
    board_id: string,
    edge_id: string,
    body: {
      jx: number;
      jy: number;
      cx: number;
      cy: number;
      text?: string;
      role?: SketchNodeRole;
      style?: SketchNodeStyle;
      color?: string;
      w?: number;
      h?: number;
      line_style?: SketchLineStyle;
    },
  ): Promise<BoardSketchBranchResult>;
  batchCreateBoardSketch(
    board_id: string,
    body: {
      nodes: {
        temp_id: string;
        text?: string;
        role?: SketchNodeRole;
        style?: SketchNodeStyle;
        color?: string;
        done?: 0 | 1;
        x: number;
        y: number;
        w?: number;
        h?: number;
      }[];
      edges: {
        source_kind?: SketchEndpointKind;
        source_id: string;
        target_kind?: SketchEndpointKind;
        target_id: string;
        line_style?: SketchLineStyle;
        label?: string;
      }[];
    },
  ): Promise<{ nodes: BoardSketchNode[]; edges: BoardSketchEdge[] }>;
  transferSketch(
    board_id: string,
    body: { mode: "transfer" | "promote"; target_board_id?: string | null; delete_source?: boolean },
  ): Promise<BoardSketchTransferResult>;
  // 白板文獻節點（雙端支援：SQLite 與 IndexedDB）
  addLiteratureToBoard(board_id: string, body: { literature_id: string; x: number; y: number; w?: number; h?: number }): Promise<BoardLiterature>;
  patchBoardLiterature(board_id: string, literature_id: string, patch: { x?: number; y?: number; w?: number; h?: number }): Promise<BoardLiterature>;
  removeLiteratureFromBoard(board_id: string, literature_id: string): Promise<{ removed: boolean }>;
  // 白板圖片與圖片連線（僅電腦端）：Dexie 端寫入丟 UNSUPPORTED_ON_DEXIE
  createBoardImage(board_id: string, body: { media_id: string; x: number; y: number; w: number; h: number }): Promise<BoardImage>;
  patchBoardImage(
    board_id: string,
    image_id: string,
    patch: { x?: number; y?: number; w?: number; h?: number; crop_x?: number; crop_y?: number; crop_w?: number; crop_h?: number },
  ): Promise<BoardImage>;
  deleteBoardImage(board_id: string, image_id: string): Promise<{ deleted: boolean }>;
  putBoardImageLink(board_id: string, image_id: string, card_id: string): Promise<{ existed: boolean }>;
  deleteBoardImageLink(board_id: string, image_id: string, card_id: string): Promise<{ deleted: boolean }>;

  // 同步、檔案與選取操作
  syncExport(): Promise<SyncPackage>;
  syncDiff(pkg: SyncPackage): Promise<SyncDiffReport>;
  syncApply(payload: SyncApplyRequest): Promise<SyncApplyResult>;
  importPackageOverwrite?(pkg: SyncPackage): Promise<{ imported: number }>;
  findLocalOnlyCards?(pkg: SyncPackage): Promise<{ id: string; title: string }[]>;
  findLocalOnlyDailyStreams?(
    pkg: SyncPackage,
  ): Promise<{ id: string; day: string; kind: DailyStreamKind; title: string }[]>;
  pickSystemFile?(body: {
    mode?: "open" | "save";
    title?: string;
    initial_path?: string | null;
    default_name?: string;
    card_id?: string;
  }): Promise<{ cancelled: boolean; path: string | null }>;
  syncSaveToFile?(target_path: string): Promise<{ saved: boolean; path: string; exported_at: string }>;
  syncOverwrite?(pkg: SyncPackage): Promise<{ restored: boolean; cards_count: number }>;
  writeCardFile?(id: string, payload: { expected_updated_at: string; force?: boolean }): Promise<import("../../types").FileSyncResult>;
  readCardFile?(id: string): Promise<{ card: CardDetail; mtime: number; message: string }>;
  listCardFileBackups?(id: string): Promise<{ backups: { filename: string; time: string }[] }>;
  restoreCardFileBackup?(id: string, backup_filename?: string): Promise<{ card: CardDetail; mtime: number; message: string }>;

  // 媒體與全域圖譜
  uploadMedia?(file: File): Promise<MediaInfo>;
  mediaInfo?(id: string): Promise<MediaInfo>;
  cleanupMedia?(dry_run?: boolean): Promise<CleanupResult>;
  getConceptGraph?(p: { min_cooccurrence?: number; min_jaccard?: number; max_neighbors?: number; include_locations?: boolean }): Promise<ConceptGraphResponse>;

  // 關係句型與評估
  listRelationPatterns(): Promise<{ patterns: RelationPattern[] }>;
  createRelationPattern(body: RelationPatternCreate): Promise<RelationPattern>;
  patchRelationPattern(id: string, patch: RelationPatternPatch): Promise<RelationPattern>;
  deleteRelationPattern(id: string): Promise<{ deleted: boolean }>;
  getCardRelation(card_id: string): Promise<{ relation: CardRelation | null }>;
  putCardRelation(card_id: string, body: CardRelationPut): Promise<{ relation: CardRelation }>;
  deleteCardRelation(card_id: string): Promise<{ removed: boolean }>;
  getRelationsReport(): Promise<RelationsReport>;

  // 文獻庫（雙端支援：SQLite 與 IndexedDB）
  listLiterature(p: { q?: string; collection_id?: string; uncited?: boolean; limit?: number }): Promise<{ items: LiteratureSummary[] }>;
  createLiterature(body: { title?: string; body?: string; author?: string; url?: string; captured_on?: string; collection_id?: string }): Promise<Literature>;
  getLiterature(id: string): Promise<Literature>;
  patchLiterature(id: string, patch: { title?: string; body?: string; author?: string; url?: string; captured_on?: string }, expected_updated_at: string): Promise<Literature>;
  literatureDeletePreview(id: string): Promise<LiteratureDeleteImpact>;
  deleteLiterature(id: string): Promise<{ deleted: boolean }>;
  listLiteratureCollections(): Promise<{ collections: LiteratureCollection[] }>;
  createLiteratureCollection(name: string): Promise<LiteratureCollection>;
  renameLiteratureCollection(id: string, name: string): Promise<LiteratureCollection>;
  deleteLiteratureCollection(id: string): Promise<{ deleted: boolean }>;
  addLiteratureToCollection(collection_id: string, literature_id: string): Promise<{ existed: boolean }>;
  removeLiteratureFromCollection(collection_id: string, literature_id: string): Promise<{ removed: boolean }>;
  listCardLiterature(card_id: string): Promise<{ citations: CardLiteratureRef[] }>;
  putCardLiterature(card_id: string, body: { literature_id: string; locator?: string }): Promise<{ id: string; card_id: string; literature_id: string; locator: string; existed: boolean }>;
  patchLiteratureCitation(id: string, locator: string): Promise<{ id: string; card_id?: string; literature_id?: string; locator: string }>;
  deleteLiteratureCitation(id: string): Promise<{ removed: boolean }>;

  // 今日總結與靈感日記（雙端支援：SQLite 與 IndexedDB）
  listDailyStreams(day: string): Promise<{ items: DailyStream[] }>;
  listDailyStreamsRange(p: {
    from_day?: string;
    to_day?: string;
    kind?: DailyStreamKind;
    q?: string;
    limit?: number;
  }): Promise<DailyStreamsRangeResponse>;
  createDailyStream(
    day: string,
    opts?: { kind?: DailyStreamKind; title?: string; review_text?: string },
  ): Promise<DailyStream>;
  patchDailyStream(
    id: string,
    patch: { title?: string; recall_text?: string; review_text?: string },
    expected_updated_at: string,
  ): Promise<DailyStream>;
  unlockDailyStream(id: string, recall_text: string, expected_updated_at: string): Promise<DailyStream>;
  finishDailyStream(id: string, review_text: string, expected_updated_at: string): Promise<DailyStream>;
  reopenDailyStream(id: string, expected_updated_at: string): Promise<DailyStream>;
  peekDailyStream(id: string): Promise<DailyStream>;
  convertDailyStream(id: string, expected_updated_at: string): Promise<DailyStream>;
  deleteDailyStream(id: string): Promise<{ deleted: boolean }>;
  bindDailyCard(stream_id: string, card_id: string): Promise<DailyStream>;
  unbindDailyCard(stream_id: string, card_id: string): Promise<DailyStream>;
  listDailyChanges(from: string, to: string): Promise<DailyChangesResponse>;

  // 心智圖（雙端支援：SQLite 與 IndexedDB）
  getMindMap(board_id: string): Promise<MindMapData>;
  patchMindMapTitle(board_id: string, mindmap_title: string): Promise<MindMapData>;
  createMindNode(
    board_id: string,
    body: {
      parent_id?: string | null;
      type?: MindNodeType;
      text?: string;
      edge_label?: string;
      ref_id?: string | null;
      position?: number;
    },
  ): Promise<MindMapData>;
  patchMindNode(
    board_id: string,
    node_id: string,
    patch: { text?: string; edge_label?: string; collapsed?: 0 | 1 },
  ): Promise<MindMapData>;
  patchMindNodesCollapsed(
    board_id: string,
    items: { id: string; collapsed: 0 | 1 }[],
  ): Promise<MindMapData>;
  moveMindNode(
    board_id: string,
    node_id: string,
    body: { parent_id: string | null; position: number },
  ): Promise<MindMapData>;
  deleteMindNode(
    board_id: string,
    node_id: string,
    children?: MindNodeChildrenMode,
  ): Promise<MindMapData>;

  // 3D 解剖標記點（僅電腦端 SQLite；Dexie 端丟 UNSUPPORTED_ON_DEXIE）
  listAnatomyPins(): Promise<{ items: AnatomyPinWire[] }>;
  upsertAnatomyPin(id: string, body: AnatomyPinUpsertWire): Promise<AnatomyPinWire>;
  deleteAnatomyPin(id: string): Promise<{ deleted: boolean }>;
  importAnatomyPins(pins: readonly AnatomyPinWire[]): Promise<AnatomyPinsImportResult>;
}

