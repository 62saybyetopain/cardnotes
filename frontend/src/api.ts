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
  PlanHorizon,
  PlanStatus,
  TaskCadence,
  TaskStatus,
  BoardCard,
  BoardData,
  BoardGroup,
  BoardImage,
  BoardKind,
  BoardLink,
  BoardLiterature,
  BoardNote,
  BoardSketchBranchResult,
  BoardSketchEdge,
  BoardSketchNode,
  BoardSketchTransferResult,
  BoardChildrenMode,
  BoardDeletePreview,
  BoardRecommendations,
  BoardQuestion,
  BoardSummary,
  ArchivedQuestion,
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
} from "./types";
import type {
  AnatomyPinUpsertWire,
  AnatomyPinWire,
  AnatomyPinsImportResult,
} from "./features/anatomy/anatomyTypes";

export class ApiError extends Error {
  code: string;
  status: number;
  details: Record<string, any>;
  constructor(code: string, message: string, status: number, details: Record<string, any> = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// 所有 API 呼叫都經過這裡：非 2xx 一律丟出 ApiError，不允許靜默失敗
async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  form?: FormData,
  activity?: ActivityRequestContext,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (activity?.origin) headers["X-Activity-Origin"] = activity.origin;
  if (activity?.action) headers["X-Activity-Action"] = activity.action;
  if (activity?.deviceId) headers["X-Device-Id"] = activity.deviceId;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new ApiError("NETWORK_ERROR", "無法連線到伺服器", 0);
  }
  if (!res.ok) {
    let payload: any = null;
    try {
      payload = await res.json();
    } catch {
      /* 非 JSON 錯誤回應 */
    }
    const e = payload?.error;
    throw new ApiError(e?.code ?? "UNKNOWN_ERROR", e?.message ?? `請求失敗（${res.status}）`, res.status, e?.details ?? {});
  }
  return (await res.json()) as T;
}

const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "" && v !== false) u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
};

export const httpApi = {
  // activity（行動軌跡、計畫與任務：僅電腦端 SQLite）
  getActivitySummary: (p?: { days?: number; include_code_sync?: boolean }) =>
    request<ActivitySummaryResponse>("GET", `/activity/summary${qs(p ?? {})}`),
  getActivityFlashback: (limit?: number) =>
    request<ActivityFlashbackResponse>("GET", `/activity/flashback${qs({ limit })}`),
  listActivityPlans: () => request<ActivityPlansResponse>("GET", "/activity/plans"),
  createActivityPlan: (body: { title: string; horizon?: PlanHorizon; target_day?: string }) =>
    request<ActivityPlan>("POST", "/activity/plans", body),
  patchActivityPlan: (
    id: string,
    patch: { title?: string; horizon?: PlanHorizon; target_day?: string; status?: PlanStatus },
  ) => request<ActivityPlan>("PATCH", `/activity/plans/${id}`, patch),
  resetActivityPlan: (
    id: string,
    body?: { title?: string; horizon?: PlanHorizon; target_day?: string; carry_over_todos?: boolean },
  ) => request<ActivityPlanResetResponse>("POST", `/activity/plans/${id}/reset`, body ?? {}),
  resetAllActivityPlans: () => request<ActivityResetAllResponse>("POST", "/activity/plans/reset-all"),
  deleteActivityPlan: (id: string) => request<{ deleted: boolean }>("DELETE", `/activity/plans/${id}`),
  listActivityTasks: (p?: { day?: string; include_dropped?: boolean }) =>
    request<ActivityTasksResponse>("GET", `/activity/tasks${qs(p ?? {})}`),
  createActivityTask: (body: {
    title: string;
    cadence?: TaskCadence;
    period_key: string;
    plan_id?: string | null;
    remind_at?: string | null;
  }) => request<ActivityTask>("POST", "/activity/tasks", body),
  patchActivityTask: (
    id: string,
    patch: {
      title?: string;
      plan_id?: string | null;
      period_key?: string;
      status?: TaskStatus;
      remind_at?: string | null;
      remind_acked?: boolean;
    },
  ) => request<ActivityTask>("PATCH", `/activity/tasks/${id}`, patch),
  deleteActivityTask: (id: string) => request<{ deleted: boolean }>("DELETE", `/activity/tasks/${id}`),
  createActivityRoutine: (body: { plan_id: string; title: string; remind_time?: string | null }) =>
    request<ActivityRoutine>("POST", "/activity/routines", body),
  patchActivityRoutine: (
    id: string,
    patch: {
      title?: string;
      archived?: boolean;
      remind_time?: string | null;
      remind_acked_day?: string | null;
      remind_snooze_until?: string | null;
    },
  ) => request<ActivityRoutine>("PATCH", `/activity/routines/${id}`, patch),
  toggleActivityRoutine: (id: string, body: { day: string; done: boolean }) =>
    request<ActivityRoutine>("POST", `/activity/routines/${id}/toggle`, body),
  deleteActivityRoutine: (id: string) => request<{ deleted: boolean }>("DELETE", `/activity/routines/${id}`),
  listDueActivityReminders: () => request<ActivityDueRemindersResponse>("GET", "/activity/reminders/due"),

  // cards
  createCard: (tag_ids: string[] = [], activity?: ActivityRequestContext) =>
    request<CardDetail>("POST", "/cards", { title: "", body: "", tag_ids }, undefined, activity),
  getCard: (id: string) => request<CardDetail>("GET", `/cards/${id}`),
  cardTitle: (id: string) => request<{ id: string; title: string }>("GET", `/cards/${id}/title`),
  cardTitles: (ids: string[]) =>
    request<{ titles: Record<string, string> }>("GET", `/cards/titles${qs({ ids: ids.join(",") })}`),
  listAllCardTitles: () => request<{ items: { id: string; title: string }[] }>("GET", "/cards/titles/all"),
  patchCard: (
    id: string,
    patch: { title?: string; body?: string; card_type?: CardType; curation_status?: CurationStatus; sources?: string[]; file_path?: string | null },
    expected_updated_at: string,
    activity?: ActivityRequestContext,
  ) => request<CardDetail>("PATCH", `/cards/${id}`, { ...patch, expected_updated_at }, undefined, activity),
  writeCardFile: (id: string, payload: { expected_updated_at: string; force?: boolean }) =>
    request<import("./types").FileSyncResult>("POST", `/cards/${id}/file/write`, payload),
  readCardFile: (id: string) =>
    request<{ card: CardDetail; mtime: number; message: string }>("POST", `/cards/${id}/file/read`),
  listCardFileBackups: (id: string) =>
    request<{ backups: { filename: string; time: string }[] }>("GET", `/cards/${id}/file/backups`),
  restoreCardFileBackup: (id: string, backup_filename?: string) =>
    request<{ card: CardDetail; mtime: number; message: string }>("POST", `/cards/${id}/file/restore`, { backup_filename }),
  cardImpact: (id: string) => request<CardImpact>("GET", `/cards/${id}/impact`),
  deleteCard: (id: string) => request<{ deleted: boolean }>("DELETE", `/cards/${id}`),
  listCards: (p: {
    q?: string;
    tag_id?: string;
    unclassified?: boolean;
    curation_status?: CurationStatus;
    card_type?: CardType;
    limit?: number;
  }) => request<{ items: CardSummary[] }>("GET", `/cards${qs(p)}`),
  // links
  putLink: (
    source_id: string,
    target_id: string,
    opts?: { relation_type?: RelationType; status?: LinkStatus; reason?: string },
  ) =>
    request<BoardLink & { existed: boolean }>("PUT", "/links", {
      source_id,
      target_id,
      relation_type: opts?.relation_type ?? "延伸",
      status: opts?.status ?? "confirmed",
      reason: opts?.reason ?? "",
    }),
  patchLink: (
    source_id: string,
    target_id: string,
    patch: { old_relation_type?: RelationType; relation_type?: RelationType; status?: LinkStatus; reason?: string },
  ) => request<BoardLink>("PATCH", `/links/${source_id}/${target_id}`, patch),
  deleteLink: (source_id: string, target_id: string, relation_type?: RelationType) =>
    request<{ deleted: boolean }>("DELETE", `/links/${source_id}/${target_id}${qs({ relation_type })}`),
  // tags
  listTags: () => request<TagsResponse>("GET", "/tags"),
  createTag: (
    name: string,
    axis: Tag["axis"],
    parent_id: string | null,
    extra?: { facet?: string | null; definition?: string },
  ) => request<Tag>("POST", "/tags", { name, axis, parent_id, ...extra }),
  patchTag: (
    id: string,
    patch: { name?: string; facet?: string | null; definition?: string; parent_id?: string | null },
  ) => request<Tag>("PATCH", `/tags/${id}`, patch),
  addTagAlias: (tag_id: string, alias: string) =>
    request<Tag>("POST", `/tags/${tag_id}/aliases`, { alias }),
  removeTagAlias: (tag_id: string, alias: string) =>
    request<Tag>("DELETE", `/tags/${tag_id}/aliases/${encodeURIComponent(alias)}`),
  resolveTag: (query: string, axis?: Tag["axis"]) =>
    request<TagResolveResponse>("POST", "/tags/resolve", { query, axis }),
  mergeTag: (source_id: string, target_id: string) =>
    request<Tag>("POST", `/tags/${source_id}/merge`, { target_id }),
  deletePreview: (id: string) => request<DeletePreview>("GET", `/tags/${id}/delete-preview`),
  deleteTag: (id: string) => request<{ deleted: boolean }>("DELETE", `/tags/${id}`),
  assignTag: (card_id: string, tag_id: string) => request<{ existed: boolean }>("PUT", `/cards/${card_id}/tags/${tag_id}`),
  unassignTag: (card_id: string, tag_id: string) => request<{ removed: boolean }>("DELETE", `/cards/${card_id}/tags/${tag_id}`),
  getConceptGraph: (p: {
    min_cooccurrence?: number;
    min_jaccard?: number;
    max_neighbors?: number;
    include_locations?: boolean;
  }) => request<ConceptGraphResponse>("GET", `/graph/concepts${qs(p)}`),
  // boards
  listBoards: () => request<{ boards: BoardSummary[] }>("GET", "/boards"),
  createBoard: (name: string, kind: BoardKind = "board") =>
    request<BoardSummary>("POST", "/boards", { name, kind }),
  renameBoard: (id: string, name: string) => request<{ id: string; name: string }>("PATCH", `/boards/${id}`, { name }),
  // opts 只有電腦端（問題白板）認得；Dexie 的 deleteBoard 只收 id，但 Dexie 沒有問題白板，不傳 opts 就是預設行為。
  // 底下有問題白板又沒傳 children 時，後端回 IN_USE 並列出子問題，不會默默刪掉
  deleteBoard: (id: string, opts: { children?: BoardChildrenMode; keep_record?: boolean; reason?: string } = {}) =>
    request<{ deleted: boolean; deleted_count?: number; archived_count?: number; promoted_count?: number }>(
      "DELETE",
      `/boards/${id}${qs(opts)}`,
    ),
  // 問題白板：僅電腦端 SQLite。新增方法時 httpDriver.ts 要同步，否則 Proxy 回 501
  boardDeletePreview: (id: string) => request<BoardDeletePreview>("GET", `/boards/${id}/delete-preview`),
  createBoardQuestion: (
    parent_board_id: string,
    body: { name: string; kind?: BoardQuestion["kind"]; reason?: string; x: number; y: number; w?: number; h?: number },
  ) => request<BoardSummary>("POST", `/boards/${parent_board_id}/questions`, body),
  patchBoardQuestion: (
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
  ) => request<BoardQuestion>("PATCH", `/boards/${board_id}/question`, patch),
  listArchivedQuestions: () => request<{ questions: ArchivedQuestion[] }>("GET", "/questions/archived"),
  boardQuestionPage: (id: string) => request<QuestionPage>("GET", `/boards/${id}/question-page`),
  // 移動問題白板（連同子孫）到另一塊白板底下；已在目標底下回 moved:false。僅電腦端，httpDriver.ts 要同步，否則 Proxy 回 501
  moveBoardQuestion: (board_id: string, new_parent_board_id: string | null) =>
    request<{ moved: boolean; board_id: string; parent_board_id: string | null; x: number | null; y: number | null }>(
      "POST",
      `/boards/${board_id}/question/move`,
      { new_parent_board_id },
    ),
  // 問題關聯：僅電腦端 SQLite。新增方法時 httpDriver.ts 要同步，否則 Proxy 回 501
  listQuestionRelations: (board_id: string) =>
    request<{ relations: QuestionRelation[] }>("GET", `/boards/${board_id}/relations`),
  // supports：source 支持 target；對稱類型由後端正規化，前端不用管 id 大小
  createQuestionRelation: (body: { source_board_id: string; target_board_id: string; relation_type: QuestionRelationType }) =>
    request<{ id: string; existed: boolean }>("POST", "/question-relations", body),
  deleteQuestionRelation: (id: string) => request<{ deleted: boolean }>("DELETE", `/question-relations/${id}`),
  listAllQuestionRelations: () => request<{ relations: QuestionRelationEdge[] }>("GET", "/question-relations"),
  // 星狀：source 對每個 target 建立同一種關聯，單一交易全成功或全回滾；有方向的類型是 source → target
  createQuestionRelationsBatch: (body: { source_board_id: string; target_board_ids: string[]; relation_type: QuestionRelationType }) =>
    request<{ results: { target_board_id: string; id: string; existed: boolean }[] }>("POST", "/question-relations/batch", body),
  // 以整塊白板為錨點的推薦：僅電腦端。新增方法時 httpDriver.ts 要同步，否則 Proxy 回 501
  boardRecommendations: (id: string, limit?: number) =>
    request<BoardRecommendations>("GET", `/boards/${id}/recommendations${qs({ limit })}`),
  getBoard: (id: string) => request<BoardData>("GET", `/boards/${id}`),
  addToBoard: (board_id: string, card_id: string, x: number, y: number) =>
    request<Omit<BoardCard, "title" | "body" | "updated_at">>("POST", `/boards/${board_id}/cards`, { card_id, x, y }),
  // assumption: h 傳 null＝把高度設回 NULL（自動高度），省略＝不變更；後端端點是否區分兩者尚未確認（見驗證 J-1）
  patchBoardCards: (board_id: string, items: { card_id: string; x: number; y: number; w?: number; h?: number | null }[]) =>
    request<{ updated: number }>("PATCH", `/boards/${board_id}/cards`, { items }),
  removeFromBoard: (board_id: string, card_id: string) =>
    request<{ removed: boolean }>("DELETE", `/boards/${board_id}/cards/${card_id}`),
  createBoardGroup: (
    board_id: string,
    body: { label?: string; x: number; y: number; w?: number; h?: number; color?: string },
  ) => request<BoardGroup>("POST", `/boards/${board_id}/groups`, body),
  patchBoardGroup: (
    board_id: string,
    group_id: string,
    patch: { label?: string; x?: number; y?: number; w?: number; h?: number; color?: string },
  ) => request<BoardGroup>("PATCH", `/boards/${board_id}/groups/${group_id}`, patch),
  deleteBoardGroup: (board_id: string, group_id: string) =>
    request<{ deleted: boolean }>("DELETE", `/boards/${board_id}/groups/${group_id}`),
  createBoardNote: (
    board_id: string,
    body: { text?: string; x: number; y: number; w?: number; h?: number; color?: string },
  ) => request<BoardNote>("POST", `/boards/${board_id}/notes`, body),
  patchBoardNote: (
    board_id: string,
    note_id: string,
    patch: { text?: string; x?: number; y?: number; w?: number; h?: number; color?: string },
  ) => request<BoardNote>("PATCH", `/boards/${board_id}/notes/${note_id}`, patch),
  deleteBoardNote: (board_id: string, note_id: string) =>
    request<{ deleted: boolean }>("DELETE", `/boards/${board_id}/notes/${note_id}`),
  // 頭腦風暴分支格與視覺連線：雙端支援（SQLite 與 IndexedDB）。新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 必須同步
  createBoardSketchNode: (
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
  ) => request<BoardSketchNode>("POST", `/boards/${board_id}/sketch-nodes`, body),
  patchBoardSketchNodes: (
    board_id: string,
    items: { id: string; x: number; y: number; w?: number; h?: number }[],
  ) => request<{ updated: number }>("PATCH", `/boards/${board_id}/sketch-nodes`, { items }),
  patchBoardSketchNode: (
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
  ) => request<BoardSketchNode>("PATCH", `/boards/${board_id}/sketch-nodes/${node_id}`, patch),
  deleteBoardSketchNode: (board_id: string, node_id: string) =>
    request<{ deleted: boolean }>("DELETE", `/boards/${board_id}/sketch-nodes/${node_id}`),
  createBoardSketchEdge: (
    board_id: string,
    body: {
      source_kind: SketchEndpointKind;
      source_id: string;
      target_kind: SketchEndpointKind;
      target_id: string;
      line_style?: SketchLineStyle;
      label?: string;
    },
  ) => request<BoardSketchEdge>("POST", `/boards/${board_id}/sketch-edges`, body),
  patchBoardSketchEdge: (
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
  ) => request<BoardSketchEdge>("PATCH", `/boards/${board_id}/sketch-edges/${edge_id}`, patch),
  deleteBoardSketchEdge: (board_id: string, edge_id: string) =>
    request<{ deleted: boolean }>("DELETE", `/boards/${board_id}/sketch-edges/${edge_id}`),
  branchBoardSketchEdge: (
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
  ) => request<BoardSketchBranchResult>("POST", `/boards/${board_id}/sketch-edges/${edge_id}/branch`, body),
  batchCreateBoardSketch: (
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
  ) => request<{ nodes: BoardSketchNode[]; edges: BoardSketchEdge[] }>("POST", `/boards/${board_id}/sketch-batch`, body),
  transferSketch: (
    board_id: string,
    body: { mode: "transfer" | "promote"; target_board_id?: string | null; delete_source?: boolean },
  ) => request<BoardSketchTransferResult>("POST", `/boards/${board_id}/transfer-sketch`, body),
  // 白板文獻節點：僅電腦端 SQLite。新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步
  addLiteratureToBoard: (board_id: string, body: { literature_id: string; x: number; y: number; w?: number; h?: number }) =>
    request<BoardLiterature>("POST", `/boards/${board_id}/literatures`, body),
  patchBoardLiterature: (
    board_id: string,
    literature_id: string,
    patch: { x?: number; y?: number; w?: number; h?: number },
  ) => request<BoardLiterature>("PATCH", `/boards/${board_id}/literatures/${literature_id}`, patch),
  removeLiteratureFromBoard: (board_id: string, literature_id: string) =>
    request<{ removed: boolean }>("DELETE", `/boards/${board_id}/literatures/${literature_id}`),
  // 白板圖片與圖片連線：僅電腦端 SQLite。新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步
  createBoardImage: (board_id: string, body: { media_id: string; x: number; y: number; w: number; h: number }) =>
    request<BoardImage>("POST", `/boards/${board_id}/images`, body),
  // 裁切四欄必須一起送（後端驗證）
  patchBoardImage: (
    board_id: string,
    image_id: string,
    patch: {
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      crop_x?: number;
      crop_y?: number;
      crop_w?: number;
      crop_h?: number;
    },
  ) => request<BoardImage>("PATCH", `/boards/${board_id}/images/${image_id}`, patch),
  deleteBoardImage: (board_id: string, image_id: string) =>
    request<{ deleted: boolean }>("DELETE", `/boards/${board_id}/images/${image_id}`),
  putBoardImageLink: (board_id: string, image_id: string, card_id: string) =>
    request<{ existed: boolean }>("PUT", `/boards/${board_id}/image-links`, { image_id, card_id }),
  deleteBoardImageLink: (board_id: string, image_id: string, card_id: string) =>
    request<{ deleted: boolean }>("DELETE", `/boards/${board_id}/image-links/${image_id}/${card_id}`),
  // media
  uploadMedia: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<MediaInfo>("POST", "/media", undefined, form);
  },
  mediaInfo: (id: string) => request<MediaInfo>("GET", `/media/${id}/info`),
  cleanupMedia: (dry_run = true) => request<CleanupResult>("POST", `/media/cleanup?dry_run=${dry_run}`),
  // sync
  syncExport: () => request<SyncPackage>("GET", "/sync/export"),
  syncDiff: (pkg: SyncPackage) => request<SyncDiffReport>("POST", "/sync/diff", pkg),
  syncApply: (payload: SyncApplyRequest) => request<SyncApplyResult>("POST", "/sync/apply", payload),
  // 對齊後端 cards.py::sync_overwrite 實際回傳欄位（images_pruned 與 image_links_pruned 為獨立整數），修正原先物件型別錯誤導致前端讀取為 undefined 而靜默吞掉圖片遺失警告的問題。
  syncOverwrite: (pkg: SyncPackage) =>
    request<{
      restored: boolean;
      snapshot_path: string; // 對齊 cards.py::sync_overwrite 新增的回傳欄位：覆蓋前的整庫快照路徑
      cards_count: number;
      daily_pruned: { bindings: number; converted_refs: number };
      notes_pruned: number;
      patterns_pruned: number;
      card_relations_pruned: number;
      questions_pruned: number;
      relations_pruned: number;
      images_pruned: number;
      image_links_pruned: number;
      relation_patterns_pruned: number; // 對齊 cards.py::sync_overwrite：保留本機句型時被捨棄的筆數
      mind_nodes_pruned: number;
      sketch_nodes_pruned: number;
      sketch_edges_pruned: number;
      anatomy_pin_cards_pruned: number;
    }>(
      "POST",
      "/sync/overwrite",
      pkg,
    ),
  syncSaveToFile: (target_path: string) =>
    request<{
      saved: boolean;
      path: string;
      exported_at: string;
      kept_previous: boolean;
      history_count: number;
      history_dir: string | null;
    }>("POST", "/sync/save-file", { target_path }),
  pickSystemFile: (body: {
    mode?: "open" | "save";
    title?: string;
    initial_path?: string | null;
    default_name?: string;
  }) => request<{ cancelled: boolean; path: string | null }>("POST", "/system/pick-file", body),
  shutdownServer: () => request<{ shutting_down: boolean }>("POST", "/system/shutdown"),
  launchPhysio: () => request<{ url: string; started: boolean }>("POST", "/system/launch-physio"),
  // relations
  listRelationPatterns: () => request<{ patterns: RelationPattern[] }>("GET", "/relation-patterns"),
  createRelationPattern: (body: RelationPatternCreate) =>
    request<RelationPattern>("POST", "/relation-patterns", body),
  patchRelationPattern: (id: string, patch: RelationPatternPatch) =>
    request<RelationPattern>("PATCH", `/relation-patterns/${id}`, patch),
  deleteRelationPattern: (id: string) =>
    request<{ deleted: boolean }>("DELETE", `/relation-patterns/${id}`),
  getCardRelation: (card_id: string) =>
    request<{ relation: CardRelation | null }>("GET", `/cards/${card_id}/relation`),
  putCardRelation: (card_id: string, body: CardRelationPut) =>
    request<{ relation: CardRelation }>("PUT", `/cards/${card_id}/relation`, body),
  deleteCardRelation: (card_id: string) =>
    request<{ removed: boolean }>("DELETE", `/cards/${card_id}/relation`),
  getRelationsReport: () => request<RelationsReport>("GET", "/relations/report"),
  // literature（文獻庫）：僅電腦端 SQLite。新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步，否則 Proxy 回 501
  listLiterature: (p: { q?: string; collection_id?: string; uncited?: boolean; limit?: number }) =>
    request<{ items: LiteratureSummary[] }>("GET", `/literature${qs(p)}`),
  createLiterature: (body: {
    title?: string;
    body?: string;
    author?: string;
    url?: string;
    captured_on?: string;
    collection_id?: string;
  }) => request<Literature>("POST", "/literature", body),
  getLiterature: (id: string) => request<Literature>("GET", `/literature/${id}`),
  patchLiterature: (
    id: string,
    patch: { title?: string; body?: string; author?: string; url?: string; captured_on?: string },
    expected_updated_at: string,
  ) => request<Literature>("PATCH", `/literature/${id}`, { ...patch, expected_updated_at }),
  literatureDeletePreview: (id: string) =>
    request<LiteratureDeleteImpact>("GET", `/literature/${id}/delete-preview`),
  deleteLiterature: (id: string) => request<{ deleted: boolean }>("DELETE", `/literature/${id}`),
  listLiteratureCollections: () =>
    request<{ collections: LiteratureCollection[] }>("GET", "/literature-collections"),
  createLiteratureCollection: (name: string) =>
    request<LiteratureCollection>("POST", "/literature-collections", { name }),
  renameLiteratureCollection: (id: string, name: string) =>
    request<LiteratureCollection>("PATCH", `/literature-collections/${id}`, { name }),
  deleteLiteratureCollection: (id: string) =>
    request<{ deleted: boolean }>("DELETE", `/literature-collections/${id}`),
  addLiteratureToCollection: (collection_id: string, literature_id: string) =>
    request<{ existed: boolean }>("PUT", `/literature-collections/${collection_id}/items/${literature_id}`),
  removeLiteratureFromCollection: (collection_id: string, literature_id: string) =>
    request<{ removed: boolean }>("DELETE", `/literature-collections/${collection_id}/items/${literature_id}`),
  listCardLiterature: (card_id: string) =>
    request<{ citations: CardLiteratureRef[] }>("GET", `/cards/${card_id}/literature`),
  putCardLiterature: (card_id: string, body: { literature_id: string; locator?: string }) =>
    request<{ id: string; card_id: string; literature_id: string; locator: string; existed: boolean }>(
      "PUT",
      `/cards/${card_id}/literature`,
      body,
    ),
  patchLiteratureCitation: (id: string, locator: string) =>
    request<{ id: string; locator: string }>("PATCH", `/literature-citations/${id}`, { locator }),
  deleteLiteratureCitation: (id: string) => request<{ removed: boolean }>("DELETE", `/literature-citations/${id}`),
  // daily（今日總結）：雙端支援（SQLite 與 IndexedDB）。新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步
  listDailyStreams: (day: string) => request<{ items: DailyStream[] }>("GET", `/daily/streams${qs({ day })}`),
  listDailyStreamsRange: (p: {
    from_day?: string;
    to_day?: string;
    kind?: DailyStreamKind;
    q?: string;
    limit?: number;
  }) => request<DailyStreamsRangeResponse>("GET", `/daily/streams/range${qs(p)}`),
  createDailyStream: (
    day: string,
    opts?: { kind?: DailyStreamKind; title?: string; review_text?: string },
  ) => request<DailyStream>("POST", "/daily/streams", { day, ...opts }),
  patchDailyStream: (
    id: string,
    patch: { title?: string; recall_text?: string; review_text?: string },
    expected_updated_at: string,
  ) => request<DailyStream>("PATCH", `/daily/streams/${id}`, { ...patch, expected_updated_at }),
  unlockDailyStream: (id: string, recall_text: string, expected_updated_at: string) =>
    request<DailyStream>("POST", `/daily/streams/${id}/unlock`, { recall_text, expected_updated_at }),
  finishDailyStream: (id: string, review_text: string, expected_updated_at: string) =>
    request<DailyStream>("POST", `/daily/streams/${id}/finish`, { review_text, expected_updated_at }),
  reopenDailyStream: (id: string, expected_updated_at: string) =>
    request<DailyStream>("POST", `/daily/streams/${id}/reopen`, { expected_updated_at }),
  peekDailyStream: (id: string) => request<DailyStream>("POST", `/daily/streams/${id}/peek`),
  convertDailyStream: (id: string, expected_updated_at: string) =>
    request<DailyStream>("POST", `/daily/streams/${id}/convert`, { expected_updated_at }),
  deleteDailyStream: (id: string) => request<{ deleted: boolean }>("DELETE", `/daily/streams/${id}`),
  bindDailyCard: (stream_id: string, card_id: string) =>
    request<DailyStream>("PUT", `/daily/streams/${stream_id}/cards/${card_id}`),
  unbindDailyCard: (stream_id: string, card_id: string) =>
    request<DailyStream>("DELETE", `/daily/streams/${stream_id}/cards/${card_id}`),
  listDailyChanges: (from: string, to: string) =>
    request<DailyChangesResponse>("GET", `/daily/changes${qs({ from, to })}`),
  // mindmap（心智圖）：雙端支援（SQLite 與 IndexedDB）。新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步
  getMindMap: (board_id: string) => request<MindMapData>("GET", `/boards/${board_id}/mindmap`),
  patchMindMapTitle: (board_id: string, mindmap_title: string) =>
    request<MindMapData>("PATCH", `/boards/${board_id}/mindmap`, { mindmap_title }),
  createMindNode: (
    board_id: string,
    body: {
      parent_id?: string | null;
      type?: MindNodeType;
      text?: string;
      edge_label?: string;
      ref_id?: string | null;
      position?: number;
    },
  ) => request<MindMapData>("POST", `/boards/${board_id}/mindmap/nodes`, body),
  patchMindNode: (
    board_id: string,
    node_id: string,
    patch: { text?: string; edge_label?: string; collapsed?: 0 | 1 },
  ) => request<MindMapData>("PATCH", `/boards/${board_id}/mindmap/nodes/${node_id}`, patch),
  // 原因：一次折疊／展開多個節點，避免逐筆 PATCH 造成多次往返與中途失敗的半套狀態；新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步
  patchMindNodesCollapsed: (board_id: string, items: { id: string; collapsed: 0 | 1 }[]) =>
    request<MindMapData>("PATCH", `/boards/${board_id}/mindmap/nodes/collapsed`, { items }),
  moveMindNode: (
    board_id: string,
    node_id: string,
    body: { parent_id: string | null; position: number },
  ) => request<MindMapData>("POST", `/boards/${board_id}/mindmap/nodes/${node_id}/move`, body),
  deleteMindNode: (
    board_id: string,
    node_id: string,
    children?: MindNodeChildrenMode,
  ) => request<MindMapData>("DELETE", `/boards/${board_id}/mindmap/nodes/${node_id}${qs({ children })}`),
  // 3D 解剖標記點（僅電腦端 SQLite；新增方法時 driver.ts／httpDriver.ts／indexedDbDriver.ts 要同步，否則 Proxy 回 501）
  listAnatomyPins: () => request<{ items: AnatomyPinWire[] }>("GET", "/anatomy/pins"),
  upsertAnatomyPin: (id: string, body: AnatomyPinUpsertWire) =>
    request<AnatomyPinWire>("PUT", `/anatomy/pins/${encodeURIComponent(id)}`, body),
  deleteAnatomyPin: (id: string) =>
    request<{ deleted: boolean }>("DELETE", `/anatomy/pins/${encodeURIComponent(id)}`),
  importAnatomyPins: (pins: readonly AnatomyPinWire[]) =>
    request<AnatomyPinsImportResult>("POST", "/anatomy/pins/import", { pins }),
};

import { getStorageDriver } from "./lib/storage";

// 只有這些桌面專屬方法允許在 driver 沒實作時退回 httpApi（打後端）。
// 原因：其餘方法若退回，Dexie 模式會悄悄讀寫伺服器資料而不是 IndexedDB，資料語義錯了卻沒有任何錯誤。
// 純靜態前端環境下，driver 必須自行提供明確存根以拋出錯誤，絕不允許靜默退回必定失敗的網路請求
const DESKTOP_ONLY_FALLBACK: ReadonlySet<string> = new Set([]);

export const api: typeof httpApi = new Proxy(httpApi, {
  get(target, prop, receiver) {
    const driver = getStorageDriver();
    let val = Reflect.get(driver, prop);
    if (val === undefined || val === null) {
      val = Reflect.get(target, prop, receiver);
      if (val !== undefined && !(typeof prop === "string" && DESKTOP_ONLY_FALLBACK.has(prop))) {
        const method = String(prop);
        return () =>
          Promise.reject(new ApiError("DRIVER_METHOD_MISSING", `目前的儲存驅動沒有實作 ${method}`, 501, { method }));
      }
    }
    return typeof val === "function" ? val.bind(driver) : val;
  },
});

// @depends-on 考卷複習頁::pushToCardnote（經 window.__cardnoteApi 呼叫 listTags／createTag／resolveTag／uploadMedia／createCard／getCard／patchCard／assignTag／unassignTag，並讀取 ApiError.status 與 CardDetail.warnings；改名或改簽名會讓考卷同步逐張失敗）
if (typeof window !== "undefined") {
  (window as any).__cardnoteApi = api;
}