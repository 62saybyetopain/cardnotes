// @depends-on ./driver.ts
// @depends-on ./dexieDb.ts
// @depends-on ../relations.ts
// @depends-on ../../types.ts
import { ApiError } from "../../api";
import { LEGACY_FORCE_HYPOTHESIS, LEGACY_RELATION_MAP } from "../relations";
import type {
  ActivityRequestContext,
  ArchivedQuestion,
  BoardCard,
  BoardChildrenMode,
  BoardContents,
  BoardData,
  BoardDeletePreview,
  BoardGroup,
  BoardImage,
  BoardImageLink,
  BoardKind,
  BoardLink,
  BoardLiterature,
  BoardNote,
  BoardQuestion,
  BoardQuestionNode,
  BoardSketchBranchResult,
  BoardSketchEdge,
  BoardSketchNode,
  BoardSketchTransferResult,
  BoardSummary,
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
  DailyChange,
  DailyChangesResponse,
  DailyStatus,
  DailyStream,
  DailyStreamCardSyncItem,
  DailyStreamKind,
  DailyStreamsRangeResponse,
  DailyStreamSyncItem,
  DeletePreview,
  LinkStatus,
  Literature,
  LiteratureCitation,
  LiteratureCollection,
  LiteratureDeleteImpact,
  LiteratureSummary,
  MediaInfo,
  MindMapData,
  MindNode,
  MindNodeChildrenMode,
  MindNodeRefStatus,
  MindNodeSyncItem,
  MindNodeType,
  QuestionPage,
  QuestionPageSelf,
  QuestionRelation,
  QuestionRelationEdge,
  QuestionRelationType,
  RelationPattern,
  RelationPatternCreate,
  RelationPatternPatch,
  RelationsReport,
  RelationType,
  SketchEndpointKind,
  SketchLineStyle,
  SketchNodeRole,
  SketchNodeStyle,
  SyncApplyRequest,
  SyncApplyResult,
  SyncBoardLiteratureItem,
  SyncDailyStreamDiff,
  SyncDiffReport,
  SyncLinkUpdateDiff,
  SyncLiteratureBundle,
  SyncLiteratureItem,
  SyncMindMapDiff,
  SyncPackage,
  SyncSketchBoardDiff,
  SyncTombstoneItem,
  SyncTombstonePending,
  Tag,
  TagResolveResponse,
  TagsResponse,
  TombstoneEntityType,
} from "../../types";
import {
  QUESTION_DIRECTED_RELATIONS,
  SKETCH_DEFAULT_H,
  SKETCH_DEFAULT_W,
  SKETCH_JUNCTION_SIZE,
} from "../../types";
import {
  collectOverwriteReferencedMediaIds,
  resolveBoardImagesForOverwrite,
  resolveUploadMime,
  validateBoardImagesPackagePair,
  validateCropPatch,
  validateCropRect,
  validateFiniteCoord,
  validatePositiveDimension,
} from "./boardImageHelpers";
import { extractMediaIds } from "../media";
import {
  DEFAULT_LIT_WIDTH,
  normalizeLocator,
  resolveLiteratureBundleForOverwrite,
  validateCollectionName,
  validateLiteratureFields,
  type FullSyncLiteratureBundle,
} from "./literatureHelpers";
import {
  QUESTION_DEFAULT_H,
  QUESTION_DEFAULT_W,
  QUESTION_FIRST_POS,
  QUESTION_NEW_GAP,
  QUESTION_PROMOTE_GAP,
  assertNoQuestionCycleOnMove,
  computeQuestionAncestors,
  computeQuestionDescendants,
  computeQuestionPathNames,
  normalizeQuestionRelationEndpoints,
  resolveQuestionsAndRelationsForOverwrite,
  validateBoardQuestionFields,
  type BoardQuestionSyncItem,
  type QuestionRelationSyncItem,
} from "./questionHelpers";
import { db, type DbBoard, type DbBoardCard, type DbCard, type DbDailyStream, type DbMindNode } from "./dexieDb";
import type { StorageDriver } from "./driver";

function utcNow(): string {
  return new Date().toISOString();
}

/** 同步決定性雜湊：禁止在 Dexie transaction 內呼叫 crypto.subtle（非 IDB Promise 會提前關閉交易）。 */
function sketchBundleVersion(
  kind: BoardKind,
  nodes: readonly BoardSketchNode[],
  edges: readonly BoardSketchEdge[],
  groups: readonly BoardGroup[],
  notes: readonly BoardNote[],
): string {
  const payload = JSON.stringify({
    kind,
    nodes: [...nodes]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((n) => [n.id, n.text, n.role, n.style, n.color, n.done ? 1 : 0, +n.x.toFixed(4), +n.y.toFixed(4), +n.w.toFixed(4), +n.h.toFixed(4)]),
    edges: [...edges]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((e) => [e.id, e.source_kind, e.source_id, e.target_kind, e.target_id, e.line_style, e.label]),
    groups: [...groups]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((g) => [g.id, g.label, +g.x.toFixed(4), +g.y.toFixed(4), +g.w.toFixed(4), +g.h.toFixed(4), g.color]),
    notes: [...notes]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((n) => [n.id, n.text, +n.x.toFixed(4), +n.y.toFixed(4), +n.w.toFixed(4), +(n.h ?? 420).toFixed(4), n.color]),
  });
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = ((h2 << 5) + h2 + ch) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}_${payload.length}`;
}

function newId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
}

const CARD_REF_RE = /(?<!!)\[(?:\\.|[^\[\]\\])*\]\(card:([0-9a-fA-F-]{36})\)/g;

function getCardRefs(body: string): string[] {
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = CARD_REF_RE.exec(body)) !== null) {
    matches.push(m[1].toLowerCase());
  }
  return Array.from(new Set(matches));
}

function makeSnippet(body: string, q?: string): string {
  if (q) {
    const idx = body.toLowerCase().indexOf(q.toLowerCase());
    if (idx >= 0) {
      const start = Math.max(0, idx - 40);
      return (start > 0 ? "…" : "") + body.slice(start, idx + 120);
    }
  }
  return body.slice(0, 160);
}

const DAILY_TEXT_MAX = 100_000;
const MAX_DAILY_CHANGES = 500;
const MAX_DAILY_ARCHIVE = 300;

function parseDay(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) {
    throw new ApiError("VALIDATION_ERROR", `日期格式錯誤（需為 YYYY-MM-DD）：${raw}`, 422);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new ApiError("VALIDATION_ERROR", `日期格式錯誤（需為 YYYY-MM-DD）：${raw}`, 422);
  }
  return raw;
}

function parseUtcBound(raw: string, name: string): number {
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    throw new ApiError("VALIDATION_ERROR", `${name} 必須帶時區（例如結尾 Z 或 +09:00）`, 422);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new ApiError("VALIDATION_ERROR", `${name} 不是有效的 ISO 時間：${raw}`, 422);
  }
  return ms;
}

function validateDailyStreamInvariants(s: DailyStreamSyncItem): void {
  if (s.kind === "journal") {
    if (s.status !== "done" || s.unlocked_at !== null || s.peeked_at !== null || s.recall_text !== "") {
      throw new ApiError("VALIDATION_ERROR", "靈感日記（journal）必須為 done 狀態且不可有盲寫或解鎖紀錄", 422);
    }
  } else {
    if ((s.status === "recalling") !== (s.unlocked_at === null)) {
      throw new ApiError("VALIDATION_ERROR", "卡片總結（card）的 recalling 狀態與 unlocked_at 必須一致", 422);
    }
  }
  if (s.converted_card_id !== null && s.status !== "done") {
    throw new ApiError("VALIDATION_ERROR", "已轉為卡片的紀錄必須為 done 狀態", 422);
  }
}

function isoGt(a: string, b: string): boolean {
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (Number.isFinite(ma) && Number.isFinite(mb)) return ma > mb;
  return a > b;
}

function isoGe(a: string, b: string): boolean {
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (Number.isFinite(ma) && Number.isFinite(mb)) return ma >= mb;
  return a >= b;
}

function tombstoneKey(entity_type: TombstoneEntityType, entity_key: string): string {
  return `${entity_type}::${entity_key}`;
}

async function recordTombstone(
  entity_type: TombstoneEntityType,
  entity_key: string,
  label_snapshot = "",
  deleted_at = utcNow(),
): Promise<void> {
  const key = tombstoneKey(entity_type, entity_key);
  const prev = await db.sync_tombstones.get(key);
  const nextDeletedAt = prev && isoGt(prev.deleted_at, deleted_at) ? prev.deleted_at : deleted_at;
  const nextLabel = label_snapshot || prev?.label_snapshot || "";
  await db.sync_tombstones.put({
    key,
    entity_type,
    entity_key,
    deleted_at: nextDeletedAt,
    label_snapshot: nextLabel,
  });
}

async function clearTombstone(entity_type: TombstoneEntityType, entity_key: string): Promise<void> {
  await db.sync_tombstones.delete(tombstoneKey(entity_type, entity_key));
}

function assertMindNodesAcyclic(nodes: MindNodeSyncItem[]): void {
  const byBoard = new Map<string, Map<string, string | null>>();
  for (const mn of nodes) {
    let m = byBoard.get(mn.board_id);
    if (!m) {
      m = new Map<string, string | null>();
      byBoard.set(mn.board_id, m);
    }
    m.set(mn.id, mn.parent_id);
  }
  for (const [bid, parentOf] of byBoard.entries()) {
    for (const [nid, pid] of parentOf.entries()) {
      if (pid !== null && !parentOf.has(pid)) {
        throw new ApiError("VALIDATION_ERROR", "心智圖節點的父節點不存在於同一塊白板", 422, {
          board_id: bid,
          node_id: nid,
          parent_id: pid,
        });
      }
      const seen = new Set<string>([nid]);
      let cur = pid;
      while (cur !== null) {
        if (seen.has(cur)) {
          throw new ApiError("CYCLE_DETECTED", "心智圖節點父子關係存在循環，拒絕寫入", 409, {
            board_id: bid,
            node_id: nid,
          });
        }
        seen.add(cur);
        cur = parentOf.get(cur) ?? null;
      }
    }
  }
}

export class IndexedDbDriver implements StorageDriver {
  // ---- 標籤樹後代尋找（對齊後端 descendant_ids） ----
  private async getDescendantIds(tagId: string): Promise<Set<string>> {
    const allTags = await db.tags.toArray();
    const result = new Set<string>([tagId]);
    let added = true;
    while (added) {
      added = false;
      for (const t of allTags) {
        if (t.parent_id && result.has(t.parent_id) && !result.has(t.id)) {
          result.add(t.id);
          added = true;
        }
      }
    }
    return result;
  }

  private normalizeAxis(axis: string): Tag["axis"] {
    return axis === "domain" ? "location" : (axis as Tag["axis"]);
  }

  private canonicalEndpoints(relationType: RelationType, sourceId: string, targetId: string): [string, string] {
    const symmetricSet = new Set<RelationType>(["類比", "互補", "鄰接", "張力"]);
    if (symmetricSet.has(relationType) && sourceId > targetId) {
      return [targetId, sourceId];
    }
    return [sourceId, targetId];
  }

  private async buildTagDict(tagId: string): Promise<Tag> {
    const t = await db.tags.get(tagId);
    if (!t) throw new ApiError("NOT_FOUND", "標籤不存在", 404, { tag_id: tagId });
    const aliases = (await db.tag_aliases.where("tag_id").equals(tagId).toArray()).map((a) => a.alias);
    return {
      id: t.id,
      name: t.name,
      axis: this.normalizeAxis(t.axis),
      facet: t.facet,
      definition: t.definition || "",
      parent_id: t.parent_id,
      aliases,
    };
  }

  // ---- 卡片 CRUD ----
  async createCard(tag_ids: string[] = [], _activity?: ActivityRequestContext): Promise<CardDetail> {
    const now = utcNow();
    const cid = newId();
    const card: DbCard = {
      id: cid,
      title: "",
      body: "",
      card_type: "untyped",
      curation_status: "inbox",
      sources: [],
      created_at: now,
      updated_at: now,
    };

    await db.transaction("rw", [db.cards, db.card_tags, db.tags], async () => {
      for (const tid of tag_ids) {
        const exists = await db.tags.get(tid);
        if (!exists) throw new ApiError("NOT_FOUND", "標籤不存在", 404, { tag_id: tid });
      }
      await db.cards.add(card);
      for (const tid of tag_ids) {
        await db.card_tags.add({ card_id: cid, tag_id: tid });
      }
    });

    return this.getCard(cid);
  }

  async getCard(id: string): Promise<CardDetail> {
    const c = await db.cards.get(id);
    if (!c) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id: id });

    // 取得關聯標籤
    const cts = await db.card_tags.where("card_id").equals(id).toArray();
    const tags: Tag[] = [];
    for (const ct of cts) {
      const td = await this.buildTagDict(ct.tag_id).catch(() => null);
      if (td) tags.push(td);
    }
    tags.sort((a, b) => a.axis.localeCompare(b.axis) || a.name.localeCompare(b.name));

    // 取得雙向關聯語意連結
    const outgoing = await db.links.where("source_id").equals(id).toArray();
    const incoming = await db.links.where("target_id").equals(id).toArray();
    const links: CardDetail["links"] = [];

    for (const l of outgoing) {
      const other = await db.cards.get(l.target_id);
      if (other) {
        const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type);
        links.push({
          id: other.id,
          title: other.title,
          source_id: id,
          target_id: other.id,
          direction: "outgoing",
          relation_type,
          status: forceHypothesis ? "hypothesis" : (l.status as LinkStatus),
          reason: l.reason,
        });
      }
    }
    for (const l of incoming) {
      const other = await db.cards.get(l.source_id);
      if (other) {
        const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type);
        links.push({
          id: other.id,
          title: other.title,
          source_id: other.id,
          target_id: id,
          direction: "incoming",
          relation_type,
          status: forceHypothesis ? "hypothesis" : (l.status as LinkStatus),
          reason: l.reason,
        });
      }
    }

    // 取得所在白板清單
    const bcs = await db.board_cards.where("card_id").equals(id).toArray();
    const boards: { id: string; name: string }[] = [];
    for (const bc of bcs) {
      const b = await db.boards.get(bc.board_id);
      if (b) boards.push({ id: b.id, name: b.name });
    }

    // 檢查遺失卡片引用
    const refs = getCardRefs(c.body);
    const missingCardIds: string[] = [];
    for (const refId of refs) {
      const exists = await db.cards.get(refId);
      if (!exists) missingCardIds.push(refId);
    }

    const warnings: CardDetail["warnings"] = [];
    if (missingCardIds.length > 0) {
      warnings.push({ code: "MISSING_CARD", ids: missingCardIds });
    }

    return {
      ...c,
      card_type: c.card_type ?? "untyped",
      curation_status: c.curation_status ?? "inbox",
      sources: Array.isArray(c.sources) ? c.sources : [],
      tags,
      links,
      boards,
      warnings,
    };
  }

  async cardTitle(id: string): Promise<{ id: string; title: string }> {
    const c = await db.cards.get(id);
    if (!c) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id: id });
    return { id: c.id, title: c.title };
  }

  async cardTitles(ids: string[]): Promise<{ titles: Record<string, string> }> {
    const map: Record<string, string> = {};
    for (const id of ids) {
      const c = await db.cards.get(id);
      if (c) map[c.id] = c.title;
    }
    return { titles: map };
  }

  // 對齊後端 /cards/titles/all：全部卡片的 id/title，供提及偵測使用（不經 listCards 的 200 筆上限）
  // 原因：toArray() 會把每張卡的內文都讀進記憶體；改讀 [title+id] 索引鍵（keys() 走 key cursor，不載入內文）。
  // @depends-on dexieDb.ts::version(4) 的 [title+id] 索引
  // assumption: 每張卡片的 title 都是字串；title 為 undefined 的記錄不會進索引
  // if broken: 索引筆數與卡片總數不符就丟錯，不回傳少一部分的清單
  async listAllCardTitles(): Promise<{ items: { id: string; title: string }[] }> {
    return db.transaction("r", db.cards, async () => {
      const keys = (await db.cards.orderBy("[title+id]").keys()) as unknown as [string, string][];
      const total = await db.cards.count();
      if (keys.length !== total) {
        throw new Error(`卡片標題索引不完整：索引 ${keys.length} 筆、卡片 ${total} 張（可能有卡片缺少 title）`);
      }
      return { items: keys.map(([title, id]) => ({ id, title })) };
    });
  }

  async patchCard(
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
    _activity?: ActivityRequestContext,
  ): Promise<CardDetail> {
    if (patch.file_path !== undefined && patch.file_path !== null && patch.file_path.trim() !== "") {
      throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境（GitHub Pages）不支援綁定本機實體檔案", 400);
    }

    const c = await db.cards.get(id);
    if (!c) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id: id });
    if (c.updated_at !== expected_updated_at) {
      const current = await this.getCard(id);
      throw new ApiError("STALE_VERSION", "這張卡片已在別處被修改，請重新載入後再儲存", 409, { current });
    }

    const updated: DbCard = {
      ...c,
      title: patch.title !== undefined ? patch.title : c.title,
      body: patch.body !== undefined ? patch.body : c.body,
      card_type: patch.card_type !== undefined ? patch.card_type : c.card_type,
      curation_status: patch.curation_status !== undefined ? patch.curation_status : c.curation_status,
      sources: patch.sources !== undefined ? patch.sources : (c.sources ?? []),
      updated_at: utcNow(),
    };

    await db.cards.put(updated);
    return this.getCard(id);
  }

  async cardImpact(id: string): Promise<CardImpact> {
    const c = await db.cards.get(id);
    if (!c) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id: id });
    const bcs = await db.board_cards.where("card_id").equals(id).toArray();
    const boardNames: string[] = [];
    for (const bc of bcs) {
      const b = await db.boards.get(bc.board_id);
      if (b) boardNames.push(b.name);
    }
    const linkCount = await db.links
      .filter((l) => l.source_id === id || l.target_id === id)
      .count();
    return {
      board_count: boardNames.length,
      board_names: boardNames,
      link_count: linkCount,
    };
  }

  async deleteCard(id: string): Promise<{ deleted: boolean }> {
    const impact = await this.cardImpact(id);
    await db.transaction(
      "rw",
      [
        db.cards,
        db.card_tags,
        db.links,
        db.board_cards,
        db.board_image_links,
        db.card_literature,
        db.daily_stream_cards,
        db.daily_streams,
        db.mind_nodes,
        db.board_sketch_edges,
        db.sync_tombstones,
      ],
      async () => {
        const card = await db.cards.get(id);
        if (card) {
          await db.mind_nodes
            .where("ref_id")
            .equals(id)
            .modify((n) => {
              if (n.type === "card") n.ref_title_snapshot = card.title;
            });
        }
        await db.cards.delete(id);
        await db.card_tags.where("card_id").equals(id).delete();
        await db.links.filter((l) => l.source_id === id || l.target_id === id).delete();
        await db.board_cards.where("card_id").equals(id).delete();
        await db.board_image_links.where("card_id").equals(id).delete();
        await db.card_literature.where("card_id").equals(id).delete();
        await db.board_sketch_edges
          .filter((e) => (e.source_kind === "card" && e.source_id === id) || (e.target_kind === "card" && e.target_id === id))
          .delete();
        await db.daily_stream_cards.where("card_id").equals(id).delete();
        await db.daily_streams.filter((s) => s.converted_card_id === id).modify({ converted_card_id: null });
        await recordTombstone("card", id, card?.title ?? "");
      },
    );
    return { deleted: true, ...impact };
  }

  async listCards(p: {
    q?: string;
    tag_id?: string;
    unclassified?: boolean;
    curation_status?: CurationStatus;
    card_type?: CardType;
    limit?: number;
  }): Promise<{ items: CardSummary[] }> {
    let collection = db.cards.toCollection();

    // 狀態過濾
    if (p.curation_status) {
      collection = db.cards.where("curation_status").equals(p.curation_status);
    }
    let all = await collection.sortBy("updated_at");
    all.reverse();

    if (p.card_type) {
      all = all.filter((c) => c.card_type === p.card_type);
    }

    // 標籤篩選（含子標籤遞迴）
    if (p.tag_id) {
      const descendants = await this.getDescendantIds(p.tag_id);
      const matchingCts = await db.card_tags.filter((ct) => descendants.has(ct.tag_id)).toArray();
      const cardIdSet = new Set(matchingCts.map((ct) => ct.card_id));
      all = all.filter((c) => cardIdSet.has(c.id));
    }

    // 未分類（無 location / domain 標籤）
    if (p.unclassified) {
      const locationTags = await db.tags.filter((t) => t.axis === "location" || (t.axis as string) === "domain").toArray();
      const locTagIdSet = new Set(locationTags.map((t) => t.id));
      const classifiedCts = await db.card_tags.filter((ct) => locTagIdSet.has(ct.tag_id)).toArray();
      const classifiedCardIdSet = new Set(classifiedCts.map((ct) => ct.card_id));
      all = all.filter((c) => !classifiedCardIdSet.has(c.id));
    }

    // 關鍵字檢索（比對標題、內文、標籤名稱或別名）
    const q = p.q?.trim().toLowerCase();
    if (q) {
      const matchingTags = await db.tags.filter((t) => t.name.toLowerCase().includes(q)).toArray();
      const matchingAliases = await db.tag_aliases.filter((a) => a.alias.toLowerCase().includes(q)).toArray();
      const matchTagIdSet = new Set([
        ...matchingTags.map((t) => t.id),
        ...matchingAliases.map((a) => a.tag_id),
      ]);
      const cardIdsWithMatchingTag = new Set(
        (await db.card_tags.filter((ct) => matchTagIdSet.has(ct.tag_id)).toArray()).map((ct) => ct.card_id),
      );

      all = all.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.body.toLowerCase().includes(q) ||
          cardIdsWithMatchingTag.has(c.id),
      );
    }

    const limit = Math.min(200, Math.max(1, p.limit ?? 50));
    const sliced = all.slice(0, limit);

    const items: CardSummary[] = [];
    for (const c of sliced) {
      const cts = await db.card_tags.where("card_id").equals(c.id).toArray();
      const tagItems: NonNullable<CardSummary["tags"]> = [];
      for (const ct of cts) {
        const t = await db.tags.get(ct.tag_id);
        if (t) tagItems.push({ id: t.id, name: t.name, axis: t.axis, facet: t.facet });
      }
      items.push({
        id: c.id,
        title: c.title,
        snippet: makeSnippet(c.body, q),
        card_type: c.card_type,
        curation_status: c.curation_status,
        tags: tagItems,
        updated_at: c.updated_at,
      });
    }

    return { items };
  }

  // ---- 語意連結 ----
  async putLink(
    source_id: string,
    target_id: string,
    opts?: { relation_type?: RelationType; status?: LinkStatus; reason?: string },
  ): Promise<BoardLink & { existed: boolean }> {
    if (source_id === target_id) {
      throw new ApiError("VALIDATION_ERROR", "不能建立指向自己的連結", 422);
    }
    const { relation_type, forceHypothesis } = this.upgradeRelationType(opts?.relation_type ?? "延伸");
    const [sId, tId] = this.canonicalEndpoints(relation_type, source_id, target_id);
    const status = forceHypothesis ? "hypothesis" : (opts?.status ?? "confirmed");
    const reason = opts?.reason ?? "";

    const existing = await db.links
      .filter(
        (l) =>
          l.source_id === sId &&
          l.target_id === tId &&
          this.upgradeRelationType(l.relation_type).relation_type === relation_type,
      )
      .first();

    if (existing) {
      return {
        source_id: sId,
        target_id: tId,
        card_a: sId,
        card_b: tId,
        relation_type,
        status: existing.status as LinkStatus,
        reason: existing.reason,
        existed: true,
      };
    }

    const now = utcNow();
    await db.transaction("rw", [db.links, db.cards, db.sync_tombstones], async () => {
      await db.links.add({ source_id: sId, target_id: tId, relation_type, status, reason });
      await clearTombstone("link", `${sId}|${tId}|${relation_type}`);
      // 同步更新雙端卡片的 updated_at，確保 iPad 依時間戳篩選匯出時能偵測到僅修改語意連結的卡片
      await db.cards.update(sId, { updated_at: now });
      await db.cards.update(tId, { updated_at: now });
    });
    return {
      source_id: sId,
      target_id: tId,
      card_a: sId,
      card_b: tId,
      relation_type,
      status,
      reason,
      existed: false,
    };
  }

  async patchLink(
    source_id: string,
    target_id: string,
    patch: { old_relation_type?: RelationType; relation_type?: RelationType; status?: LinkStatus; reason?: string },
  ): Promise<BoardLink> {
    const { relation_type: oldRel } = this.upgradeRelationType(patch.old_relation_type ?? "延伸");
    const [oldS, oldT] = this.canonicalEndpoints(oldRel, source_id, target_id);
    const match = await db.links
      .filter(
        (l) =>
          ((l.source_id === oldS && l.target_id === oldT) ||
            (l.source_id === source_id && l.target_id === target_id)) &&
          this.upgradeRelationType(l.relation_type).relation_type === oldRel,
      )
      .first();

    if (!match || match.id === undefined) {
      throw new ApiError("NOT_FOUND", "找不到此連結", 404);
    }

    const { relation_type: nextRel } = patch.relation_type
      ? this.upgradeRelationType(patch.relation_type)
      : { relation_type: oldRel };
    const [nextS, nextT] = this.canonicalEndpoints(nextRel, source_id, target_id);
    const nextStatus = patch.status ?? match.status;
    const nextReason = patch.reason !== undefined ? patch.reason : match.reason;

    const now = utcNow();
    await db.transaction("rw", [db.links, db.cards, db.sync_tombstones], async () => {
      await db.links.update(match.id!, {
        source_id: nextS,
        target_id: nextT,
        relation_type: nextRel,
        status: nextStatus,
        reason: nextReason,
      });
      if (nextS !== oldS || nextT !== oldT || nextRel !== oldRel) {
        await recordTombstone("link", `${oldS}|${oldT}|${oldRel}`, oldRel);
      }
      await clearTombstone("link", `${nextS}|${nextT}|${nextRel}`);
      await db.cards.update(nextS, { updated_at: now });
      await db.cards.update(nextT, { updated_at: now });
    });

    return {
      source_id: nextS,
      target_id: nextT,
      card_a: nextS,
      card_b: nextT,
      relation_type: nextRel,
      status: nextStatus as LinkStatus,
      reason: nextReason,
    };
  }

  async deleteLink(source_id: string, target_id: string, relation_type?: RelationType): Promise<{ deleted: boolean }> {
    await db.transaction("rw", [db.links, db.cards, db.sync_tombstones], async () => {
      const targetRel = relation_type ? this.upgradeRelationType(relation_type).relation_type : undefined;
      const targets = await db.links
        .filter((l) => {
          const normRel = this.upgradeRelationType(l.relation_type).relation_type;
          if (targetRel) {
            const [cs, ct] = this.canonicalEndpoints(targetRel, source_id, target_id);
            const [ls, lt] = this.canonicalEndpoints(normRel, l.source_id, l.target_id);
            return normRel === targetRel && ls === cs && lt === ct;
          }
          return (
            (l.source_id === source_id && l.target_id === target_id) ||
            (l.source_id === target_id && l.target_id === source_id)
          );
        })
        .toArray();
      if (targets.length > 0) {
        for (const l of targets) {
          if (l.id !== undefined) await db.links.delete(l.id);
          const normRel = this.upgradeRelationType(l.relation_type).relation_type;
          const [ls, lt] = this.canonicalEndpoints(normRel, l.source_id, l.target_id);
          await recordTombstone("link", `${ls}|${lt}|${normRel}`, normRel);
        }
        const now = utcNow();
        await db.cards.update(source_id, { updated_at: now });
        await db.cards.update(target_id, { updated_at: now });
      }
    });
    return { deleted: true };
  }

  // ---- 標籤 CRUD ----
  async listTags(): Promise<TagsResponse> {
    const rawTags = await db.tags.toArray();
    const tags: Tag[] = [];
    for (const t of rawTags) {
      tags.push(await this.buildTagDict(t.id));
    }
    tags.sort((a, b) => a.axis.localeCompare(b.axis) || a.name.localeCompare(b.name));

    // 計算未歸檔卡片數
    const locTags = tags.filter((t) => t.axis === "location" || (t.axis as string) === "domain");
    const locTagIdSet = new Set(locTags.map((t) => t.id));
    const classifiedCts = await db.card_tags.filter((ct) => locTagIdSet.has(ct.tag_id)).toArray();
    const classifiedCardIdSet = new Set(classifiedCts.map((ct) => ct.card_id));
    const totalCards = await db.cards.count();
    const unclassified_count = totalCards - classifiedCardIdSet.size;
    const inbox_count = await db.cards.where("curation_status").equals("inbox").count();

    return { tags, unclassified_count, inbox_count };
  }

  async createTag(
    name: string,
    axis: Tag["axis"],
    parent_id: string | null,
    extra?: { facet?: string | null; definition?: string },
  ): Promise<Tag> {
    const tid = newId();
    const cleanName = name.trim();
    const normAxis = this.normalizeAxis(axis);
    const conflict = await db.tags
      .filter(
        (t) =>
          this.normalizeAxis(t.axis) === normAxis &&
          t.parent_id === parent_id &&
          t.name.toLowerCase() === cleanName.toLowerCase(),
      )
      .first();
    if (conflict) {
      throw new ApiError("NAME_CONFLICT", `同一層已有名為「${cleanName}」的標籤`, 409, { names: [cleanName] });
    }

    await db.tags.add({
      id: tid,
      name: cleanName,
      axis: normAxis,
      facet: extra?.facet ?? null,
      definition: extra?.definition?.trim() ?? "",
      parent_id,
    });
    return this.buildTagDict(tid);
  }

  async patchTag(
    id: string,
    patch: { name?: string; facet?: string | null; definition?: string; parent_id?: string | null },
  ): Promise<Tag> {
    const t = await db.tags.get(id);
    if (!t) throw new ApiError("NOT_FOUND", "標籤不存在", 404, { tag_id: id });

    const newName = patch.name !== undefined ? patch.name.trim() : t.name;
    const newParent = patch.parent_id !== undefined ? patch.parent_id : t.parent_id;

    if (newParent !== t.parent_id && newParent !== null) {
      const descendants = await this.getDescendantIds(id);
      if (descendants.has(newParent)) {
        throw new ApiError("CYCLE_DETECTED", "不能把標籤移到它自己或它的後代底下", 409);
      }
    }

    await db.tags.update(id, {
      name: newName,
      facet: patch.facet !== undefined ? patch.facet : t.facet,
      definition: patch.definition !== undefined ? patch.definition.trim() : t.definition,
      parent_id: newParent,
    });

    return this.buildTagDict(id);
  }

  async addTagAlias(tag_id: string, alias: string): Promise<Tag> {
    const t = await db.tags.get(tag_id);
    if (!t) throw new ApiError("NOT_FOUND", "標籤不存在", 404, { tag_id });
    const clean = alias.trim();
    if (clean.toLowerCase() === t.name.toLowerCase()) {
      throw new ApiError("NAME_CONFLICT", "別名不能與標籤本身的正式名稱相同", 409, { names: [clean] });
    }
    const exists = await db.tag_aliases.filter((a) => a.alias.toLowerCase() === clean.toLowerCase()).first();
    if (exists) {
      throw new ApiError("NAME_CONFLICT", `別名「${clean}」已被使用`, 409, { names: [clean] });
    }
    await db.tag_aliases.add({ tag_id, alias: clean });
    return this.buildTagDict(tag_id);
  }

  async removeTagAlias(tag_id: string, alias: string): Promise<Tag> {
    await db.tag_aliases
      .filter((a) => a.tag_id === tag_id && a.alias.toLowerCase() === alias.trim().toLowerCase())
      .delete();
    return this.buildTagDict(tag_id);
  }

  async resolveTag(query: string, axis?: Tag["axis"]): Promise<TagResolveResponse> {
    const q = query.trim().toLowerCase();
    const allTags = await db.tags.toArray();
    const filteredTags = axis ? allTags.filter((t) => t.axis === axis) : allTags;

    const exactMatch = filteredTags.filter((t) => t.name.toLowerCase() === q);
    if (exactMatch.length === 1) {
      return { status: "exact_tag", tag: await this.buildTagDict(exactMatch[0].id), candidates: [] };
    }
    if (exactMatch.length > 1) {
      const candidates: Tag[] = [];
      for (const t of exactMatch) candidates.push(await this.buildTagDict(t.id));
      return { status: "ambiguous", tag: null, candidates };
    }

    const aliasMatches = await db.tag_aliases.filter((a) => a.alias.toLowerCase() === q).toArray();
    if (aliasMatches.length === 1) {
      return {
        status: "exact_alias",
        matched_alias: aliasMatches[0].alias,
        tag: await this.buildTagDict(aliasMatches[0].tag_id),
        candidates: [],
      };
    }

    const simTags = filteredTags.filter((t) => t.name.toLowerCase().includes(q));
    if (simTags.length > 0) {
      const candidates: Tag[] = [];
      for (const t of simTags.slice(0, 10)) candidates.push(await this.buildTagDict(t.id));
      return { status: "similar", tag: null, candidates };
    }

    return { status: "not_found", tag: null, candidates: [] };
  }

  async mergeTag(source_id: string, target_id: string): Promise<Tag> {
    if (source_id === target_id) throw new ApiError("VALIDATION_ERROR", "不能將標籤合併到自己", 422);
    const source = await db.tags.get(source_id);
    const target = await db.tags.get(target_id);
    if (!source || !target) throw new ApiError("NOT_FOUND", "標籤不存在", 404);

    await db.transaction("rw", [db.tags, db.card_tags, db.tag_aliases, db.sync_tombstones], async () => {
      // 轉移子標籤
      await db.tags.where("parent_id").equals(source_id).modify({ parent_id: target_id });
      // 轉移卡片歸屬
      const sourceCts = await db.card_tags.where("tag_id").equals(source_id).toArray();
      for (const ct of sourceCts) {
        const hasTarget = await db.card_tags.where({ card_id: ct.card_id, tag_id: target_id }).first();
        if (!hasTarget) {
          await db.card_tags.add({ card_id: ct.card_id, tag_id: target_id });
          await clearTombstone("card_tag", `${ct.card_id}|${target_id}`);
        }
      }
      await db.card_tags.where("tag_id").equals(source_id).delete();
      // 別名保留
      await db.tag_aliases.where("tag_id").equals(source_id).modify({ tag_id: target_id });
      if (source.name.toLowerCase() !== target.name.toLowerCase()) {
        await db.tag_aliases.add({ tag_id: target_id, alias: source.name });
      }
      await db.tags.delete(source_id);
      await recordTombstone("tag", source_id, source.name);
    });

    return this.buildTagDict(target_id);
  }

  async deletePreview(id: string): Promise<DeletePreview> {
    const t = await db.tags.get(id);
    if (!t) throw new ApiError("NOT_FOUND", "標籤不存在", 404, { tag_id: id });
    const children = await db.tags.where("parent_id").equals(id).toArray();
    const card_count = await db.card_tags.where("tag_id").equals(id).count();
    let new_parent: { id: string; name: string } | null = null;
    if (t.parent_id) {
      const p = await db.tags.get(t.parent_id);
      if (p) new_parent = { id: p.id, name: p.name };
    }
    return {
      child_count: children.length,
      card_count,
      new_parent,
      conflicts: [],
    };
  }

  async deleteTag(id: string): Promise<{ deleted: boolean }> {
    const t = await db.tags.get(id);
    if (!t) throw new ApiError("NOT_FOUND", "標籤不存在", 404, { tag_id: id });

    await db.transaction("rw", [db.tags, db.card_tags, db.tag_aliases, db.sync_tombstones], async () => {
      // 子節點上移
      await db.tags.where("parent_id").equals(id).modify({ parent_id: t.parent_id });
      // 若有父節點，卡片改歸屬到父節點
      if (t.parent_id) {
        const cts = await db.card_tags.where("tag_id").equals(id).toArray();
        for (const ct of cts) {
          const hasParent = await db.card_tags.where({ card_id: ct.card_id, tag_id: t.parent_id }).first();
          if (!hasParent) {
            await db.card_tags.add({ card_id: ct.card_id, tag_id: t.parent_id });
            await clearTombstone("card_tag", `${ct.card_id}|${t.parent_id}`);
          }
        }
      }
      await db.card_tags.where("tag_id").equals(id).delete();
      await db.tag_aliases.where("tag_id").equals(id).delete();
      await db.tags.delete(id);
      await recordTombstone("tag", id, t.name);
    });
    return { deleted: true };
  }

  async assignTag(card_id: string, tag_id: string): Promise<{ existed: boolean }> {
    let existed = false;
    await db.transaction("rw", [db.card_tags, db.cards, db.sync_tombstones], async () => {
      const exists = await db.card_tags.where({ card_id, tag_id }).first();
      if (exists) {
        existed = true;
      } else {
        await db.card_tags.add({ card_id, tag_id });
        await db.cards.update(card_id, { updated_at: utcNow() });
      }
      await clearTombstone("card_tag", `${card_id}|${tag_id}`);
    });
    return { existed };
  }

  async unassignTag(card_id: string, tag_id: string): Promise<{ removed: boolean }> {
    await db.transaction("rw", [db.card_tags, db.cards, db.tags, db.sync_tombstones], async () => {
      const cnt = await db.card_tags.where({ card_id, tag_id }).delete();
      if (cnt === 0) throw new ApiError("NOT_FOUND", "這張卡片沒有這個標籤", 404);
      const [c, t] = await Promise.all([db.cards.get(card_id), db.tags.get(tag_id)]);
      const label = `${c?.title || card_id.slice(0, 8)} / ${t?.name || tag_id.slice(0, 8)}`;
      await recordTombstone("card_tag", `${card_id}|${tag_id}`, label);
      await db.cards.update(card_id, { updated_at: utcNow() });
    });
    return { removed: true };
  }

  // ---- 白板與問題白板（對齊後端 boards.py） ----
  private async assertWritableBoard(
    board_id: string,
    archivedMsg = "這塊問題已封存，只能查看；要再使用請先永久刪除",
  ): Promise<DbBoard> {
    const b = await db.boards.get(board_id);
    if (!b) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
    if (b.question?.archived_at) {
      throw new ApiError("INVALID_STATE", archivedMsg, 409, { board_id });
    }
    return b;
  }

  private async computeBoardContents(board_id: string): Promise<BoardContents> {
    const [cards, literatures, notes, groups, images, mind_nodes, sketch_nodes, sketch_edges] = await Promise.all([
      db.board_cards.where("board_id").equals(board_id).count(),
      db.board_literatures.where("board_id").equals(board_id).count(),
      db.board_notes.where("board_id").equals(board_id).count(),
      db.board_groups.where("board_id").equals(board_id).count(),
      db.board_images.where("board_id").equals(board_id).count(),
      db.mind_nodes.where("board_id").equals(board_id).count(),
      db.board_sketch_nodes.where("board_id").equals(board_id).count(),
      db.board_sketch_edges.where("board_id").equals(board_id).count(),
    ]);
    return { cards, literatures, notes, groups, images, mind_nodes, sketch_nodes, sketch_edges };
  }

  private async buildQuestionNodes(allBoards: ReadonlyArray<DbBoard>, parentId: string): Promise<BoardQuestionNode[]> {
    const direct = allBoards
      .filter((b) => b.question && b.question.parent_board_id === parentId && !b.question.archived_at)
      .sort((a, b) => a.question!.created_at.localeCompare(b.question!.created_at) || a.id.localeCompare(b.id));
    const nodes: BoardQuestionNode[] = [];
    for (const b of direct) {
      const q = b.question!;
      const [child_count, card_count, literature_count, note_count] = await Promise.all([
        Promise.resolve(
          allBoards.filter((c) => c.question && c.question.parent_board_id === b.id && !c.question.archived_at).length,
        ),
        db.board_cards.where("board_id").equals(b.id).count(),
        db.board_literatures.where("board_id").equals(b.id).count(),
        db.board_notes.where("board_id").equals(b.id).count(),
      ]);
      nodes.push({
        board_id: b.id,
        name: b.name,
        kind: q.kind,
        status: q.status,
        reason: q.reason ?? "",
        x: q.x,
        y: q.y,
        w: q.w,
        h: q.h,
        child_count,
        card_count,
        literature_count,
        note_count,
        item_count: card_count + literature_count + note_count,
      });
    }
    return nodes;
  }

  async listBoards(): Promise<{ boards: BoardSummary[] }> {
    const rawBoards = await db.boards.toArray();
    const boards: BoardSummary[] = [];
    for (const b of rawBoards) {
      const card_count = await db.board_cards.where("board_id").equals(b.id).count();
      const sketch_node_count = await db.board_sketch_nodes.where("board_id").equals(b.id).count();
      const sketch_edge_count = await db.board_sketch_edges.where("board_id").equals(b.id).count();
      boards.push({
        id: b.id,
        name: b.name,
        kind: b.kind ?? "board",
        mindmap_title: b.mindmap_title ?? "",
        card_count,
        sketch_node_count,
        sketch_edge_count,
        question: b.question ?? null,
      });
    }
    return { boards };
  }

  async createBoard(name: string, kind: BoardKind = "board"): Promise<BoardSummary> {
    const id = newId();
    const now = utcNow();
    await db.boards.add({ id, name: name.trim(), kind, mindmap_title: "", created_at: now, updated_at: now });
    return { id, name: name.trim(), kind, mindmap_title: "", card_count: 0, sketch_node_count: 0, sketch_edge_count: 0 };
  }

  async renameBoard(id: string, name: string): Promise<{ id: string; name: string }> {
    const b = await db.boards.get(id);
    if (!b) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: id });
    await db.boards.update(id, { name: name.trim(), updated_at: utcNow() });
    return { id, name: name.trim() };
  }

  async deleteBoard(
    id: string,
    opts?: { children?: BoardChildrenMode; keep_record?: boolean; reason?: string },
  ): Promise<{ deleted: boolean; deleted_count?: number; archived_count?: number; promoted_count?: number }> {
    const children: BoardChildrenMode = opts?.children ?? "block";
    if (children !== "block" && children !== "subtree" && children !== "promote") {
      throw new ApiError("VALIDATION_ERROR", `無效的子問題處理模式：${String(children)}`, 422);
    }
    const keepRecord = opts?.keep_record ?? false;
    const reason = (opts?.reason ?? "").trim();
    if (reason.length > 500) {
      throw new ApiError("VALIDATION_ERROR", "封存原因不可超過 500 字", 422);
    }

    let deletedCount = 0;
    let archivedCount = 0;
    let promotedCount = 0;

    await db.transaction(
      "rw",
      [
        db.boards,
        db.board_cards,
        db.board_groups,
        db.board_notes,
        db.board_images,
        db.board_image_links,
        db.board_literatures,
        db.board_sketch_nodes,
        db.board_sketch_edges,
        db.mind_nodes,
        db.question_relations,
        db.sync_tombstones,
      ],
      async () => {
        const allBoards = await db.boards.toArray();
        const boardsById = new Map(allBoards.map((b) => [b.id, b]));
        const target = boardsById.get(id);
        if (!target) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: id });

        const q = target.question ?? null;
        const isArchived = q !== null && q.archived_at !== null;
        const desc = computeQuestionDescendants(allBoards, id);
        const direct = desc.filter((d) => d.depth === 1);

        if (desc.length > 0 && children === "block") {
          throw new ApiError(
            "IN_USE",
            `這塊白板底下還有 ${desc.length} 個問題白板，請先處理它們`,
            409,
            { children: direct.map((d) => ({ id: d.id, name: d.name })), descendant_count: desc.length },
          );
        }
        if (children === "promote") {
          if (q === null) {
            throw new ApiError("VALIDATION_ERROR", "一般白板沒有上一層，無法把子問題提升一級", 422);
          }
          if (isArchived) {
            throw new ApiError("INVALID_STATE", "已封存的問題不能提升子問題", 409, { board_id: id });
          }
          if (direct.length === 0) {
            throw new ApiError("VALIDATION_ERROR", "沒有子問題可以提升", 422);
          }
        }
        if (keepRecord) {
          if (isArchived) {
            throw new ApiError("INVALID_STATE", "這個問題已經封存，只能永久刪除", 409, { board_id: id });
          }
          if (q === null && !(children === "subtree" && desc.length > 0)) {
            throw new ApiError("VALIDATION_ERROR", "這次刪除沒有任何問題白板，沒有紀錄可保留", 422);
          }
        } else if (reason) {
          throw new ApiError("VALIDATION_ERROR", "沒有保留紀錄時不需要填刪除原因", 422);
        }

        const now = utcNow();
        const parentId = q ? q.parent_board_id : null;
        const subtreeIds = children === "subtree" ? desc.map((d) => d.id) : [];

        if (children === "promote" && q !== null) {
          const kids = allBoards
            .filter((b) => b.question?.parent_board_id === id)
            .sort((a, b) => a.question!.created_at.localeCompare(b.question!.created_at) || a.id.localeCompare(b.id));
          let nextX = q.x;
          for (const kid of kids) {
            const kq = kid.question!;
            await db.boards.update(kid.id, {
              question: { ...kq, parent_board_id: parentId, x: nextX, y: q.y },
              updated_at: now,
            });
            nextX += kq.w + QUESTION_PROMOTE_GAP;
            promotedCount++;
          }
        }

        let archivedIds: string[] = [];
        let deleteIds: string[];
        if (keepRecord) {
          const roots = q !== null ? [id] : direct.map((d) => d.id);
          archivedIds = [...(q !== null ? [id] : []), ...subtreeIds];
          // 路徑快照必須在清空母白板連結之前取得
          const paths = new Map<string, string>();
          for (const rid of roots) {
            paths.set(rid, computeQuestionPathNames(boardsById, rid));
          }
          const rootSet = new Set(roots);
          for (const aid of archivedIds) {
            const ab = boardsById.get(aid);
            if (!ab?.question) continue;
            await db.boards.update(aid, {
              question: {
                ...ab.question,
                archived_at: now,
                ...(rootSet.has(aid)
                  ? { parent_board_id: null, archive_reason: reason, archive_path: paths.get(aid)! }
                  : {}),
              },
              updated_at: now,
            });
          }
          deleteIds = q !== null ? [] : [id];
        } else {
          deleteIds = [id, ...subtreeIds];
        }
        archivedCount = archivedIds.length;
        deletedCount = deleteIds.length;

        if (deleteIds.length > 0) {
          const deleteIdSet = new Set(deleteIds);
          const delMindIds = new Set<string>();
          for (const did of deleteIds) {
            const bname = boardsById.get(did)?.name ?? "";
            await db.mind_nodes
              .where("ref_id")
              .equals(did)
              .modify((n) => {
                if (n.type === "board") n.ref_title_snapshot = bname;
              });
            const mns = await db.mind_nodes.where("board_id").equals(did).toArray();
            for (const mn of mns) delMindIds.add(mn.id);
          }
          if (delMindIds.size > 0) {
            await db.mind_nodes
              .filter((n) => n.parent_id !== null && delMindIds.has(n.parent_id) && !deleteIdSet.has(n.board_id))
              .modify((n) => {
                n.parent_id = null;
              });
          }
          for (const did of deleteIds) {
            await db.board_cards.where("board_id").equals(did).delete();
            await db.board_groups.where("board_id").equals(did).delete();
            await db.board_notes.where("board_id").equals(did).delete();
            const boardImgs = await db.board_images.where("board_id").equals(did).toArray();
            if (boardImgs.length > 0) {
              await db.board_image_links.where("image_id").anyOf(boardImgs.map((im) => im.id)).delete();
            }
            await db.board_images.where("board_id").equals(did).delete();
            await db.board_literatures.where("board_id").equals(did).delete();
            await db.board_sketch_nodes.where("board_id").equals(did).delete();
            await db.board_sketch_edges.where("board_id").equals(did).delete();
            await db.mind_nodes.where("board_id").equals(did).delete();
          }
          await db.question_relations
            .filter((r) => deleteIdSet.has(r.board_a) || deleteIdSet.has(r.board_b))
            .delete();
          await db.boards.bulkDelete(deleteIds);
          for (const did of deleteIds) {
            await recordTombstone("board", did, boardsById.get(did)?.name ?? "", now);
          }
        }
        if (parentId !== null) {
          await db.boards.update(parentId, { updated_at: now });
        }
      },
    );
    return {
      deleted: true,
      deleted_count: deletedCount,
      archived_count: archivedCount,
      promoted_count: promotedCount,
    };
  }

  async boardDeletePreview(id: string): Promise<BoardDeletePreview> {
    const allBoards = await db.boards.toArray();
    const board = allBoards.find((b) => b.id === id);
    if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: id });
    const q = board.question ?? null;
    const desc = computeQuestionDescendants(allBoards, id);
    const contents = await this.computeBoardContents(id);
    const descendants: BoardDeletePreview["descendants"] = [];
    for (const d of desc) {
      descendants.push({
        ...d,
        contents: await this.computeBoardContents(d.id),
      });
    }
    return {
      id,
      name: board.name,
      is_question: q !== null,
      archived: q !== null && q.archived_at !== null,
      contents,
      descendants,
    };
  }

  async createBoardQuestion(
    parent_board_id: string,
    body: { name: string; kind?: BoardQuestion["kind"]; reason?: string; x: number; y: number; w?: number; h?: number },
  ): Promise<BoardSummary> {
    const name = body.name.trim();
    if (!name) throw new ApiError("VALIDATION_ERROR", "問題名稱不可為空", 422);
    const kind = body.kind ?? "question";
    const reason = body.reason ?? "";
    const w = body.w ?? QUESTION_DEFAULT_W;
    const h = body.h ?? QUESTION_DEFAULT_H;
    const qid = newId();
    const now = utcNow();
    const question: BoardQuestion = {
      parent_board_id,
      kind,
      status: "open",
      reason,
      x: body.x,
      y: body.y,
      w,
      h,
      archived_at: null,
      archive_reason: "",
      archive_path: "",
      created_at: now,
    };
    validateBoardQuestionFields({ board_id: qid, ...question });
    await db.transaction("rw", [db.boards], async () => {
      await this.assertWritableBoard(parent_board_id, "已封存的問題不能再拆出新問題");
      await db.boards.add({
        id: qid,
        name,
        kind: "board",
        mindmap_title: "",
        created_at: now,
        updated_at: now,
        question,
      });
      await db.boards.update(parent_board_id, { updated_at: now });
    });
    return { id: qid, name, card_count: 0, question };
  }

  async patchBoardQuestion(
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
  ): Promise<BoardQuestion> {
    let next!: BoardQuestion;
    await db.transaction("rw", [db.boards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      const cur = board.question ?? null;
      if (!cur) throw new ApiError("NOT_FOUND", "這塊白板不是問題白板", 404, { board_id });
      if (cur.archived_at !== null) {
        throw new ApiError("INVALID_STATE", "已封存的問題不能修改", 409, { board_id });
      }
      next = {
        ...cur,
        kind: patch.kind !== undefined ? patch.kind : cur.kind,
        status: patch.status !== undefined ? patch.status : cur.status,
        reason: patch.reason !== undefined ? patch.reason : cur.reason,
        x: patch.x !== undefined ? patch.x : cur.x,
        y: patch.y !== undefined ? patch.y : cur.y,
        w: patch.w !== undefined ? patch.w : cur.w,
        h: patch.h !== undefined ? patch.h : cur.h,
      };
      validateBoardQuestionFields({ board_id, ...next });
      const now = utcNow();
      await db.boards.update(board_id, { question: next, updated_at: now });
      if (next.parent_board_id !== null) {
        await db.boards.update(next.parent_board_id, { updated_at: now });
      }
    });
    return next;
  }

  async listArchivedQuestions(): Promise<{ questions: ArchivedQuestion[] }> {
    const allBoards = await db.boards.toArray();
    const roots = allBoards
      .filter((b) => b.question && b.question.archived_at !== null && b.question.parent_board_id === null)
      .sort((a, b) => b.question!.archived_at!.localeCompare(a.question!.archived_at!) || a.id.localeCompare(b.id));
    const questions: ArchivedQuestion[] = [];
    for (const r of roots) {
      questions.push({
        id: r.id,
        name: r.name,
        question: r.question!,
        contents: await this.computeBoardContents(r.id),
        descendant_count: computeQuestionDescendants(allBoards, r.id).length,
      });
    }
    return { questions };
  }

  async boardQuestionPage(id: string): Promise<QuestionPage> {
    const allBoards = await db.boards.toArray();
    const boardsById = new Map(allBoards.map((b) => [b.id, b]));
    const board = boardsById.get(id);
    if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: id });
    const path = computeQuestionAncestors(boardsById, id);
    const children = await this.buildQuestionNodes(allBoards, id);
    const contents = await this.computeBoardContents(id);
    const itemCount = contents.cards + contents.literatures + contents.notes;
    const q = board.question ?? null;
    const self: QuestionPageSelf = q
      ? {
          board_id: board.id,
          name: board.name,
          kind: q.kind,
          status: q.status,
          reason: q.reason ?? "",
          x: q.x,
          y: q.y,
          w: q.w,
          h: q.h,
          child_count: children.length,
          card_count: contents.cards,
          literature_count: contents.literatures,
          note_count: contents.notes,
          item_count: itemCount,
        }
      : {
          board_id: board.id,
          name: board.name,
          kind: null,
          status: null,
          reason: null,
          x: null,
          y: null,
          w: null,
          h: null,
          child_count: children.length,
          card_count: contents.cards,
          literature_count: contents.literatures,
          note_count: contents.notes,
          item_count: itemCount,
        };
    return {
      self,
      children,
      path,
      archived: q !== null && q.archived_at !== null,
    };
  }

  async moveBoardQuestion(
    board_id: string,
    new_parent_board_id: string | null,
  ): Promise<{ moved: boolean; board_id: string; parent_board_id: string | null; x: number | null; y: number | null }> {
    return await db.transaction("rw", [db.boards], async () => {
      const src = await this.assertWritableBoard(board_id, "已封存的問題不能移動");
      const row = src.question ?? null;
      const now = utcNow();

      if (new_parent_board_id === null) {
        if (row === null) {
          return { moved: false, board_id, parent_board_id: null, x: null, y: null };
        }
        const oldParentId = row.parent_board_id;
        await db.boards.update(board_id, { question: null, updated_at: now });
        if (oldParentId !== null) {
          await db.boards.update(oldParentId, { updated_at: now });
        }
        return { moved: true, board_id, parent_board_id: null, x: null, y: null };
      }

      await this.assertWritableBoard(new_parent_board_id, "不能移到已封存的問題底下");
      const allBoards = await db.boards.toArray();
      assertNoQuestionCycleOnMove(allBoards, board_id, new_parent_board_id);

      const oldParentId = row?.parent_board_id ?? null;
      if (oldParentId === new_parent_board_id && row !== null) {
        return { moved: false, board_id, parent_board_id: new_parent_board_id, x: row.x, y: row.y };
      }

      const siblings = allBoards
        .filter((b) => b.question && b.question.parent_board_id === new_parent_board_id && !b.question.archived_at)
        .sort(
          (a, b) =>
            b.question!.x + b.question!.w - (a.question!.x + a.question!.w) ||
            a.question!.created_at.localeCompare(b.question!.created_at) ||
            a.id.localeCompare(b.id),
        );
      const last = siblings[0]?.question;
      const x = last ? last.x + last.w + QUESTION_NEW_GAP : QUESTION_FIRST_POS;
      const y = last ? last.y : QUESTION_FIRST_POS;

      const nextQuestion: BoardQuestion = row
        ? { ...row, parent_board_id: new_parent_board_id, x, y }
        : {
            parent_board_id: new_parent_board_id,
            kind: "question",
            status: "open",
            reason: "",
            x,
            y,
            w: QUESTION_DEFAULT_W,
            h: QUESTION_DEFAULT_H,
            archived_at: null,
            archive_reason: "",
            archive_path: "",
            created_at: now,
          };
      await db.boards.update(board_id, { question: nextQuestion, updated_at: now });
      if (oldParentId !== null) await db.boards.update(oldParentId, { updated_at: now });
      if (new_parent_board_id !== oldParentId) await db.boards.update(new_parent_board_id, { updated_at: now });
      return { moved: true, board_id, parent_board_id: new_parent_board_id, x, y };
    });
  }

  private async putQuestionRelationInTx(
    sourceBoardId: string,
    targetBoardId: string,
    relationType: QuestionRelationType,
  ): Promise<{ id: string; existed: boolean }> {
    const [a, b] = normalizeQuestionRelationEndpoints(sourceBoardId, targetBoardId, relationType);
    for (const bid of [a, b]) {
      await this.assertWritableBoard(bid, "已封存的問題不能建立新的關聯");
    }
    const existing = await db.question_relations
      .where("board_a")
      .equals(a)
      .filter((r) => r.board_b === b && r.relation_type === relationType)
      .first();
    if (existing) return { id: existing.id, existed: true };
    const id = newId();
    await db.question_relations.add({
      id,
      board_a: a,
      board_b: b,
      relation_type: relationType,
      created_at: utcNow(),
    });
    return { id, existed: false };
  }

  async listQuestionRelations(board_id: string): Promise<{ relations: QuestionRelation[] }> {
    const board = await db.boards.get(board_id);
    if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
    const allBoards = await db.boards.toArray();
    const boardsById = new Map(allBoards.map((b) => [b.id, b]));
    const rows = (await db.question_relations.toArray())
      .filter((r) => r.board_a === board_id || r.board_b === board_id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const relations: QuestionRelation[] = [];
    for (const r of rows) {
      const otherId = r.board_a === board_id ? r.board_b : r.board_a;
      const other = boardsById.get(otherId);
      if (!other) continue;
      relations.push({
        id: r.id,
        other_board_id: otherId,
        other_name: other.name,
        relation_type: r.relation_type,
        direction: QUESTION_DIRECTED_RELATIONS.has(r.relation_type)
          ? r.board_a === board_id
            ? "outgoing"
            : "incoming"
          : "symmetric",
        archived: Boolean(other.question?.archived_at),
      });
    }
    return { relations };
  }

  async createQuestionRelation(body: {
    source_board_id: string;
    target_board_id: string;
    relation_type: QuestionRelationType;
  }): Promise<{ id: string; existed: boolean }> {
    return await db.transaction("rw", [db.boards, db.question_relations], async () => {
      return await this.putQuestionRelationInTx(body.source_board_id, body.target_board_id, body.relation_type);
    });
  }

  async deleteQuestionRelation(id: string): Promise<{ deleted: boolean }> {
    return await db.transaction("rw", [db.question_relations], async () => {
      const row = await db.question_relations.get(id);
      if (!row) throw new ApiError("NOT_FOUND", "這筆關聯不存在", 404, { relation_id: id });
      await db.question_relations.delete(id);
      return { deleted: true };
    });
  }

  async listAllQuestionRelations(): Promise<{ relations: QuestionRelationEdge[] }> {
    const rows = (await db.question_relations.toArray()).sort(
      (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    return {
      relations: rows.map((r) => ({
        id: r.id,
        board_a: r.board_a,
        board_b: r.board_b,
        relation_type: r.relation_type,
      })),
    };
  }

  async createQuestionRelationsBatch(body: {
    source_board_id: string;
    target_board_ids: string[];
    relation_type: QuestionRelationType;
  }): Promise<{ results: { target_board_id: string; id: string; existed: boolean }[] }> {
    const targets = Array.from(new Set(body.target_board_ids));
    if (targets.length < 1 || targets.length > 100) {
      throw new ApiError("VALIDATION_ERROR", "批次建立關聯的目標數量須介於 1 到 100 筆之間", 422);
    }
    return await db.transaction("rw", [db.boards, db.question_relations], async () => {
      for (const tid of targets) {
        const [a, b] = normalizeQuestionRelationEndpoints(body.source_board_id, tid, body.relation_type);
        for (const bid of [a, b]) {
          await this.assertWritableBoard(bid, "已封存的問題不能建立新的關聯");
        }
      }
      const results: { target_board_id: string; id: string; existed: boolean }[] = [];
      for (const tid of targets) {
        const res = await this.putQuestionRelationInTx(body.source_board_id, tid, body.relation_type);
        results.push({ target_board_id: tid, id: res.id, existed: res.existed });
      }
      return { results };
    });
  }

  async getBoard(id: string): Promise<BoardData> {
    const allBoards = await db.boards.toArray();
    const b = allBoards.find((x) => x.id === id);
    if (!b) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: id });
    const questions = await this.buildQuestionNodes(allBoards, id);
    const bcs = await db.board_cards.where("board_id").equals(id).toArray();
    const cards: BoardCard[] = [];
    const cardIdSet = new Set<string>();

    for (const bc of bcs) {
      const c = await db.cards.get(bc.card_id);
      if (c) {
        cardIdSet.add(c.id);
        cards.push({
          card_id: c.id,
          x: bc.x,
          y: bc.y,
          w: bc.w,
          h: bc.h,
          z: bc.z,
          title: c.title,
          body: c.body,
          updated_at: c.updated_at,
        });
      }
    }

    const rawLinks = await db.links.toArray();
    const links: BoardLink[] = rawLinks
      .filter((l) => cardIdSet.has(l.source_id) && cardIdSet.has(l.target_id))
      .map((l) => {
        const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type);
        const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
        return {
          source_id: sId,
          target_id: tId,
          card_a: sId,
          card_b: tId,
          relation_type,
          status: forceHypothesis ? "hypothesis" : (l.status as LinkStatus),
          reason: l.reason,
        };
      });

    const groups = await db.board_groups.where("board_id").equals(id).toArray();
    const notes = await db.board_notes.where("board_id").equals(id).toArray();
    const images = (await db.board_images.where("board_id").equals(id).toArray()).sort(
      (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    const imageIds = images.map((im) => im.id);
    const image_links: BoardImageLink[] =
      imageIds.length > 0
        ? (await db.board_image_links.where("image_id").anyOf(imageIds).toArray())
            .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.image_id.localeCompare(b.image_id))
            .map((l) => ({ image_id: l.image_id, card_id: l.card_id }))
        : [];
    const blRows = await db.board_literatures.where("board_id").equals(id).toArray();
    const literatures: BoardLiterature[] = [];
    for (const bl of blRows) {
      const lit = await db.literature.get(bl.literature_id);
      if (!lit) continue;
      literatures.push({
        literature_id: bl.literature_id,
        x: bl.x,
        y: bl.y,
        w: bl.w,
        h: bl.h,
        z: bl.z,
        title: lit.title,
        author: lit.author,
        snippet: lit.body.slice(0, 300),
        updated_at: lit.updated_at,
      });
    }
    const sketch_nodes = await db.board_sketch_nodes.where("board_id").equals(id).toArray();
    const sketch_edges = await db.board_sketch_edges.where("board_id").equals(id).toArray();
    return {
      id: b.id,
      name: b.name,
      kind: b.kind ?? "board",
      mindmap_title: b.mindmap_title ?? "",
      question: b.question ?? null,
      questions,
      cards,
      links,
      groups,
      notes,
      images,
      image_links,
      literatures,
      sketch_nodes,
      sketch_edges,
    };
  }

  async addToBoard(board_id: string, card_id: string, x = 100, y = 100): Promise<Omit<BoardCard, "title" | "body" | "updated_at">> {
    const row: DbBoardCard = { board_id, card_id, x, y, w: 280, h: null, z: 0 };
    await db.transaction("rw", [db.boards, db.board_cards, db.cards, db.sync_tombstones], async () => {
      await this.assertWritableBoard(board_id);
      const c = await db.cards.get(card_id);
      if (!c) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id });
      const exists = await db.board_cards.where({ board_id, card_id }).first();
      if (exists) {
        throw new ApiError("CARD_ALREADY_ON_BOARD", "這張卡片已經在這塊白板上", 409, { card_id });
      }
      await db.board_cards.add(row);
      await db.cards.update(card_id, { updated_at: utcNow() });
      await clearTombstone("board_card", `${board_id}|${card_id}`);
    });
    return { card_id, x, y, w: 280, h: null, z: 0 };
  }

  async patchBoardCards(board_id: string, items: { card_id: string; x: number; y: number; w?: number; h?: number | null }[]): Promise<{ updated: number }> {
    const now = utcNow();
    await db.transaction("rw", [db.boards, db.board_cards, db.cards], async () => {
      await this.assertWritableBoard(board_id);
      for (const item of items) {
        const match = await db.board_cards.where({ board_id, card_id: item.card_id }).first();
        if (match && match.id !== undefined) {
          await db.board_cards.update(match.id, {
            x: item.x,
            y: item.y,
            w: item.w !== undefined ? item.w : match.w,
            h: item.h !== undefined ? item.h : match.h,
          });
          await db.cards.update(item.card_id, { updated_at: now });
        }
      }
    });
    return { updated: items.length };
  }

  async removeFromBoard(board_id: string, card_id: string): Promise<{ removed: boolean }> {
    await db.transaction(
      "rw",
      [db.boards, db.cards, db.board_cards, db.board_images, db.board_image_links, db.board_sketch_edges, db.sync_tombstones],
      async () => {
        await this.assertWritableBoard(board_id);
        const cnt = await db.board_cards.where({ board_id, card_id }).delete();
        const boardImgs = await db.board_images.where("board_id").equals(board_id).toArray();
        if (boardImgs.length > 0) {
          const boardImgIds = new Set(boardImgs.map((im) => im.id));
          await db.board_image_links
            .where("card_id")
            .equals(card_id)
            .filter((l) => boardImgIds.has(l.image_id))
            .delete();
        }
        await db.board_sketch_edges
          .where("board_id")
          .equals(board_id)
          .filter((e) => (e.source_kind === "card" && e.source_id === card_id) || (e.target_kind === "card" && e.target_id === card_id))
          .delete();
        if (cnt > 0) {
          const now = utcNow();
          const [b, c] = await Promise.all([db.boards.get(board_id), db.cards.get(card_id)]);
          const label = `${b?.name || board_id.slice(0, 8)} / ${c?.title || card_id.slice(0, 8)}`;
          await recordTombstone("board_card", `${board_id}|${card_id}`, label);
          await db.cards.update(card_id, { updated_at: now });
          await db.boards.update(board_id, { updated_at: now });
        }
      },
    );
    return { removed: true };
  }

  async createBoardGroup(board_id: string, body: { label?: string; x: number; y: number; w?: number; h?: number; color?: string }): Promise<BoardGroup> {
    const now = utcNow();
    const g: BoardGroup = {
      id: newId(),
      board_id,
      label: body.label?.trim() || "視覺分組",
      x: body.x,
      y: body.y,
      w: body.w ?? 360,
      h: body.h ?? 240,
      color: body.color || "slate",
      created_at: now,
    };
    await db.transaction("rw", [db.board_groups, db.boards], async () => {
      await this.assertWritableBoard(board_id);
      await db.board_groups.add(g);
      await db.boards.update(board_id, { updated_at: now });
    });
    return g;
  }

  async patchBoardGroup(board_id: string, group_id: string, patch: { label?: string; x?: number; y?: number; w?: number; h?: number; color?: string }): Promise<BoardGroup> {
    const now = utcNow();
    let result!: BoardGroup;
    await db.transaction("rw", [db.board_groups, db.boards], async () => {
      const cur = await db.board_groups.get(group_id);
      if (!cur) throw new ApiError("NOT_FOUND", "分組框不存在", 404);
      const bid = cur.board_id || board_id;
      await this.assertWritableBoard(bid);
      await db.board_groups.update(group_id, patch);
      const updated = await db.board_groups.get(group_id);
      if (!updated) throw new ApiError("NOT_FOUND", "分組框不存在", 404);
      await db.boards.update(bid, { updated_at: now });
      result = updated;
    });
    return result;
  }

  async deleteBoardGroup(board_id: string, group_id: string): Promise<{ deleted: boolean }> {
    const now = utcNow();
    await db.transaction("rw", [db.board_groups, db.board_sketch_edges, db.boards], async () => {
      const cur = await db.board_groups.get(group_id);
      const bid = cur?.board_id || board_id;
      await this.assertWritableBoard(bid);
      await db.board_groups.delete(group_id);
      await db.board_sketch_edges
        .where("board_id")
        .equals(bid)
        .filter((e) => (e.source_kind === "group" && e.source_id === group_id) || (e.target_kind === "group" && e.target_id === group_id))
        .delete();
      await db.boards.update(bid, { updated_at: now });
    });
    return { deleted: true };
  }

  // @depends-on backend schemas.py::BoardNoteCreate（預設寬度 220、預設高度 420、預設顏色 amber 兩端必須一致）
  async createBoardNote(
    board_id: string,
    body: { text?: string; x: number; y: number; w?: number; h?: number; color?: string },
  ): Promise<BoardNote> {
    const now = utcNow();
    const n: BoardNote = {
      id: newId(),
      board_id,
      text: body.text ?? "",
      x: body.x,
      y: body.y,
      w: body.w ?? 220,
      h: body.h ?? 420,
      color: body.color || "amber",
      created_at: now,
    };
    await db.transaction("rw", [db.board_notes, db.boards], async () => {
      await this.assertWritableBoard(board_id);
      await db.board_notes.add(n);
      await db.boards.update(board_id, { updated_at: now });
    });
    return n;
  }

  async patchBoardNote(
    board_id: string,
    note_id: string,
    patch: { text?: string; x?: number; y?: number; w?: number; h?: number; color?: string },
  ): Promise<BoardNote> {
    const now = utcNow();
    let result!: BoardNote;
    await db.transaction("rw", [db.board_notes, db.boards], async () => {
      await this.assertWritableBoard(board_id);
      const cur = await db.board_notes.get(note_id);
      if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "便利貼不存在", 404, { note_id });
      const next: BoardNote = {
        ...cur,
        text: patch.text !== undefined ? patch.text : cur.text,
        x: patch.x !== undefined ? patch.x : cur.x,
        y: patch.y !== undefined ? patch.y : cur.y,
        w: patch.w !== undefined ? patch.w : cur.w,
        h: patch.h !== undefined ? patch.h : cur.h,
        color: patch.color !== undefined ? patch.color : cur.color,
      };
      await db.board_notes.put(next);
      await db.boards.update(board_id, { updated_at: now });
      result = next;
    });
    return result;
  }

  async deleteBoardNote(board_id: string, note_id: string): Promise<{ deleted: boolean }> {
    const now = utcNow();
    await db.transaction("rw", [db.board_notes, db.boards], async () => {
      await this.assertWritableBoard(board_id);
      const cur = await db.board_notes.get(note_id);
      if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "便利貼不存在", 404, { note_id });
      await db.board_notes.delete(note_id);
      await db.boards.update(board_id, { updated_at: now });
    });
    return { deleted: true };
  }

  // ---- 頭腦風暴分支格與視覺連線 ----
  private async assertSketchEndpointDexie(board_id: string, kind: SketchEndpointKind, eid: string): Promise<void> {
    if (kind === "sketch") {
      const row = await db.board_sketch_nodes.get(eid);
      if (!row || row.board_id !== board_id) throw new ApiError("NOT_FOUND", "分支格或匯流點不在此白板上", 404, { id: eid });
    } else if (kind === "card") {
      const row = await db.board_cards.where({ board_id, card_id: eid }).first();
      if (!row) throw new ApiError("NOT_FOUND", "卡片不在此白板上", 404, { card_id: eid });
    } else if (kind === "group") {
      const row = await db.board_groups.get(eid);
      if (!row || row.board_id !== board_id) throw new ApiError("NOT_FOUND", "分組框不在此白板上", 404, { group_id: eid });
    } else {
      throw new ApiError("VALIDATION_ERROR", "無效的連線端點類型", 422, { kind });
    }
  }

  async createBoardSketchNode(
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
  ): Promise<BoardSketchNode> {
    const now = utcNow();
    let created!: BoardSketchNode;
    await db.transaction("rw", [db.boards, db.board_sketch_nodes], async () => {
      await this.assertWritableBoard(board_id);
      created = {
        id: newId(),
        board_id,
        text: body.text ?? "",
        role: body.role ?? "idea",
        style: body.style ?? "box",
        color: body.color || "slate",
        done: body.done === 1 ? 1 : 0,
        x: body.x,
        y: body.y,
        w: body.w ?? SKETCH_DEFAULT_W,
        h: body.h ?? SKETCH_DEFAULT_H,
        created_at: now,
        updated_at: now,
      };
      await db.board_sketch_nodes.add(created);
      await db.boards.update(board_id, { updated_at: now });
    });
    return created;
  }

  async patchBoardSketchNodes(
    board_id: string,
    items: { id: string; x: number; y: number; w?: number; h?: number }[],
  ): Promise<{ updated: number }> {
    const now = utcNow();
    await db.transaction("rw", [db.boards, db.board_sketch_nodes], async () => {
      await this.assertWritableBoard(board_id);
      for (const item of items) {
        const cur = await db.board_sketch_nodes.get(item.id);
        if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "分支格不存在", 404, { node_id: item.id });
        await db.board_sketch_nodes.update(item.id, {
          x: item.x,
          y: item.y,
          w: item.w ?? cur.w,
          h: item.h ?? cur.h,
          updated_at: now,
        });
      }
      await db.boards.update(board_id, { updated_at: now });
    });
    return { updated: items.length };
  }

  async patchBoardSketchNode(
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
  ): Promise<BoardSketchNode> {
    const now = utcNow();
    let next!: BoardSketchNode;
    await db.transaction("rw", [db.boards, db.board_sketch_nodes], async () => {
      await this.assertWritableBoard(board_id);
      const cur = await db.board_sketch_nodes.get(node_id);
      if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "分支格不存在", 404, { node_id });
      next = {
        ...cur,
        text: patch.text !== undefined ? patch.text : cur.text,
        role: patch.role !== undefined ? patch.role : cur.role,
        style: patch.style !== undefined ? patch.style : cur.style,
        color: patch.color !== undefined ? patch.color : cur.color,
        done: patch.done !== undefined ? (patch.done === 1 ? 1 : 0) : cur.done,
        x: patch.x !== undefined ? patch.x : cur.x,
        y: patch.y !== undefined ? patch.y : cur.y,
        w: patch.w !== undefined ? patch.w : cur.w,
        h: patch.h !== undefined ? patch.h : cur.h,
        updated_at: now,
      };
      await db.board_sketch_nodes.put(next);
      await db.boards.update(board_id, { updated_at: now });
    });
    return next;
  }

  async deleteBoardSketchNode(board_id: string, node_id: string): Promise<{ deleted: boolean }> {
    const now = utcNow();
    await db.transaction("rw", [db.boards, db.board_sketch_nodes, db.board_sketch_edges], async () => {
      await this.assertWritableBoard(board_id);
      const cur = await db.board_sketch_nodes.get(node_id);
      if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "分支格不存在", 404, { node_id });
      await db.board_sketch_nodes.delete(node_id);
      await db.board_sketch_edges
        .where("board_id")
        .equals(board_id)
        .filter((e) => (e.source_kind === "sketch" && e.source_id === node_id) || (e.target_kind === "sketch" && e.target_id === node_id))
        .delete();
      await db.boards.update(board_id, { updated_at: now });
    });
    return { deleted: true };
  }

  async createBoardSketchEdge(
    board_id: string,
    body: {
      source_kind: SketchEndpointKind;
      source_id: string;
      target_kind: SketchEndpointKind;
      target_id: string;
      line_style?: SketchLineStyle;
      label?: string;
    },
  ): Promise<BoardSketchEdge> {
    if (body.source_kind !== "sketch" && body.target_kind !== "sketch") {
      throw new ApiError("VALIDATION_ERROR", "視覺連線至少一端必須是分支格或匯流點", 422);
    }
    if (body.source_kind === body.target_kind && body.source_id === body.target_id) {
      throw new ApiError("VALIDATION_ERROR", "視覺連線不可連回自己", 422);
    }
    const now = utcNow();
    let result!: BoardSketchEdge;
    await db.transaction(
      "rw",
      [db.boards, db.board_sketch_nodes, db.board_sketch_edges, db.board_cards, db.board_groups],
      async () => {
        await this.assertWritableBoard(board_id);
        await this.assertSketchEndpointDexie(board_id, body.source_kind, body.source_id);
        await this.assertSketchEndpointDexie(board_id, body.target_kind, body.target_id);
        const existing = await db.board_sketch_edges
          .where("board_id")
          .equals(board_id)
          .filter(
            (e) =>
              (e.source_kind === body.source_kind &&
                e.source_id === body.source_id &&
                e.target_kind === body.target_kind &&
                e.target_id === body.target_id) ||
              (e.source_kind === body.target_kind &&
                e.source_id === body.target_id &&
                e.target_kind === body.source_kind &&
                e.target_id === body.source_id),
          )
          .first();
        if (existing) {
          result = existing;
          return;
        }
        result = {
          id: newId(),
          board_id,
          source_kind: body.source_kind,
          source_id: body.source_id,
          target_kind: body.target_kind,
          target_id: body.target_id,
          line_style: body.line_style ?? "smoothstep",
          label: body.label ?? "",
          created_at: now,
          updated_at: now,
        };
        await db.board_sketch_edges.add(result);
        await db.boards.update(board_id, { updated_at: now });
      },
    );
    return result;
  }

  async patchBoardSketchEdge(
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
  ): Promise<BoardSketchEdge> {
    const now = utcNow();
    let next!: BoardSketchEdge;
    await db.transaction(
      "rw",
      [db.boards, db.board_sketch_nodes, db.board_sketch_edges, db.board_cards, db.board_groups],
      async () => {
        await this.assertWritableBoard(board_id);
        const cur = await db.board_sketch_edges.get(edge_id);
        if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "視覺連線不存在", 404, { edge_id });
        const sk = patch.source_kind ?? cur.source_kind;
        const sid = patch.source_id ?? cur.source_id;
        const tk = patch.target_kind ?? cur.target_kind;
        const tid = patch.target_id ?? cur.target_id;
        if (sk !== "sketch" && tk !== "sketch") {
          throw new ApiError("VALIDATION_ERROR", "視覺連線至少一端必須是分支格或匯流點", 422);
        }
        if (sk === tk && sid === tid) {
          throw new ApiError("VALIDATION_ERROR", "視覺連線不可連回自己", 422);
        }
        await this.assertSketchEndpointDexie(board_id, sk, sid);
        await this.assertSketchEndpointDexie(board_id, tk, tid);
        next = {
          ...cur,
          source_kind: sk,
          source_id: sid,
          target_kind: tk,
          target_id: tid,
          line_style: patch.line_style ?? cur.line_style,
          label: patch.label ?? cur.label,
          updated_at: now,
        };
        await db.board_sketch_edges.put(next);
        await db.boards.update(board_id, { updated_at: now });
      },
    );
    return next;
  }

  async deleteBoardSketchEdge(board_id: string, edge_id: string): Promise<{ deleted: boolean }> {
    const now = utcNow();
    await db.transaction("rw", [db.boards, db.board_sketch_edges], async () => {
      await this.assertWritableBoard(board_id);
      const cur = await db.board_sketch_edges.get(edge_id);
      if (!cur || cur.board_id !== board_id) throw new ApiError("NOT_FOUND", "視覺連線不存在", 404, { edge_id });
      await db.board_sketch_edges.delete(edge_id);
      await db.boards.update(board_id, { updated_at: now });
    });
    return { deleted: true };
  }

  async branchBoardSketchEdge(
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
  ): Promise<BoardSketchBranchResult> {
    const now = utcNow();
    let res!: BoardSketchBranchResult;
    await db.transaction("rw", [db.boards, db.board_sketch_nodes, db.board_sketch_edges], async () => {
      await this.assertWritableBoard(board_id);
      const orig = await db.board_sketch_edges.get(edge_id);
      if (!orig || orig.board_id !== board_id) throw new ApiError("NOT_FOUND", "視覺連線不存在", 404, { edge_id });
      const jHalf = SKETCH_JUNCTION_SIZE / 2;
      const junction: BoardSketchNode = {
        id: newId(),
        board_id,
        text: "",
        role: "junction",
        style: "minimal",
        color: body.color || "slate",
        done: 0,
        x: body.jx - jHalf,
        y: body.jy - jHalf,
        w: SKETCH_JUNCTION_SIZE,
        h: SKETCH_JUNCTION_SIZE,
        created_at: now,
        updated_at: now,
      };
      const child: BoardSketchNode = {
        id: newId(),
        board_id,
        text: body.text ?? "",
        role: body.role ?? "idea",
        style: body.style ?? "box",
        color: body.color || "slate",
        done: 0,
        x: body.cx,
        y: body.cy,
        w: body.w ?? SKETCH_DEFAULT_W,
        h: body.h ?? SKETCH_DEFAULT_H,
        created_at: now,
        updated_at: now,
      };
      const edge_updated: BoardSketchEdge = {
        ...orig,
        target_kind: "sketch",
        target_id: junction.id,
        updated_at: now,
      };
      const e_jb: BoardSketchEdge = {
        id: newId(),
        board_id,
        source_kind: "sketch",
        source_id: junction.id,
        target_kind: orig.target_kind,
        target_id: orig.target_id,
        line_style: orig.line_style,
        label: "",
        created_at: now,
        updated_at: now,
      };
      const e_jc: BoardSketchEdge = {
        id: newId(),
        board_id,
        source_kind: "sketch",
        source_id: junction.id,
        target_kind: "sketch",
        target_id: child.id,
        line_style: body.line_style ?? orig.line_style,
        label: "",
        created_at: now,
        updated_at: now,
      };
      await db.board_sketch_nodes.bulkAdd([junction, child]);
      await db.board_sketch_edges.put(edge_updated);
      await db.board_sketch_edges.bulkAdd([e_jb, e_jc]);
      await db.boards.update(board_id, { updated_at: now });
      res = { junction, child, edge_updated, edges_created: [e_jb, e_jc] };
    });
    return res;
  }

  async batchCreateBoardSketch(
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
  ): Promise<{ nodes: BoardSketchNode[]; edges: BoardSketchEdge[] }> {
    const now = utcNow();
    const nodes: BoardSketchNode[] = [];
    const edges: BoardSketchEdge[] = [];
    await db.transaction(
      "rw",
      [db.boards, db.board_sketch_nodes, db.board_sketch_edges, db.board_cards, db.board_groups],
      async () => {
        await this.assertWritableBoard(board_id);
        const tempToReal = new Map<string, string>();
        for (const n of body.nodes) {
          const nid = newId();
          tempToReal.set(n.temp_id, nid);
          nodes.push({
            id: nid,
            board_id,
            text: n.text ?? "",
            role: n.role ?? "idea",
            style: n.style ?? "box",
            color: n.color || "slate",
            done: n.done === 1 ? 1 : 0,
            x: n.x,
            y: n.y,
            w: n.w ?? SKETCH_DEFAULT_W,
            h: n.h ?? SKETCH_DEFAULT_H,
            created_at: now,
            updated_at: now,
          });
        }
        await db.board_sketch_nodes.bulkAdd(nodes);
        for (const e of body.edges) {
          const sk = e.source_kind ?? "sketch";
          const tk = e.target_kind ?? "sketch";
          const sid = sk === "sketch" ? (tempToReal.get(e.source_id) ?? e.source_id) : e.source_id;
          const tid = tk === "sketch" ? (tempToReal.get(e.target_id) ?? e.target_id) : e.target_id;
          if (sk !== "sketch" && tk !== "sketch") {
            throw new ApiError("VALIDATION_ERROR", "視覺連線至少一端必須是分支格或匯流點", 422);
          }
          if (sk === tk && sid === tid) {
            throw new ApiError("VALIDATION_ERROR", "視覺連線不可連回自己", 422);
          }
          await this.assertSketchEndpointDexie(board_id, sk, sid);
          await this.assertSketchEndpointDexie(board_id, tk, tid);
          edges.push({
            id: newId(),
            board_id,
            source_kind: sk,
            source_id: sid,
            target_kind: tk,
            target_id: tid,
            line_style: e.line_style ?? "smoothstep",
            label: e.label ?? "",
            created_at: now,
            updated_at: now,
          });
        }
        if (edges.length > 0) await db.board_sketch_edges.bulkAdd(edges);
        await db.boards.update(board_id, { updated_at: now });
      },
    );
    return { nodes, edges };
  }

  async transferSketch(
    board_id: string,
    body: { mode: "transfer" | "promote"; target_board_id?: string | null; delete_source?: boolean },
  ): Promise<BoardSketchTransferResult> {
    const now = utcNow();
    let res!: BoardSketchTransferResult;
    await db.transaction(
      "rw",
      [
        db.boards,
        db.board_cards,
        db.board_groups,
        db.board_notes,
        db.board_sketch_nodes,
        db.board_sketch_edges,
        db.mind_nodes,
        db.sync_tombstones,
      ],
      async () => {
        const src = await this.assertWritableBoard(board_id);
        if (body.mode === "promote") {
          await db.boards.update(board_id, { kind: "board", updated_at: now });
          res = {
            transferred: true,
            mode: "promote",
            target_board_id: board_id,
            moved_nodes: 0,
            moved_edges: 0,
            moved_groups: 0,
            moved_notes: 0,
            dropped_edges: 0,
            source_deleted: false,
          };
          return;
        }
        const targetId = body.target_board_id;
        if (!targetId) throw new ApiError("VALIDATION_ERROR", "轉入白板時必須指定目標白板", 422);
        if (targetId === board_id) throw new ApiError("VALIDATION_ERROR", "目標白板不可與來源草稿相同", 422);
        await this.assertWritableBoard(targetId);

        const targetBoxes = [
          ...(await db.board_cards.where("board_id").equals(targetId).toArray()).map((c) => ({ x: c.x, y: c.y, h: c.h ?? 140 })),
          ...(await db.board_notes.where("board_id").equals(targetId).toArray()).map((n) => ({ x: n.x, y: n.y, h: n.h ?? 420 })),
          ...(await db.board_groups.where("board_id").equals(targetId).toArray()).map((g) => ({ x: g.x, y: g.y, h: g.h })),
          ...(await db.board_sketch_nodes.where("board_id").equals(targetId).toArray()).map((n) => ({ x: n.x, y: n.y, h: n.h })),
        ];
        const anchorX = targetBoxes.length ? Math.min(...targetBoxes.map((b) => b.x)) : 100;
        const anchorY = targetBoxes.length ? Math.max(...targetBoxes.map((b) => b.y + b.h)) + 80 : 100;

        const srcNodes = await db.board_sketch_nodes.where("board_id").equals(board_id).toArray();
        const srcGroups = await db.board_groups.where("board_id").equals(board_id).toArray();
        const srcNotes = await db.board_notes.where("board_id").equals(board_id).toArray();
        const srcEdges = await db.board_sketch_edges.where("board_id").equals(board_id).toArray();
        const allSrc = [...srcNodes, ...srcGroups, ...srcNotes];
        const dx = allSrc.length ? anchorX - Math.min(...allSrc.map((s) => s.x)) : 0;
        const dy = allSrc.length ? anchorY - Math.min(...allSrc.map((s) => s.y)) : 0;

        for (const n of srcNodes) {
          await db.board_sketch_nodes.update(n.id, { board_id: targetId, x: n.x + dx, y: n.y + dy, updated_at: now });
        }
        for (const g of srcGroups) {
          await db.board_groups.update(g.id, { board_id: targetId, x: g.x + dx, y: g.y + dy });
        }
        for (const n of srcNotes) {
          await db.board_notes.update(n.id, { board_id: targetId, x: n.x + dx, y: n.y + dy });
        }

        const targetCards = new Set(
          (await db.board_cards.where("board_id").equals(targetId).toArray()).map((c) => c.card_id),
        );
        let moved_edges = 0;
        let dropped_edges = 0;
        for (const e of srcEdges) {
          const okSrc = e.source_kind !== "card" || targetCards.has(e.source_id);
          const okTgt = e.target_kind !== "card" || targetCards.has(e.target_id);
          if (okSrc && okTgt) {
            await db.board_sketch_edges.update(e.id, { board_id: targetId, updated_at: now });
            moved_edges++;
          } else {
            await db.board_sketch_edges.delete(e.id);
            dropped_edges++;
          }
        }
        await db.boards.update(targetId, { updated_at: now });

        let source_deleted = false;
        if (body.delete_source !== false) {
          const hasOther =
            (await db.board_cards.where("board_id").equals(board_id).count()) > 0 ||
            (await db.mind_nodes.where("board_id").equals(board_id).count()) > 0;
          if (!hasOther) {
            await db.boards.delete(board_id);
            await recordTombstone("board", board_id, src.name, now);
            source_deleted = true;
          }
        }
        res = {
          transferred: true,
          mode: "transfer",
          target_board_id: targetId,
          moved_nodes: srcNodes.length,
          moved_edges,
          moved_groups: srcGroups.length,
          moved_notes: srcNotes.length,
          dropped_edges,
          source_deleted,
        };
      },
    );
    return res;
  }

  // ---- 同步：匯出 JSON 封包 ----
  async syncExport(): Promise<SyncPackage> {
    const rawCards = await db.cards.toArray();
    const cards: CardDetail[] = [];
    for (const c of rawCards) {
      cards.push(await this.getCard(c.id));
    }

    const rawTags = await db.tags.toArray();
    const tags: Tag[] = [];
    for (const t of rawTags) {
      tags.push(await this.buildTagDict(t.id));
    }

    const rawCts = await db.card_tags.toArray();
    const card_tags = rawCts.map((ct) => ({ card_id: ct.card_id, tag_id: ct.tag_id }));

    const rawLinks = await db.links.toArray();
    const links: BoardLink[] = rawLinks.map((l) => {
      const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type);
      const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
      return {
        source_id: sId,
        target_id: tId,
        card_a: sId,
        card_b: tId,
        relation_type,
        status: forceHypothesis ? "hypothesis" : (l.status as LinkStatus),
        reason: l.reason,
      };
    });

    const rawBoards = await db.boards.toArray();
    const boards = rawBoards.map((b) => ({
      id: b.id,
      name: b.name,
      kind: b.kind ?? "board",
      mindmap_title: b.mindmap_title ?? "",
    }));

    const rawBcs = await db.board_cards.toArray();
    const board_cards = rawBcs.map((bc) => ({
      board_id: bc.board_id,
      card_id: bc.card_id,
      x: bc.x,
      y: bc.y,
      w: bc.w ?? undefined,
      h: bc.h ?? undefined,
    }));

    const board_groups = await db.board_groups.toArray();
    const board_notes = await db.board_notes.toArray();
    const board_images: BoardImage[] = (await db.board_images.toArray())
      .sort((a, b) => a.board_id.localeCompare(b.board_id) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map((im) => ({
        id: im.id,
        board_id: im.board_id,
        media_id: im.media_id,
        x: im.x,
        y: im.y,
        w: im.w,
        h: im.h,
        crop_x: im.crop_x,
        crop_y: im.crop_y,
        crop_w: im.crop_w,
        crop_h: im.crop_h,
        created_at: im.created_at,
      }));
    const board_image_links = (await db.board_image_links.toArray())
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.image_id.localeCompare(b.image_id) || a.card_id.localeCompare(b.card_id))
      .map((l) => ({
        image_id: l.image_id,
        card_id: l.card_id,
        created_at: l.created_at,
      }));
    const board_sketch_nodes = (await db.board_sketch_nodes.toArray()).sort(
      (a, b) => a.board_id.localeCompare(b.board_id) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    const board_sketch_edges = (await db.board_sketch_edges.toArray()).sort(
      (a, b) => a.board_id.localeCompare(b.board_id) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    const daily_streams: DailyStreamSyncItem[] = (await db.daily_streams.toArray()).sort(
      (a, b) => a.day.localeCompare(b.day) || a.position - b.position,
    );
    const daily_stream_cards: DailyStreamCardSyncItem[] = (await db.daily_stream_cards.toArray()).map((b) => ({
      stream_id: b.stream_id,
      card_id: b.card_id,
      created_at: b.created_at,
    }));
    const mind_nodes: MindNodeSyncItem[] = (await db.mind_nodes.toArray()).sort(
      (a, b) => a.board_id.localeCompare(b.board_id) || a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at),
    );
    const tombstones: SyncTombstoneItem[] = (await db.sync_tombstones.orderBy("deleted_at").toArray()).map((t) => ({
      entity_type: t.entity_type,
      entity_key: t.entity_key,
      deleted_at: t.deleted_at,
      label_snapshot: t.label_snapshot,
    }));
    const board_questions: BoardQuestionSyncItem[] = rawBoards
      .filter((b) => b.question != null)
      .sort((a, b) => a.question!.created_at.localeCompare(b.question!.created_at) || a.id.localeCompare(b.id))
      .map((b) => {
        const q = b.question!;
        return {
          board_id: b.id,
          parent_board_id: q.parent_board_id ?? null,
          kind: q.kind,
          status: q.status,
          reason: q.reason ?? "",
          x: q.x,
          y: q.y,
          w: q.w,
          h: q.h,
          archived_at: q.archived_at ?? null,
          archive_reason: q.archive_reason ?? "",
          archive_path: q.archive_path ?? "",
          created_at: q.created_at,
        };
      });
    const question_relations: QuestionRelationSyncItem[] = (await db.question_relations.toArray())
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map((r) => ({
        id: r.id,
        board_a: r.board_a,
        board_b: r.board_b,
        relation_type: r.relation_type,
        created_at: r.created_at,
      }));
    const literature: SyncLiteratureBundle = {
      items: (await db.literature.toArray()).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)),
      collections: (await db.literature_collections.toArray()).sort((a, b) => a.name.localeCompare(b.name)),
      collection_items: await db.literature_collection_items.toArray(),
      citations: await db.card_literature.toArray(),
      board_placements: await db.board_literatures.toArray(),
    };

    return {
      version: 1,
      exported_at: utcNow(),
      source_device: "ipad",
      cards,
      tags,
      card_tags,
      links,
      boards,
      board_cards,
      board_groups,
      board_questions,
      question_relations,
      board_notes,
      board_images,
      board_image_links,
      literature,
      board_sketch_nodes,
      board_sketch_edges,
      sketch_board_ids: rawBoards.map((b) => b.id),
      daily_streams,
      daily_stream_cards,
      mind_nodes,
      mindmap_board_ids: rawBoards.map((b) => b.id),
      tombstones,
    };
  }

  // 舊版英文關聯向後相容映射表（統一由 relations.ts 維護，禁止在此處私自定義字面值）
  // @depends-on ../relations.ts::LEGACY_RELATION_MAP, LEGACY_FORCE_HYPOTHESIS
  private upgradeRelationType(raw: string): { relation_type: RelationType; forceHypothesis: boolean } {
    const target = LEGACY_RELATION_MAP[raw as keyof typeof LEGACY_RELATION_MAP];
    if (target) {
      return { relation_type: target as RelationType, forceHypothesis: LEGACY_FORCE_HYPOTHESIS.has(raw) };
    }
    return { relation_type: (raw as RelationType) || "延伸", forceHypothesis: false };
  }

  // ---- 同步：直接覆蓋匯入（電腦備份覆蓋純前端 IndexedDB） ----
  async importPackageOverwrite(pkg: SyncPackage): Promise<{ imported: number }> {
    if (!pkg || !Array.isArray(pkg.cards)) {
      throw new ApiError("VALIDATION_ERROR", "無效的備份封包格式", 422);
    }
    if (pkg.is_partial) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "此檔案為「篩選變更差異封包」（僅含部分卡片），不可用於整庫覆蓋還原！請改用「合併匯入」或選取完整備份檔。",
        422,
      );
    }
    if ((pkg.daily_streams === undefined) !== (pkg.daily_stream_cards === undefined)) {
      throw new ApiError("VALIDATION_ERROR", "daily_streams 與 daily_stream_cards 必須同時提供或同時省略", 422);
    }
    if ((pkg.board_sketch_nodes === undefined) !== (pkg.board_sketch_edges === undefined)) {
      throw new ApiError("VALIDATION_ERROR", "board_sketch_nodes 與 board_sketch_edges 必須同時提供或同時省略", 422);
    }
    const imagePkgMode = validateBoardImagesPackagePair(pkg.board_images, pkg.board_image_links);
    for (const s of pkg.daily_streams ?? []) {
      validateDailyStreamInvariants(s);
    }
    if (Array.isArray(pkg.mind_nodes)) {
      assertMindNodesAcyclic(pkg.mind_nodes);
    }

    await db.transaction(
      "rw",
      [
        db.cards,
        db.tags,
        db.tag_aliases,
        db.card_tags,
        db.links,
        db.boards,
        db.board_cards,
        db.board_groups,
        db.board_notes,
        db.board_images,
        db.board_image_links,
        db.literature,
        db.literature_collections,
        db.literature_collection_items,
        db.card_literature,
        db.board_literatures,
        db.board_sketch_nodes,
        db.board_sketch_edges,
        db.daily_streams,
        db.daily_stream_cards,
        db.mind_nodes,
        db.question_relations,
        db.sync_tombstones,
        db.media,
      ],
      async () => {
        // 便利貼：封包沒帶 board_notes（舊版匯出）時，清空前先留下本機的，避免覆蓋同步悄悄刪光便利貼
        const keptNotes = Array.isArray(pkg.board_notes) ? null : await db.board_notes.toArray();
        const keptImages = imagePkgMode === "absent" ? await db.board_images.toArray() : [];
        const keptImageLinks = imagePkgMode === "absent" ? await db.board_image_links.toArray() : [];
        const previewCardIds = new Set((pkg.cards ?? []).map((c) => c.id));
        const previewBoardIds = new Set((pkg.boards ?? []).map((b) => b.id));
        const previewBoardCardKeys = new Set(
          (pkg.board_cards ?? [])
            .filter((bc) => previewBoardIds.has(bc.board_id) && previewCardIds.has(bc.card_id))
            .map((bc) => `${bc.board_id}:${bc.card_id}`),
        );
        // 在清空任何資料表之前完成白板圖片與連線的完整性驗證（不合法立即拋 422 回滾）
        const resolvedBoardImages = resolveBoardImagesForOverwrite({
          mode: imagePkgMode,
          incomingImages: pkg.board_images,
          incomingLinks: pkg.board_image_links,
          keptImages,
          keptLinks: keptImageLinks,
          importedBoardIds: previewBoardIds,
          importedBoardCardKeys: previewBoardCardKeys,
          fallbackNow: utcNow,
        });
        const needKeptLit = pkg.literature === undefined;
        const needKeptPlacements = needKeptLit || pkg.literature?.board_placements === undefined;
        const keptLit: FullSyncLiteratureBundle = {
          items: needKeptLit ? await db.literature.toArray() : [],
          collections: needKeptLit ? await db.literature_collections.toArray() : [],
          collection_items: needKeptLit ? await db.literature_collection_items.toArray() : [],
          citations: needKeptLit ? await db.card_literature.toArray() : [],
          board_placements: needKeptPlacements ? await db.board_literatures.toArray() : [],
        };
        // 在清空任何資料表之前完成文獻區塊格式與參照完整性驗證（不合法立即拋 422 回滾）
        const resolvedLit = resolveLiteratureBundleForOverwrite({
          incoming: pkg.literature,
          kept: keptLit,
          importedCardIds: previewCardIds,
          importedBoardIds: previewBoardIds,
        });
        const keptSketchNodes = Array.isArray(pkg.board_sketch_nodes) ? null : await db.board_sketch_nodes.toArray();
        const keptSketchEdges = Array.isArray(pkg.board_sketch_edges) ? null : await db.board_sketch_edges.toArray();
        const keptMindNodes = Array.isArray(pkg.mind_nodes) ? null : await db.mind_nodes.toArray();
        const keptTombstones = Array.isArray(pkg.tombstones) ? null : await db.sync_tombstones.toArray();
        const prevBoards = await db.boards.toArray();
        const keptMindmapTitle = new Map<string, string>(
          prevBoards.map((b) => [b.id, b.mindmap_title ?? ""] as [string, string]),
        );
        const keptBoardKind = new Map<string, BoardKind>(
          prevBoards.map((b) => [b.id, b.kind ?? "board"] as [string, BoardKind]),
        );
        // 日誌：封包沒帶 daily_streams（舊版匯出）時，清空前先留下本機的，覆蓋後對仍存在的卡片補回綁定與已轉卡片標記
        const hasIncomingDaily = Array.isArray(pkg.daily_streams);
        const keptStreams = hasIncomingDaily ? [] : await db.daily_streams.toArray();
        const keptStreamCards = hasIncomingDaily ? [] : await db.daily_stream_cards.toArray();
        // 白板卡片的疊放順序：封包沒帶 z（iPad 封包、舊備份）時沿用本機的；必須在 board_cards.clear() 之前留下
        const keptZ = new Map<string, number>(
          (await db.board_cards.toArray()).map((bc) => [`${bc.board_id}:${bc.card_id}`, bc.z] as [string, number]),
        );

        // 問題白板的母子結構與問題關聯：在清空任何資料表之前完成外鍵、不變量、對稱正規化與防循環驗證
        const keptQuestions: BoardQuestionSyncItem[] =
          pkg.board_questions === undefined
            ? prevBoards
                .filter((b) => b.question != null)
                .map((b) => ({ board_id: b.id, ...(b.question as BoardQuestion) }))
            : [];
        const keptRelations: QuestionRelationSyncItem[] =
          pkg.question_relations === undefined ? await db.question_relations.toArray() : [];
        const resolvedQR = resolveQuestionsAndRelationsForOverwrite({
          incomingQuestions: pkg.board_questions,
          incomingRelations: pkg.question_relations,
          keptQuestions,
          keptRelations,
          importedBoardIds: previewBoardIds,
          fallbackNow: utcNow,
        });

        // 1. 清空本地全部資料表
        await db.cards.clear();
        await db.tags.clear();
        await db.tag_aliases.clear();
        await db.card_tags.clear();
        await db.links.clear();
        await db.boards.clear();
        await db.board_cards.clear();
        await db.board_groups.clear();
        await db.board_notes.clear();
        await db.board_images.clear();
        await db.board_image_links.clear();
        await db.board_literatures.clear();
        await db.card_literature.clear();
        await db.literature_collection_items.clear();
        await db.literature_collections.clear();
        await db.literature.clear();
        await db.board_sketch_nodes.clear();
        await db.board_sketch_edges.clear();
        await db.daily_streams.clear();
        await db.daily_stream_cards.clear();
        await db.mind_nodes.clear();
        await db.question_relations.clear();
        await db.sync_tombstones.clear();

        // 2. 依拓撲順序重灌標籤與別名（同時正規化舊版 domain -> location）
        const pendingTags = [...(pkg.tags ?? [])];
        const insertedTagIds = new Set<string>();
        while (pendingTags.length > 0) {
          const ready = pendingTags.filter((t) => !t.parent_id || insertedTagIds.has(t.parent_id));
          const currentBatch = ready.length > 0 ? ready : pendingTags;
          for (const t of currentBatch) {
            await db.tags.put({
              id: t.id,
              name: t.name,
              axis: this.normalizeAxis(t.axis),
              facet: t.facet ?? null,
              definition: t.definition ?? "",
              parent_id: t.parent_id ?? null,
            });
            for (const a of t.aliases ?? []) {
              await db.tag_aliases.add({ tag_id: t.id, alias: a });
            }
            insertedTagIds.add(t.id);
          }
          const batchIds = new Set(currentBatch.map((t) => t.id));
          const remaining = pendingTags.filter((t) => !batchIds.has(t.id));
          pendingTags.length = 0;
          pendingTags.push(...remaining);
        }

        // 3. 寫入卡片（完整保留 sources 出處欄位；title 強制轉字串以維持 [title+id] 索引完整性）
        const importedCardIds = new Set<string>();
        for (const c of pkg.cards ?? []) {
          await db.cards.put({
            id: c.id,
            title: c.title ?? "",
            body: c.body ?? "",
            card_type: c.card_type ?? "untyped",
            curation_status: c.curation_status ?? "inbox",
            sources: Array.isArray(c.sources) ? c.sources : [],
            created_at: c.created_at || utcNow(),
            updated_at: c.updated_at || utcNow(),
          });
          importedCardIds.add(c.id);
        }

        // 4. 寫入卡片標籤對應（過濾孤兒關聯與重複鍵）
        const seenCt = new Set<string>();
        for (const ct of pkg.card_tags ?? []) {
          const key = `${ct.card_id}:${ct.tag_id}`;
          if (importedCardIds.has(ct.card_id) && insertedTagIds.has(ct.tag_id) && !seenCt.has(key)) {
            seenCt.add(key);
            await db.card_tags.add({ card_id: ct.card_id, tag_id: ct.tag_id });
          }
        }

        // 5. 寫入語意連結（升級舊英文類型、保證對稱規範順序、阻擋指向自己與孤兒連結）
        const seenLinks = new Set<string>();
        for (const l of pkg.links ?? []) {
          const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type as string);
          const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
          const key = `${sId}:${tId}:${relation_type}`;
          if (sId !== tId && importedCardIds.has(sId) && importedCardIds.has(tId) && !seenLinks.has(key)) {
            seenLinks.add(key);
            await db.links.add({
              source_id: sId,
              target_id: tId,
              relation_type,
              status: forceHypothesis ? "hypothesis" : l.status || "confirmed",
              reason: l.reason ?? "",
            });
          }
        }

        // 6. 寫入白板與卡片關係（過濾孤兒白板卡片）
        const importedBoardIds = new Set<string>();
        for (const b of pkg.boards ?? []) {
          // SyncPackage["boards"] 契約僅保證 id 與 name，透過可選擴充型別安全讀取執行期可能附帶的時間戳並補齊預設值，消除 TS2339 錯誤。
          const boardMeta = b as {
            id: string;
            name: string;
            kind?: BoardKind;
            mindmap_title?: string;
            created_at?: string;
            updated_at?: string;
          };
          await db.boards.put({
            id: boardMeta.id,
            name: boardMeta.name,
            kind: boardMeta.kind ?? keptBoardKind.get(boardMeta.id) ?? "board",
            mindmap_title:
              boardMeta.mindmap_title !== undefined
                ? boardMeta.mindmap_title
                : (keptMindmapTitle.get(boardMeta.id) ?? ""),
            created_at: boardMeta.created_at || utcNow(),
            updated_at: boardMeta.updated_at || utcNow(),
            question: resolvedQR.questionByBoard.get(boardMeta.id) ?? null,
          });
          importedBoardIds.add(boardMeta.id);
        }

        // 6.5 寫入心智圖節點（舊封包缺席時保留本機既有心智圖並修剪已消失白板的孤兒節點）
        const rawMindNodes = (pkg.mind_nodes ?? keptMindNodes ?? []).filter((mn) => importedBoardIds.has(mn.board_id));
        const validMnByBoard = new Map<string, Set<string>>();
        for (const mn of rawMindNodes) {
          let set = validMnByBoard.get(mn.board_id);
          if (!set) {
            set = new Set<string>();
            validMnByBoard.set(mn.board_id, set);
          }
          set.add(mn.id);
        }
        for (const mn of rawMindNodes) {
          const validIds = validMnByBoard.get(mn.board_id)!;
          const safeParent =
            mn.parent_id && mn.parent_id !== mn.id && validIds.has(mn.parent_id) ? mn.parent_id : null;
          await db.mind_nodes.put({
            id: mn.id,
            board_id: mn.board_id,
            parent_id: safeParent,
            sort_order: Math.max(0, Math.floor(mn.sort_order ?? 0)),
            type: mn.type ?? "text",
            text: mn.text ?? "",
            edge_label: mn.edge_label ?? "",
            ref_id: mn.type === "text" ? null : (mn.ref_id ?? null),
            ref_title_snapshot: mn.ref_title_snapshot ?? "",
            collapsed: mn.collapsed === 1 ? 1 : 0,
            created_at: mn.created_at || utcNow(),
            updated_at: mn.updated_at || utcNow(),
          });
        }
        const seenBc = new Set<string>();
        for (const bc of pkg.board_cards ?? []) {
          const key = `${bc.board_id}:${bc.card_id}`;
          if (importedBoardIds.has(bc.board_id) && importedCardIds.has(bc.card_id) && !seenBc.has(key)) {
            seenBc.add(key);
            await db.board_cards.add({
              board_id: bc.board_id,
              card_id: bc.card_id,
              x: bc.x ?? 100,
              y: bc.y ?? 100,
              w: bc.w ?? 280,
              h: bc.h ?? null,
              z: bc.z ?? keptZ.get(key) ?? 0,
            });
          }
        }

        // 7. 完整還原視覺分組框（僅保留所屬白板存在的分組框）
        for (const bg of (pkg as any).board_groups ?? []) {
          if (importedBoardIds.has(bg.board_id)) {
            await db.board_groups.put({
              id: bg.id,
              board_id: bg.board_id,
              label: bg.label ?? "",
              x: bg.x,
              y: bg.y,
              w: bg.w,
              h: bg.h,
              color: bg.color ?? "slate",
              created_at: bg.created_at || utcNow(),
            });
          }
        }

        // 8. 便利貼：只保留所屬白板存在者（封包有帶用封包的，沒帶用上面留下的本機資料）
        for (const n of pkg.board_notes ?? keptNotes ?? []) {
          if (importedBoardIds.has(n.board_id)) {
            await db.board_notes.put({
              id: n.id,
              board_id: n.board_id,
              text: n.text ?? "",
              x: n.x,
              y: n.y,
              w: n.w,
              h: n.h,
              color: n.color ?? "amber",
              created_at: n.created_at || utcNow(),
            });
          }
        }

        // 8.2 自由心智圖分支格與視覺連線：封包缺席時保留本機既有資料並修剪失效端點
        const importedGroupKeys = new Set<string>(
          ((pkg as any).board_groups ?? [])
            .filter((bg: BoardGroup) => importedBoardIds.has(bg.board_id))
            .map((bg: BoardGroup) => `${bg.board_id}:${bg.id}`),
        );
        const importedSketchKeys = new Set<string>();
        const sourceSketchNodes = pkg.board_sketch_nodes ?? keptSketchNodes ?? [];
        for (const sn of sourceSketchNodes) {
          if (importedBoardIds.has(sn.board_id)) {
            await db.board_sketch_nodes.put({
              id: sn.id,
              board_id: sn.board_id,
              text: sn.text ?? "",
              role: sn.role ?? "idea",
              style: sn.style ?? "box",
              color: sn.color ?? "slate",
              done: sn.done === 1 ? 1 : 0,
              x: sn.x,
              y: sn.y,
              w: sn.w,
              h: sn.h,
              created_at: sn.created_at || utcNow(),
              updated_at: sn.updated_at || utcNow(),
            });
            importedSketchKeys.add(`${sn.board_id}:${sn.id}`);
          }
        }
        const sourceSketchEdges = pkg.board_sketch_edges ?? keptSketchEdges ?? [];
        for (const se of sourceSketchEdges) {
          if (!importedBoardIds.has(se.board_id)) continue;
          const okSide = (k: SketchEndpointKind, eid: string) =>
            k === "sketch"
              ? importedSketchKeys.has(`${se.board_id}:${eid}`)
              : k === "card"
                ? seenBc.has(`${se.board_id}:${eid}`)
                : importedGroupKeys.has(`${se.board_id}:${eid}`);
          if (okSide(se.source_kind, se.source_id) && okSide(se.target_kind, se.target_id)) {
            await db.board_sketch_edges.put({
              id: se.id,
              board_id: se.board_id,
              source_kind: se.source_kind,
              source_id: se.source_id,
              target_kind: se.target_kind,
              target_id: se.target_id,
              line_style: se.line_style ?? "smoothstep",
              label: se.label ?? "",
              created_at: se.created_at || utcNow(),
              updated_at: se.updated_at || utcNow(),
            });
          }
        }

        // 8.3 白板圖片與圖片連線：已在清空前完成成對契約、尺寸裁切與同白板連線驗證
        if (resolvedBoardImages.images.length > 0) {
          await db.board_images.bulkPut(resolvedBoardImages.images);
        }
        if (resolvedBoardImages.links.length > 0) {
          await db.board_image_links.bulkPut(resolvedBoardImages.links);
        }

        // 8.4 文獻庫、收藏夾、卡片引用與白板文獻節點：已在清空前完成驗證與缺席保留修剪
        if (resolvedLit.items.length > 0) await db.literature.bulkPut(resolvedLit.items);
        if (resolvedLit.collections.length > 0) await db.literature_collections.bulkPut(resolvedLit.collections);
        if (resolvedLit.collection_items.length > 0) {
          await db.literature_collection_items.bulkPut(resolvedLit.collection_items);
        }
        if (resolvedLit.citations.length > 0) await db.card_literature.bulkPut(resolvedLit.citations);
        if (resolvedLit.board_placements.length > 0) {
          await db.board_literatures.bulkPut(resolvedLit.board_placements);
        }

        // 8.45 問題關聯：已在清空前完成對稱正規化、外鍵驗證與缺席保留修剪
        if (resolvedQR.relations.length > 0) {
          await db.question_relations.bulkPut(resolvedQR.relations);
        }

        // 8.5 日誌：封包有帶就整批寫入；沒帶就沿用本機資料並修剪已不存在的卡片參照
        const importedStreamIds = new Set<string>();
        const sourceStreams = hasIncomingDaily ? (pkg.daily_streams ?? []) : keptStreams;
        for (const s of sourceStreams) {
          const convCid = s.converted_card_id && importedCardIds.has(s.converted_card_id) ? s.converted_card_id : null;
          await db.daily_streams.put({
            id: s.id,
            day: s.day,
            position: s.position,
            kind: s.kind,
            title: s.title ?? "",
            status: s.status,
            recall_text: s.recall_text ?? "",
            review_text: s.review_text ?? "",
            peeked_at: s.peeked_at ?? null,
            unlocked_at: s.unlocked_at ?? null,
            converted_card_id: convCid,
            created_at: s.created_at,
            updated_at: s.updated_at,
          });
          importedStreamIds.add(s.id);
        }
        const seenDsc = new Set<string>();
        const sourceStreamCards = hasIncomingDaily ? (pkg.daily_stream_cards ?? []) : keptStreamCards;
        for (const b of sourceStreamCards) {
          const key = `${b.stream_id}:${b.card_id}`;
          if (importedStreamIds.has(b.stream_id) && importedCardIds.has(b.card_id) && !seenDsc.has(key)) {
            seenDsc.add(key);
            await db.daily_stream_cards.add({
              stream_id: b.stream_id,
              card_id: b.card_id,
              created_at: b.created_at || utcNow(),
            });
          }
        }

        // 8.8 重灌刪除墓碑（舊封包缺席時保留本機墓碑，並濾除與還原實體衝突的過時墓碑）
        const liveKeys = new Set<string>([
          ...Array.from(importedCardIds).map((id) => tombstoneKey("card", id)),
          ...Array.from(insertedTagIds).map((id) => tombstoneKey("tag", id)),
          ...Array.from(seenCt).map((k) => tombstoneKey("card_tag", k.replace(":", "|"))),
          ...Array.from(seenLinks).map((k) => tombstoneKey("link", k.replace(/:/g, "|"))),
          ...Array.from(importedBoardIds).map((id) => tombstoneKey("board", id)),
          ...Array.from(seenBc).map((k) => tombstoneKey("board_card", k.replace(":", "|"))),
          ...Array.from(importedStreamIds).map((id) => tombstoneKey("daily_stream", id)),
          ...Array.from(seenDsc).map((k) => tombstoneKey("daily_stream_card", k.replace(":", "|"))),
        ]);
        for (const tb of pkg.tombstones ?? keptTombstones ?? []) {
          const k = tombstoneKey(tb.entity_type, tb.entity_key);
          if (liveKeys.has(k)) continue;
          await recordTombstone(tb.entity_type, tb.entity_key, tb.label_snapshot, tb.deleted_at);
        }

        // 9. 清理 db.media 中已不被任何覆蓋後資料引用的孤兒媒體檔（含卡片內文、最終生效的白板圖片、最終生效的文獻內文）
        const referencedMedia = collectOverwriteReferencedMediaIds({
          cards: pkg.cards,
          boardImages: resolvedBoardImages.images,
          literatureItems: resolvedLit.items,
        });
        const allMediaKeys = await db.media.toCollection().primaryKeys();
        const orphanMediaKeys = allMediaKeys.filter((id) => !referencedMedia.has(id.toLowerCase()));
        if (orphanMediaKeys.length > 0) {
          await db.media.bulkDelete(orphanMediaKeys);
        }
      },
    );

    return { imported: (pkg.cards ?? []).length };
  }

  // 覆蓋同步前檢查：本地有、備份沒有的卡片（覆蓋後會被刪除）
  async findLocalOnlyCards(pkg: SyncPackage): Promise<{ id: string; title: string }[]> {
    const keep = new Set(pkg.cards.map((c) => c.id));
    const local = await db.cards.toArray();
    return local.filter((c) => !keep.has(c.id)).map((c) => ({ id: c.id, title: c.title }));
  }

  // 覆蓋同步前檢查：本地有、備份沒有的日誌（僅在封包明確攜帶 daily_streams 時才會覆蓋清空）
  async findLocalOnlyDailyStreams(
    pkg: SyncPackage,
  ): Promise<{ id: string; day: string; kind: DailyStreamKind; title: string }[]> {
    if (!Array.isArray(pkg.daily_streams)) return [];
    const keep = new Set(pkg.daily_streams.map((s) => s.id));
    const local = await db.daily_streams.toArray();
    return local
      .filter((s) => !keep.has(s.id))
      .map((s) => ({ id: s.id, day: s.day, kind: s.kind, title: s.title }));
  }

  // 差量比對
  async syncDiff(pkg: SyncPackage): Promise<SyncDiffReport> {
    const localCards = new Map((await db.cards.toArray()).map((c) => [c.id, c]));
    const cards_new: { id: string; title: string; body: string; updated_at: string }[] = [];
    const cards_updated: SyncDiffReport["cards_updated"] = [];
    let cards_unchanged_count = 0;

    for (const c of pkg.cards ?? []) {
      const local = localCards.get(c.id);
      if (!local) {
        cards_new.push({ id: c.id, title: c.title, body: c.body, updated_at: c.updated_at });
      } else {
        const diffFields: string[] = [];
        if (c.title !== local.title) diffFields.push("標題");
        if (c.body !== local.body) diffFields.push("內容");
        if ((c.card_type ?? "untyped") !== (local.card_type ?? "untyped")) diffFields.push("型態");
        if ((c.curation_status ?? "inbox") !== (local.curation_status ?? "inbox")) diffFields.push("整理狀態");
        if (c.sources !== undefined && JSON.stringify(c.sources) !== JSON.stringify(local.sources ?? [])) {
          diffFields.push("出處");
        }
        if (diffFields.length > 0) {
          cards_updated.push({
            id: c.id,
            title: c.title,
            old_title: local.title,
            new_title: c.title,
            old_body: local.body,
            new_body: c.body,
            old_updated_at: local.updated_at,
            new_updated_at: c.updated_at,
          });
        } else {
          cards_unchanged_count++;
        }
      }
    }

    const localTags = new Set((await db.tags.toArray()).map((t) => t.id));
    const tags_new = (pkg.tags ?? []).filter((t) => !localTags.has(t.id));

    const localCt = new Set((await db.card_tags.toArray()).map((ct) => `${ct.card_id}:${ct.tag_id}`));
    const card_tags_new = (pkg.card_tags ?? []).filter((ct) => !localCt.has(`${ct.card_id}:${ct.tag_id}`));

    const localLinksMap = new Map<string, { status: LinkStatus; reason: string }>();
    for (const l of await db.links.toArray()) {
      const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type);
      const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
      localLinksMap.set(`${sId}:${tId}:${relation_type}`, {
        status: forceHypothesis ? "hypothesis" : (l.status as LinkStatus),
        reason: l.reason ?? "",
      });
    }
    const links_new: BoardLink[] = [];
    const links_updated: SyncLinkUpdateDiff[] = [];
    for (const l of pkg.links ?? []) {
      const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type as string);
      const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
      const normStatus: LinkStatus = forceHypothesis ? "hypothesis" : (l.status || "confirmed");
      const normReason = (l.reason ?? "").trim();
      const key = `${sId}:${tId}:${relation_type}`;
      const cur = localLinksMap.get(key);
      if (!cur) {
        links_new.push({ ...l, source_id: sId, target_id: tId, relation_type, status: normStatus, reason: normReason });
      } else if (normStatus !== cur.status || normReason !== cur.reason) {
        links_updated.push({
          ...l,
          source_id: sId,
          target_id: tId,
          relation_type,
          status: normStatus,
          reason: normReason,
          old_status: cur.status,
          old_reason: cur.reason,
        });
      }
    }

    const localBc = new Set((await db.board_cards.toArray()).map((bc) => `${bc.board_id}:${bc.card_id}`));
    const board_cards_new = (pkg.board_cards ?? []).filter((bc) => !localBc.has(`${bc.board_id}:${bc.card_id}`));

    const localStreams = new Map((await db.daily_streams.toArray()).map((s) => [s.id, s]));
    const daily_streams_new: DailyStreamSyncItem[] = [];
    const daily_streams_updated: SyncDailyStreamDiff[] = [];
    let daily_streams_unchanged_count = 0;

    for (const s of pkg.daily_streams ?? []) {
      const local = localStreams.get(s.id);
      if (!local) {
        daily_streams_new.push(s);
      } else {
        const diff_fields: string[] = [];
        if (s.title !== local.title) diff_fields.push("標題");
        if (s.status !== local.status) diff_fields.push("狀態");
        if (s.recall_text !== local.recall_text) diff_fields.push("回憶提取");
        if (s.review_text !== local.review_text) diff_fields.push("對照／內文");
        if (s.converted_card_id !== local.converted_card_id) diff_fields.push("轉卡片狀態");
        if (s.peeked_at !== local.peeked_at || s.unlocked_at !== local.unlocked_at) {
          diff_fields.push("提示／解鎖紀錄");
        }
        if (diff_fields.length > 0) {
          daily_streams_updated.push({
            id: s.id,
            day: s.day,
            kind: s.kind,
            title: s.title,
            old_title: local.title,
            new_title: s.title,
            old_status: local.status,
            new_status: s.status,
            old_recall_text: local.recall_text,
            new_recall_text: s.recall_text,
            old_review_text: local.review_text,
            new_review_text: s.review_text,
            old_converted_card_id: local.converted_card_id,
            new_converted_card_id: s.converted_card_id,
            diff_fields,
            old_updated_at: local.updated_at,
            new_updated_at: s.updated_at,
          });
        } else {
          daily_streams_unchanged_count++;
        }
      }
    }

    const localDsc = new Set(
      (await db.daily_stream_cards.toArray()).map((b) => `${b.stream_id}:${b.card_id}`),
    );
    const daily_stream_cards_new = (pkg.daily_stream_cards ?? []).filter(
      (b) => !localDsc.has(`${b.stream_id}:${b.card_id}`),
    );

    const localBoardsMap = new Map((await db.boards.toArray()).map((b) => [b.id, b]));
    const pkgBoardsMap = new Map((pkg.boards ?? []).map((b) => [b.id, b]));
    const localMnByBoard = new Map<string, Map<string, DbMindNode>>();
    for (const mn of await db.mind_nodes.toArray()) {
      let m = localMnByBoard.get(mn.board_id);
      if (!m) {
        m = new Map<string, DbMindNode>();
        localMnByBoard.set(mn.board_id, m);
      }
      m.set(mn.id, mn);
    }
    const pkgMnByBoard = new Map<string, Map<string, MindNodeSyncItem>>();
    for (const mn of pkg.mind_nodes ?? []) {
      let m = pkgMnByBoard.get(mn.board_id);
      if (!m) {
        m = new Map<string, MindNodeSyncItem>();
        pkgMnByBoard.set(mn.board_id, m);
      }
      m.set(mn.id, mn);
    }

    const targetMmBoards =
      pkg.mindmap_board_ids !== undefined
        ? Array.from(new Set(pkg.mindmap_board_ids))
        : Array.from(pkgMnByBoard.keys());
    const mindmaps_updated: SyncMindMapDiff[] = [];
    for (const bid of targetMmBoards) {
      const localB = localBoardsMap.get(bid);
      const pkgB = pkgBoardsMap.get(bid);
      const oldTitle = localB?.mindmap_title ?? "";
      const newTitle = pkgB?.mindmap_title !== undefined ? pkgB.mindmap_title : oldTitle;
      const titleChanged = oldTitle !== newTitle;
      const oldNodes = localMnByBoard.get(bid) ?? new Map<string, DbMindNode>();
      const newNodes = pkgMnByBoard.get(bid) ?? new Map<string, MindNodeSyncItem>();
      let addedCount = 0;
      let updatedCount = 0;
      let removedCount = 0;
      for (const [nid, nn] of newNodes.entries()) {
        const on = oldNodes.get(nid);
        if (!on) {
          addedCount++;
        } else if (
          nn.parent_id !== on.parent_id ||
          nn.sort_order !== on.sort_order ||
          nn.type !== on.type ||
          nn.text !== on.text ||
          nn.edge_label !== on.edge_label ||
          nn.ref_id !== on.ref_id ||
          nn.collapsed !== on.collapsed
        ) {
          updatedCount++;
        }
      }
      for (const nid of oldNodes.keys()) {
        if (!newNodes.has(nid)) removedCount++;
      }
      if (titleChanged || addedCount || updatedCount || removedCount) {
        let oldTs = "";
        for (const n of oldNodes.values()) {
          if (!oldTs || isoGt(n.updated_at, oldTs)) oldTs = n.updated_at;
        }
        if (!oldTs && localB && titleChanged) oldTs = localB.updated_at ?? "";
        let newTs = "";
        for (const n of newNodes.values()) {
          if (!newTs || isoGt(n.updated_at, newTs)) newTs = n.updated_at;
        }
        if (!newTs) newTs = pkg.exported_at;
        mindmaps_updated.push({
          board_id: bid,
          board_name: localB?.name ?? pkgB?.name ?? bid,
          old_mindmap_title: oldTitle,
          new_mindmap_title: newTitle,
          title_changed: titleChanged,
          added_count: addedCount,
          updated_count: updatedCount,
          removed_count: removedCount,
          old_node_count: oldNodes.size,
          new_node_count: newNodes.size,
          old_updated_at: oldTs,
          new_updated_at: newTs,
          is_newer: !oldTs || isoGe(newTs, oldTs),
        });
      }
    }

    // 自由心智圖＋分組框＋便利貼原子差異比對（方案 2B／方案 B1）
    const sketch_boards_updated: SyncSketchBoardDiff[] = [];
    if (Array.isArray(pkg.board_sketch_nodes)) {
      const localSnByB = new Map<string, BoardSketchNode[]>();
      for (const n of await db.board_sketch_nodes.toArray()) {
        const list = localSnByB.get(n.board_id) ?? [];
        list.push(n);
        localSnByB.set(n.board_id, list);
      }
      const localSeByB = new Map<string, BoardSketchEdge[]>();
      for (const e of await db.board_sketch_edges.toArray()) {
        const list = localSeByB.get(e.board_id) ?? [];
        list.push(e);
        localSeByB.set(e.board_id, list);
      }
      const localBgByB = new Map<string, BoardGroup[]>();
      for (const g of await db.board_groups.toArray()) {
        const list = localBgByB.get(g.board_id) ?? [];
        list.push(g);
        localBgByB.set(g.board_id, list);
      }
      const localBnByB = new Map<string, BoardNote[]>();
      for (const n of await db.board_notes.toArray()) {
        const list = localBnByB.get(n.board_id) ?? [];
        list.push(n);
        localBnByB.set(n.board_id, list);
      }

      const pkgSnByB = new Map<string, BoardSketchNode[]>();
      for (const n of pkg.board_sketch_nodes) {
        const list = pkgSnByB.get(n.board_id) ?? [];
        list.push(n);
        pkgSnByB.set(n.board_id, list);
      }
      const pkgSeByB = new Map<string, BoardSketchEdge[]>();
      for (const e of pkg.board_sketch_edges ?? []) {
        const list = pkgSeByB.get(e.board_id) ?? [];
        list.push(e);
        pkgSeByB.set(e.board_id, list);
      }
      const pkgBgByB = new Map<string, BoardGroup[]>();
      for (const g of pkg.board_groups ?? []) {
        const list = pkgBgByB.get(g.board_id) ?? [];
        list.push(g);
        pkgBgByB.set(g.board_id, list);
      }
      const pkgBnByB = new Map<string, BoardNote[]>();
      for (const n of pkg.board_notes ?? []) {
        const list = pkgBnByB.get(n.board_id) ?? [];
        list.push(n);
        pkgBnByB.set(n.board_id, list);
      }

      const targetSketchBoards =
        pkg.sketch_board_ids !== undefined
          ? Array.from(new Set(pkg.sketch_board_ids))
          : Array.from(
              new Set([
                ...pkgSnByB.keys(),
                ...pkgSeByB.keys(),
                ...(pkg.boards ?? []).filter((b) => b.kind === "sketch").map((b) => b.id),
              ]),
            );

      const countDiff = <T extends { id: string }>(
        oldArr: T[],
        newArr: T[],
        eq: (a: T, b: T) => boolean,
      ) => {
        const om = new Map(oldArr.map((x) => [x.id, x]));
        const nm = new Map(newArr.map((x) => [x.id, x]));
        let add = 0;
        let upd = 0;
        let rem = 0;
        for (const [k, v] of nm) {
          const ov = om.get(k);
          if (!ov) add++;
          else if (!eq(ov, v)) upd++;
        }
        for (const k of om.keys()) {
          if (!nm.has(k)) rem++;
        }
        return [add, upd, rem] as const;
      };

      for (const bid of targetSketchBoards) {
        const localB = localBoardsMap.get(bid);
        const pkgB = pkgBoardsMap.get(bid);
        if (!localB && !pkgB) continue;
        const oldKind: BoardKind = localB?.kind ?? "board";
        const newKind: BoardKind = pkgB?.kind ?? oldKind;
        const oldNodes = localSnByB.get(bid) ?? [];
        const newNodes = pkgSnByB.get(bid) ?? [];
        const oldEdges = localSeByB.get(bid) ?? [];
        const newEdges = pkgSeByB.get(bid) ?? [];
        const oldGroups = localBgByB.get(bid) ?? [];
        const newGroups = pkgBgByB.get(bid) ?? [];
        const oldNotes = localBnByB.get(bid) ?? [];
        const newNotes = Array.isArray(pkg.board_notes) ? (pkgBnByB.get(bid) ?? []) : oldNotes;

        const oldVer = localB ? sketchBundleVersion(oldKind, oldNodes, oldEdges, oldGroups, oldNotes) : "";
        const newVer = sketchBundleVersion(newKind, newNodes, newEdges, newGroups, newNotes);
        const isNewBoard = !localB;
        if (isNewBoard || oldVer !== newVer) {
          const [nAdd, nUpd, nRem] = countDiff(
            oldNodes,
            newNodes,
            (a, b) =>
              a.text === b.text &&
              a.role === b.role &&
              a.style === b.style &&
              a.color === b.color &&
              (a.done ? 1 : 0) === (b.done ? 1 : 0) &&
              +a.x.toFixed(4) === +b.x.toFixed(4) &&
              +a.y.toFixed(4) === +b.y.toFixed(4) &&
              +a.w.toFixed(4) === +b.w.toFixed(4) &&
              +a.h.toFixed(4) === +b.h.toFixed(4),
          );
          const [eAdd, eUpd, eRem] = countDiff(
            oldEdges,
            newEdges,
            (a, b) =>
              a.source_kind === b.source_kind &&
              a.source_id === b.source_id &&
              a.target_kind === b.target_kind &&
              a.target_id === b.target_id &&
              a.line_style === b.line_style &&
              a.label === b.label,
          );
          const [gAdd, gUpd, gRem] = countDiff(
            oldGroups,
            newGroups,
            (a, b) =>
              a.label === b.label &&
              a.color === b.color &&
              +a.x.toFixed(4) === +b.x.toFixed(4) &&
              +a.y.toFixed(4) === +b.y.toFixed(4) &&
              +a.w.toFixed(4) === +b.w.toFixed(4) &&
              +a.h.toFixed(4) === +b.h.toFixed(4),
          );
          const [ntAdd, ntUpd, ntRem] = countDiff(
            oldNotes,
            newNotes,
            (a, b) =>
              a.text === b.text &&
              a.color === b.color &&
              +a.x.toFixed(4) === +b.x.toFixed(4) &&
              +a.y.toFixed(4) === +b.y.toFixed(4) &&
              +a.w.toFixed(4) === +b.w.toFixed(4) &&
              +(a.h ?? 420).toFixed(4) === +(b.h ?? 420).toFixed(4),
          );
          let oldTs = "";
          for (const x of [...oldNodes, ...oldEdges]) {
            if (!oldTs || isoGt(x.updated_at, oldTs)) oldTs = x.updated_at;
          }
          if (!oldTs && localB) oldTs = localB.updated_at ?? "";
          let newTs = "";
          for (const x of [...newNodes, ...newEdges]) {
            if (!newTs || isoGt(x.updated_at, newTs)) newTs = x.updated_at;
          }
          if (!newTs) newTs = pkg.exported_at;
          sketch_boards_updated.push({
            board_id: bid,
            board_name: localB?.name ?? pkgB?.name ?? bid,
            board_kind: newKind,
            is_new_board: isNewBoard,
            nodes_added: nAdd,
            nodes_updated: nUpd,
            nodes_removed: nRem,
            edges_added: eAdd,
            edges_updated: eUpd,
            edges_removed: eRem,
            groups_changed: gAdd + gUpd + gRem,
            notes_changed: ntAdd + ntUpd + ntRem,
            old_version: oldVer,
            old_updated_at: oldTs,
            new_updated_at: newTs,
            is_newer: isNewBoard || !oldTs || isoGe(newTs, oldTs),
          });
        }
      }
    }

    const tombstones_pending: SyncTombstonePending[] = [];
    for (const tb of pkg.tombstones ?? []) {
      let localExists = false;
      let localUpdatedAt: string | null = null;
      let label = tb.label_snapshot;
      if (tb.entity_type === "card") {
        const c = localCards.get(tb.entity_key);
        if (c) {
          localExists = true;
          localUpdatedAt = c.updated_at;
          label = c.title || label || tb.entity_key.slice(0, 8);
        }
      } else if (tb.entity_type === "tag") {
        const t = await db.tags.get(tb.entity_key);
        if (t) {
          localExists = true;
          label = t.name;
        }
      } else if (tb.entity_type === "card_tag") {
        const [cid, tid] = tb.entity_key.split("|");
        if (cid && tid && localCt.has(`${cid}:${tid}`)) localExists = true;
      } else if (tb.entity_type === "link") {
        const [s, t, r] = tb.entity_key.split("|");
        if (s && t && r) {
          const normRel = this.upgradeRelationType(r).relation_type;
          const [cs, ct] = this.canonicalEndpoints(normRel, s, t);
          if (localLinksMap.has(`${cs}:${ct}:${normRel}`)) localExists = true;
        }
      } else if (tb.entity_type === "board") {
        const b = localBoardsMap.get(tb.entity_key);
        if (b) {
          localExists = true;
          localUpdatedAt = b.updated_at ?? null;
          label = b.name;
        }
      } else if (tb.entity_type === "board_card") {
        const [bid, cid] = tb.entity_key.split("|");
        if (bid && cid && localBc.has(`${bid}:${cid}`)) localExists = true;
      } else if (tb.entity_type === "daily_stream") {
        const s = localStreams.get(tb.entity_key);
        if (s) {
          localExists = true;
          localUpdatedAt = s.updated_at;
          label = `${s.day} ${s.title}`.trim();
        }
      } else if (tb.entity_type === "daily_stream_card") {
        const [sid, cid] = tb.entity_key.split("|");
        if (sid && cid && localDsc.has(`${sid}:${cid}`)) localExists = true;
      }
      if (localExists) {
        tombstones_pending.push({
          ...tb,
          label_snapshot: label,
          local_updated_at: localUpdatedAt,
          has_conflict: Boolean(localUpdatedAt && isoGt(localUpdatedAt, tb.deleted_at)),
        });
      }
    }

    return {
      source_device: pkg.source_device,
      exported_at: pkg.exported_at,
      cards_new,
      cards_updated,
      cards_unchanged_count,
      tags_new,
      tags_updated: [],
      card_tags_new,
      links_new,
      links_updated,
      board_cards_new,
      daily_streams_new,
      daily_streams_updated,
      daily_streams_unchanged_count,
      daily_stream_cards_new,
      mindmaps_updated,
      sketch_boards_updated,
      tombstones_pending,
    };
  }

  // 安全差量套用：對齊後端 cards.py::sync_apply，支援同名標籤合併、保留既有出處、建立缺失白板並阻擋孤兒關聯
  async syncApply(payload: SyncApplyRequest): Promise<SyncApplyResult> {
    const pkg = payload.package;
    const cardMap = new Map((pkg.cards ?? []).map((c) => [c.id, c]));
    const tagMap = new Map((pkg.tags ?? []).map((t) => [t.id, t]));
    const boardMap = new Map((pkg.boards ?? []).map((b) => [b.id, b]));
    const streamMap = new Map((pkg.daily_streams ?? []).map((s) => [s.id, s]));

    const applied = {
      cards_added: 0,
      cards_updated: 0,
      tags_added: 0,
      tags_updated: 0,
      card_tags_added: 0,
      links_added: 0,
      board_cards_added: 0,
      tags_merged: 0,
      board_cards_skipped: 0,
      boards_created: 0,
      daily_streams_added: 0,
      daily_streams_updated: 0,
      daily_stream_cards_added: 0,
      links_updated: 0,
      mindmaps_applied: 0,
      sketch_boards_applied: 0,
      sketch_edges_skipped: 0,
      tombstones_applied: 0,
    };

    await db.transaction(
      "rw",
      [
        db.cards,
        db.tags,
        db.tag_aliases,
        db.card_tags,
        db.links,
        db.boards,
        db.board_cards,
        db.board_groups,
        db.board_notes,
        db.board_sketch_nodes,
        db.board_sketch_edges,
        db.daily_streams,
        db.daily_stream_cards,
        db.mind_nodes,
        db.sync_tombstones,
      ],
      async () => {
        const createdBoardsInTx = new Set<string>();
        // 1. 依拓撲順序新增標籤並處理同層同名合併
        const tagRemap = new Map<string, string>();
        const existingTags = await db.tags.toArray();
        const knownTagIds = new Set(existingTags.map((t) => t.id));
        const pendingTags = (payload.tag_ids_to_add ?? [])
          .map((tid) => tagMap.get(tid))
          .filter((t): t is Tag => Boolean(t));

        while (pendingTags.length > 0) {
          const ready = pendingTags.filter((t) => !t.parent_id || knownTagIds.has(t.parent_id));
          const currentBatch = ready.length > 0 ? ready : pendingTags;
          for (const t of currentBatch) {
            const axisVal = this.normalizeAxis(t.axis);
            const parentId = t.parent_id ? (tagRemap.get(t.parent_id) ?? t.parent_id) : null;
            const allNow = await db.tags.toArray();
            const dup = allNow.find((row) =>
              parentId !== null
                ? row.parent_id === parentId && row.name === t.name
                : row.parent_id === null &&
                  this.normalizeAxis(row.axis) === axisVal &&
                  (row.facet || "") === (t.facet || "") &&
                  row.name === t.name,
            );
            if (dup) {
              if (dup.id !== t.id) {
                tagRemap.set(t.id, dup.id);
                applied.tags_merged++;
              }
            } else if (!(await db.tags.get(t.id))) {
              await db.tags.add({
                id: t.id,
                name: t.name,
                axis: axisVal,
                facet: t.facet ?? null,
                definition: t.definition ?? "",
                parent_id: parentId,
              });
              applied.tags_added++;
            }
            const targetTagId = tagRemap.get(t.id) ?? t.id;
            for (const a of t.aliases ?? []) {
              const aliasExists = await db.tag_aliases
                .filter((ar) => ar.alias.toLowerCase() === a.toLowerCase())
                .first();
              if (!aliasExists) {
                await db.tag_aliases.add({ tag_id: targetTagId, alias: a });
              }
            }
            knownTagIds.add(t.id);
          }
          const batchIds = new Set(currentBatch.map((t) => t.id));
          const remaining = pendingTags.filter((t) => !batchIds.has(t.id));
          pendingTags.length = 0;
          pendingTags.push(...remaining);
        }

        // 2. 新增卡片
        for (const cid of payload.card_ids_to_add ?? []) {
          const c = cardMap.get(cid);
          if (c && !(await db.cards.get(c.id))) {
            await db.cards.add({
              id: c.id,
              title: c.title,
              body: c.body,
              card_type: c.card_type ?? "untyped",
              curation_status: c.curation_status ?? "inbox",
              sources: Array.isArray(c.sources) ? c.sources : [],
              created_at: c.created_at || utcNow(),
              updated_at: c.updated_at || utcNow(),
            });
            applied.cards_added++;
          }
        }

        // 3. 更新卡片（強制驗證比對當下的樂觀鎖時間戳；若封包無 sources 欄位，保留本機既有 sources，絕不抹除）
        for (const cid of payload.card_ids_to_update ?? []) {
          const c = cardMap.get(cid);
          if (!c) continue;
          const seen = payload.card_expected_updated_at?.[cid];
          if (seen === undefined) {
            throw new ApiError("VALIDATION_ERROR", "套用卡片更新時缺少比對當下的時間戳", 422, { card_id: cid });
          }
          const existing = await db.cards.get(cid);
          if (!existing) {
            throw new ApiError("NOT_FOUND", "要更新的卡片在本地已不存在", 404, { card_id: cid });
          }
          if (existing.updated_at !== seen) {
            throw new ApiError("STALE_VERSION", `卡片「${existing.title || cid}」在比對差異後又被修改過`, 409, {
              card_id: cid,
            });
          }
          await db.cards.put({
            id: c.id,
            title: c.title,
            body: c.body,
            card_type: c.card_type ?? existing.card_type ?? "untyped",
            curation_status: c.curation_status ?? existing.curation_status ?? "inbox",
            sources: Array.isArray(c.sources) ? c.sources : (existing.sources ?? []),
            created_at: existing.created_at || c.created_at || utcNow(),
            updated_at: c.updated_at || utcNow(),
          });
          applied.cards_updated++;
        }

        // 4. 追加卡片標籤關聯（僅在卡片與標籤皆存在時寫入）
        for (const ct of payload.card_tags_to_add ?? []) {
          const tagId = tagRemap.get(ct.tag_id) ?? ct.tag_id;
          if ((await db.cards.get(ct.card_id)) && (await db.tags.get(tagId))) {
            const exists = await db.card_tags.where({ card_id: ct.card_id, tag_id: tagId }).first();
            if (!exists) {
              await db.card_tags.add({ card_id: ct.card_id, tag_id: tagId });
              await clearTombstone("card_tag", `${ct.card_id}|${tagId}`);
              applied.card_tags_added++;
            }
          }
        }

        // 5. 追加與更新語意連結（僅在雙端卡片皆存在時寫入）
        for (const l of payload.links_to_add ?? []) {
          const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type as string);
          const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
          if (sId !== tId && (await db.cards.get(sId)) && (await db.cards.get(tId))) {
            const exists = await db.links
              .filter((row) => row.source_id === sId && row.target_id === tId && row.relation_type === relation_type)
              .first();
            if (!exists) {
              await db.links.add({
                source_id: sId,
                target_id: tId,
                relation_type,
                status: forceHypothesis ? "hypothesis" : l.status || "confirmed",
                reason: l.reason ?? "",
              });
              await clearTombstone("link", `${sId}|${tId}|${relation_type}`);
              applied.links_added++;
            }
          }
        }
        for (const l of payload.links_to_update ?? []) {
          const { relation_type, forceHypothesis } = this.upgradeRelationType(l.relation_type as string);
          const [sId, tId] = this.canonicalEndpoints(relation_type, l.source_id, l.target_id);
          const existing = await db.links
            .filter((row) => row.source_id === sId && row.target_id === tId && row.relation_type === relation_type)
            .first();
          if (existing && existing.id !== undefined) {
            await db.links.update(existing.id, {
              status: forceHypothesis ? "hypothesis" : l.status || "confirmed",
              reason: (l.reason ?? "").trim(),
            });
            await clearTombstone("link", `${sId}|${tId}|${relation_type}`);
            applied.links_updated++;
          }
        }

        // 6. 追加白板放置關係（自動補建缺失白板，並略過未勾選的卡片）
        const pkgBoardCardMap = new Map(
          (pkg.board_cards ?? []).map((b) => [`${b.board_id}:${b.card_id}`, b]),
        );
        // 補建的白板若在封包裡是問題白板，一併帶上母子結構，側欄才掛得回樹上
        const pkgQuestionMap = new Map<string, BoardQuestion>(
          (pkg.board_questions ?? []).map(({ board_id, ...q }) => [board_id, q] as [string, BoardQuestion]),
        );
        for (const bc of payload.board_cards_to_add ?? []) {
          if (!(await db.cards.get(bc.card_id))) continue;
          const exists = await db.board_cards.where({ board_id: bc.board_id, card_id: bc.card_id }).first();
          if (exists) continue;

          if (!(await db.boards.get(bc.board_id))) {
            const srcBoard = boardMap.get(bc.board_id);
            if (!srcBoard) {
              applied.board_cards_skipped++;
              continue;
            }
            const now = utcNow();
            await db.boards.add({
              id: bc.board_id,
              name: srcBoard.name,
              kind: srcBoard.kind ?? "board",
              created_at: now,
              updated_at: now,
              question: pkgQuestionMap.get(bc.board_id) ?? null,
            });
            createdBoardsInTx.add(bc.board_id);
            applied.boards_created++;
          }

          const pos = pkgBoardCardMap.get(`${bc.board_id}:${bc.card_id}`);
          await db.board_cards.add({
            board_id: bc.board_id,
            card_id: bc.card_id,
            x: pos?.x ?? 100,
            y: pos?.y ?? 100,
            w: pos?.w ?? 280,
            h: pos?.h ?? null,
            z: 0,
          });
          await clearTombstone("board_card", `${bc.board_id}|${bc.card_id}`);
          applied.board_cards_added++;
        }

        // 7. 追加與更新日誌主題串與卡片綁定
        for (const sid of payload.daily_stream_ids_to_add ?? []) {
          const s = streamMap.get(sid);
          if (!s || (await db.daily_streams.get(s.id))) continue;
          validateDailyStreamInvariants(s);
          const sameDay = await db.daily_streams.where("day").equals(s.day).toArray();
          const posConflict = sameDay.some((row) => row.position === s.position);
          const pos = posConflict
            ? sameDay.reduce((m, row) => Math.max(m, row.position), -1) + 1
            : s.position;
          const convCid =
            s.converted_card_id && (await db.cards.get(s.converted_card_id)) ? s.converted_card_id : null;
          await db.daily_streams.add({
            id: s.id,
            day: s.day,
            position: pos,
            kind: s.kind,
            title: s.title,
            status: s.status,
            recall_text: s.recall_text,
            review_text: s.review_text,
            peeked_at: s.peeked_at,
            unlocked_at: s.unlocked_at,
            converted_card_id: convCid,
            created_at: s.created_at,
            updated_at: s.updated_at,
          });
          applied.daily_streams_added++;
        }

        for (const sid of payload.daily_stream_ids_to_update ?? []) {
          const s = streamMap.get(sid);
          if (!s) continue;
          validateDailyStreamInvariants(s);
          const seen = payload.daily_stream_expected_updated_at?.[s.id];
          if (seen === undefined) {
            throw new ApiError("VALIDATION_ERROR", "套用日誌更新時缺少比對當下的時間戳", 422, { stream_id: s.id });
          }
          const existing = await db.daily_streams.get(s.id);
          if (!existing) {
            throw new ApiError("NOT_FOUND", "要更新的日誌在本地已不存在", 404, { stream_id: s.id });
          }
          if (existing.updated_at !== seen) {
            throw new ApiError("STALE_VERSION", "這則日誌在比對差異後又被修改過", 409, { stream_id: s.id });
          }
          const convCid =
            s.converted_card_id && (await db.cards.get(s.converted_card_id))
              ? s.converted_card_id
              : existing.converted_card_id;
          await db.daily_streams.put({
            ...existing,
            title: s.title,
            status: s.status,
            recall_text: s.recall_text,
            review_text: s.review_text,
            peeked_at: s.peeked_at,
            unlocked_at: s.unlocked_at,
            converted_card_id: convCid,
            updated_at: s.updated_at,
          });
          applied.daily_streams_updated++;
        }

        for (const b of payload.daily_stream_cards_to_add ?? []) {
          if ((await db.daily_streams.get(b.stream_id)) && (await db.cards.get(b.card_id))) {
            const exists = await db.daily_stream_cards
              .where({ stream_id: b.stream_id, card_id: b.card_id })
              .first();
            if (!exists) {
              await db.daily_stream_cards.add({
                stream_id: b.stream_id,
                card_id: b.card_id,
                created_at: b.created_at || utcNow(),
              });
              await clearTombstone("daily_stream_card", `${b.stream_id}|${b.card_id}`);
              applied.daily_stream_cards_added++;
            }
          }
        }

        // 8. 整張白板心智圖原子合併
        const pkgMnByBoard = new Map<string, MindNodeSyncItem[]>();
        for (const mn of pkg.mind_nodes ?? []) {
          const list = pkgMnByBoard.get(mn.board_id) ?? [];
          list.push(mn);
          pkgMnByBoard.set(mn.board_id, list);
        }
        for (const bid of Array.from(new Set(payload.mindmap_board_ids_to_apply ?? []))) {
          const incomingNodes = pkgMnByBoard.get(bid) ?? [];
          assertMindNodesAcyclic(incomingNodes);
          const seenTs = payload.mindmap_expected_updated_at?.[bid];
          if (seenTs === undefined) {
            throw new ApiError("VALIDATION_ERROR", "套用心智圖更新時缺少比對當下的時間戳", 422, { board_id: bid });
          }
          const boardRow = await db.boards.get(bid);
          const curNodes = await db.mind_nodes.where("board_id").equals(bid).toArray();
          let curTs = "";
          for (const n of curNodes) {
            if (!curTs || isoGt(n.updated_at, curTs)) curTs = n.updated_at;
          }
          if (!curTs && boardRow && seenTs !== "") curTs = boardRow.updated_at ?? "";
          if (curTs !== seenTs) {
            throw new ApiError("STALE_VERSION", `白板「${boardRow?.name ?? bid}」的心智圖在比對差異後又被修改過`, 409, {
              board_id: bid,
            });
          }

          const srcB = boardMap.get(bid);
          if (!boardRow) {
            if (!srcB) {
              throw new ApiError("NOT_FOUND", "封包中找不到該心智圖所屬的白板資訊", 404, { board_id: bid });
            }
            const now = utcNow();
            await db.boards.add({
              id: bid,
              name: srcB.name,
              kind: srcB.kind ?? "board",
              mindmap_title: srcB.mindmap_title ?? "",
              created_at: now,
              updated_at: now,
              question: null,
            });
            createdBoardsInTx.add(bid);
            applied.boards_created++;
          } else if (srcB && srcB.mindmap_title !== undefined) {
            await db.boards.update(bid, { mindmap_title: srcB.mindmap_title, updated_at: utcNow() });
          }

          const existingSnaps = new Map(curNodes.map((n) => [n.id, n.ref_title_snapshot]));
          await db.mind_nodes.where("board_id").equals(bid).delete();
          for (const mn of incomingNodes) {
            let snap = mn.ref_title_snapshot;
            if (mn.type === "card" && mn.ref_id) {
              const liveCard = await db.cards.get(mn.ref_id);
              if (liveCard) snap = liveCard.title;
              else if (existingSnaps.get(mn.id)) snap = existingSnaps.get(mn.id)!;
            } else if (mn.type === "board" && mn.ref_id) {
              const liveBoard = await db.boards.get(mn.ref_id);
              if (liveBoard) snap = liveBoard.name;
              else if (existingSnaps.get(mn.id)) snap = existingSnaps.get(mn.id)!;
            }
            await db.mind_nodes.add({
              id: mn.id,
              board_id: bid,
              parent_id: mn.parent_id,
              sort_order: mn.sort_order,
              type: mn.type,
              text: mn.text,
              edge_label: mn.edge_label,
              ref_id: mn.type === "text" ? null : mn.ref_id,
              ref_title_snapshot: snap,
              collapsed: mn.collapsed,
              created_at: mn.created_at,
              updated_at: mn.updated_at,
            });
          }
          const parentKeys = new Set<string | null>(incomingNodes.map((n) => n.parent_id));
          for (const pId of parentKeys) {
            await this.normalizeDexieMindSiblings(bid, pId);
          }
          applied.mindmaps_applied++;
        }

        // 8b. 自由心智圖＋分組框＋便利貼原子合併（方案 2B／方案 B1）：不動正式 board_cards 與語意 links
        if (payload.sketch_board_ids_to_apply && payload.sketch_board_ids_to_apply.length > 0) {
          if (!Array.isArray(pkg.board_sketch_nodes) || !Array.isArray(pkg.board_sketch_edges)) {
            throw new ApiError("VALIDATION_ERROR", "封包缺少 board_sketch_nodes／board_sketch_edges，無法套用想法草稿更新", 422);
          }
          const pkgSnByB = new Map<string, BoardSketchNode[]>();
          for (const sn of pkg.board_sketch_nodes) {
            const list = pkgSnByB.get(sn.board_id) ?? [];
            list.push(sn);
            pkgSnByB.set(sn.board_id, list);
          }
          const pkgSeByB = new Map<string, BoardSketchEdge[]>();
          for (const se of pkg.board_sketch_edges) {
            const list = pkgSeByB.get(se.board_id) ?? [];
            list.push(se);
            pkgSeByB.set(se.board_id, list);
          }
          const pkgBgByB = new Map<string, BoardGroup[]>();
          for (const bg of pkg.board_groups ?? []) {
            const list = pkgBgByB.get(bg.board_id) ?? [];
            list.push(bg);
            pkgBgByB.set(bg.board_id, list);
          }
          const pkgBnByB = new Map<string, BoardNote[]>();
          for (const bn of pkg.board_notes ?? []) {
            const list = pkgBnByB.get(bn.board_id) ?? [];
            list.push(bn);
            pkgBnByB.set(bn.board_id, list);
          }

          for (const bid of Array.from(new Set(payload.sketch_board_ids_to_apply))) {
            const seenVer = payload.sketch_expected_versions?.[bid];
            if (seenVer === undefined) {
              throw new ApiError(
                "VALIDATION_ERROR",
                "套用想法草稿更新時缺少比對當下的版本簽章，請重新拉取比對差異後再套用",
                422,
                { board_id: bid },
              );
            }
            const boardRow = await db.boards.get(bid);
            let curVer = "";
            if (boardRow && !createdBoardsInTx.has(bid)) {
              const [curNodes, curEdges, curGroups, curNotes] = await Promise.all([
                db.board_sketch_nodes.where("board_id").equals(bid).toArray(),
                db.board_sketch_edges.where("board_id").equals(bid).toArray(),
                db.board_groups.where("board_id").equals(bid).toArray(),
                db.board_notes.where("board_id").equals(bid).toArray(),
              ]);
              curVer = sketchBundleVersion(boardRow.kind ?? "board", curNodes, curEdges, curGroups, curNotes);
            }
            if (curVer !== seenVer) {
              throw new ApiError(
                "STALE_VERSION",
                `白板「${boardRow?.name ?? bid}」的想法草稿／分組框／便利貼在比對差異後又被修改過，請重新拉取比對差異後再套用`,
                409,
                { board_id: bid },
              );
            }

            const srcB = boardMap.get(bid);
            const now = utcNow();
            if (!boardRow) {
              if (!srcB) {
                throw new ApiError("NOT_FOUND", "封包中找不到該想法草稿所屬的白板資訊", 404, { board_id: bid });
              }
              await db.boards.add({
                id: bid,
                name: srcB.name,
                kind: srcB.kind ?? "board",
                mindmap_title: srcB.mindmap_title ?? "",
                created_at: now,
                updated_at: now,
                question: null,
              });
              createdBoardsInTx.add(bid);
              applied.boards_created++;
            } else if (srcB && (srcB.kind ?? "board") === "sketch" && (boardRow.kind ?? "board") === "sketch") {
              await db.boards.update(bid, { name: srcB.name, updated_at: now });
            } else {
              await db.boards.update(bid, { updated_at: now });
            }

            await db.board_sketch_edges.where("board_id").equals(bid).delete();
            await db.board_sketch_nodes.where("board_id").equals(bid).delete();
            await db.board_groups.where("board_id").equals(bid).delete();
            const hasNotesInPkg = Array.isArray(pkg.board_notes);
            if (hasNotesInPkg) {
              await db.board_notes.where("board_id").equals(bid).delete();
            }

            const inGroups = pkgBgByB.get(bid) ?? [];
            for (const g of inGroups) {
              await db.board_groups.put({
                id: g.id,
                board_id: bid,
                label: g.label,
                x: g.x,
                y: g.y,
                w: g.w,
                h: g.h,
                color: g.color,
                created_at: g.created_at || now,
              });
            }
            if (hasNotesInPkg) {
              for (const n of pkgBnByB.get(bid) ?? []) {
                await db.board_notes.put({
                  id: n.id,
                  board_id: bid,
                  text: n.text,
                  x: n.x,
                  y: n.y,
                  w: n.w,
                  h: n.h ?? 420,
                  color: n.color,
                  created_at: n.created_at || now,
                });
              }
            }

            const inNodes = pkgSnByB.get(bid) ?? [];
            for (const sn of inNodes) {
              await db.board_sketch_nodes.put({
                id: sn.id,
                board_id: bid,
                text: sn.text,
                role: sn.role,
                style: sn.style,
                color: sn.color,
                done: sn.done ? 1 : 0,
                x: sn.x,
                y: sn.y,
                w: sn.w,
                h: sn.h,
                created_at: sn.created_at || now,
                updated_at: sn.updated_at || now,
              });
            }

            const validSketch = new Set(inNodes.map((n) => n.id));
            const validGroups = new Set(inGroups.map((g) => g.id));
            const bcRows = await db.board_cards.where("board_id").equals(bid).toArray();
            const validCards = new Set(bcRows.map((r) => r.card_id));
            for (const se of pkgSeByB.get(bid) ?? []) {
              const okEndpoint = (k: SketchEndpointKind, eid: string) =>
                (k === "sketch" && validSketch.has(eid)) ||
                (k === "group" && validGroups.has(eid)) ||
                (k === "card" && validCards.has(eid));
              if (!okEndpoint(se.source_kind, se.source_id) || !okEndpoint(se.target_kind, se.target_id)) {
                applied.sketch_edges_skipped++;
                continue;
              }
              await db.board_sketch_edges.put({
                id: se.id,
                board_id: bid,
                source_kind: se.source_kind,
                source_id: se.source_id,
                target_kind: se.target_kind,
                target_id: se.target_id,
                line_style: se.line_style,
                label: se.label,
                created_at: se.created_at || now,
                updated_at: se.updated_at || now,
              });
            }
            applied.sketch_boards_applied++;
          }
        }

        // 9. 刪除紀錄（B2）依子到父順序套用
        const tbOrder: Record<TombstoneEntityType, number> = {
          daily_stream_card: 0,
          daily_stream: 1,
          board_card: 2,
          card_tag: 3,
          link: 4,
          card: 5,
          tag: 6,
          board: 7,
        };
        const sortedTbs = [...(payload.tombstones_to_apply ?? [])].sort(
          (a, b) => tbOrder[a.entity_type] - tbOrder[b.entity_type],
        );
        for (const tb of sortedTbs) {
          let removed = false;
          if (tb.entity_type === "daily_stream_card") {
            const [sid, cid] = tb.entity_key.split("|");
            if (sid && cid) {
              removed = (await db.daily_stream_cards.where({ stream_id: sid, card_id: cid }).delete()) > 0;
            }
          } else if (tb.entity_type === "daily_stream") {
            if (await db.daily_streams.get(tb.entity_key)) {
              await db.daily_streams.delete(tb.entity_key);
              await db.daily_stream_cards.where("stream_id").equals(tb.entity_key).delete();
              removed = true;
            }
          } else if (tb.entity_type === "board_card") {
            const [bid, cid] = tb.entity_key.split("|");
            if (bid && cid) {
              removed = (await db.board_cards.where({ board_id: bid, card_id: cid }).delete()) > 0;
              await db.board_sketch_edges
                .where("board_id")
                .equals(bid)
                .filter(
                  (e) =>
                    (e.source_kind === "card" && e.source_id === cid) ||
                    (e.target_kind === "card" && e.target_id === cid),
                )
                .delete();
            }
          } else if (tb.entity_type === "card_tag") {
            const [cid, tid] = tb.entity_key.split("|");
            if (cid && tid) {
              removed = (await db.card_tags.where({ card_id: cid, tag_id: tid }).delete()) > 0;
            }
          } else if (tb.entity_type === "link") {
            const [s, t, r] = tb.entity_key.split("|");
            if (s && t && r) {
              const normRel = this.upgradeRelationType(r).relation_type;
              const [cs, ct] = this.canonicalEndpoints(normRel, s, t);
              removed =
                (await db.links
                  .filter((row) => {
                    const rr = this.upgradeRelationType(row.relation_type).relation_type;
                    const [rs, rt] = this.canonicalEndpoints(rr, row.source_id, row.target_id);
                    return rr === normRel && rs === cs && rt === ct;
                  })
                  .delete()) > 0;
            }
          } else if (tb.entity_type === "card") {
            const c = await db.cards.get(tb.entity_key);
            if (c) {
              await db.mind_nodes
                .where("ref_id")
                .equals(tb.entity_key)
                .modify((n) => {
                  if (n.type === "card") n.ref_title_snapshot = c.title;
                });
              await db.cards.delete(tb.entity_key);
              await db.card_tags.where("card_id").equals(tb.entity_key).delete();
              await db.links.filter((l) => l.source_id === tb.entity_key || l.target_id === tb.entity_key).delete();
              await db.board_cards.where("card_id").equals(tb.entity_key).delete();
              await db.board_sketch_edges
                .filter(
                  (e) =>
                    (e.source_kind === "card" && e.source_id === tb.entity_key) ||
                    (e.target_kind === "card" && e.target_id === tb.entity_key),
                )
                .delete();
              await db.daily_stream_cards.where("card_id").equals(tb.entity_key).delete();
              await db.daily_streams
                .filter((s) => s.converted_card_id === tb.entity_key)
                .modify({ converted_card_id: null });
              removed = true;
            }
          } else if (tb.entity_type === "tag") {
            const t = await db.tags.get(tb.entity_key);
            if (t) {
              await db.tags.where("parent_id").equals(tb.entity_key).modify({ parent_id: t.parent_id });
              if (t.parent_id) {
                const cts = await db.card_tags.where("tag_id").equals(tb.entity_key).toArray();
                for (const ct of cts) {
                  const hasParent = await db.card_tags.where({ card_id: ct.card_id, tag_id: t.parent_id }).first();
                  if (!hasParent) await db.card_tags.add({ card_id: ct.card_id, tag_id: t.parent_id });
                }
              }
              await db.card_tags.where("tag_id").equals(tb.entity_key).delete();
              await db.tag_aliases.where("tag_id").equals(tb.entity_key).delete();
              await db.tags.delete(tb.entity_key);
              removed = true;
            }
          } else if (tb.entity_type === "board") {
            const b = await db.boards.get(tb.entity_key);
            if (b) {
              const childQ = await db.boards.filter((row) => row.question?.parent_board_id === tb.entity_key).count();
              if (childQ > 0) {
                throw new ApiError("IN_USE", `白板「${b.name}」底下仍有子問題白板，無法同步刪除`, 409, {
                  board_id: tb.entity_key,
                });
              }
              await db.mind_nodes
                .where("ref_id")
                .equals(tb.entity_key)
                .modify((n) => {
                  if (n.type === "board") n.ref_title_snapshot = b.name;
                });
              await db.boards.delete(tb.entity_key);
              await db.board_cards.where("board_id").equals(tb.entity_key).delete();
              await db.board_groups.where("board_id").equals(tb.entity_key).delete();
              await db.board_notes.where("board_id").equals(tb.entity_key).delete();
              await db.board_sketch_edges.where("board_id").equals(tb.entity_key).delete();
              await db.board_sketch_nodes.where("board_id").equals(tb.entity_key).delete();
              await db.mind_nodes.where("board_id").equals(tb.entity_key).delete();
              removed = true;
            }
          }
          await recordTombstone(tb.entity_type, tb.entity_key, tb.label_snapshot, tb.deleted_at);
          if (removed) applied.tombstones_applied++;
        }
      },
    );

    return { applied };
  }

  // 媒體存取（若 file.type 為空，依檔頭魔術位元組／副檔名推斷 MIME，避免後續 Drive 上傳失敗）
  async uploadMedia(file: File): Promise<MediaInfo> {
    const mid = newId();
    const mime = await resolveUploadMime(file);
    const kind: "image" | "video" = mime.startsWith("video/") ? "video" : "image";
    await db.media.add({
      id: mid,
      kind,
      mime,
      byte_size: file.size,
      data_blob: file,
      created_at: utcNow(),
    });
    return {
      id: mid,
      kind,
      mime,
      byte_size: file.size,
      width: null,
      height: null,
    };
  }

  async mediaInfo(id: string): Promise<MediaInfo> {
    const m = await db.media.get(id);
    if (!m) throw new ApiError("NOT_FOUND", "媒體檔案不存在", 404);
    return {
      id: m.id,
      kind: m.kind,
      mime: m.mime,
      byte_size: m.byte_size,
      width: null,
      height: null,
    };
  }

  // 供 Google Drive 雲端同步讀取 iPad 本機 IndexedDB 儲存的媒體二進位檔
  async getMediaBlob(id: string): Promise<Blob | null> {
    const m = await db.media.get(id);
    return m?.data_blob ?? null;
  }

  // ---- iPad 同步基準線（存於 IndexedDB sync_meta，並自動遷移舊版 localStorage 快照） ----
  async getSyncBaseline<T = unknown>(): Promise<T | null> {
    const row = await db.sync_meta.get("ipad_sync_baseline");
    if (row && row.value) return row.value as T;
    try {
      const legacyRaw = localStorage.getItem("cardboard:ipad-sync-baseline");
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as T;
        await db.sync_meta.put({ key: "ipad_sync_baseline", value: parsed });
        localStorage.removeItem("cardboard:ipad-sync-baseline");
        return parsed;
      }
    } catch {
      /* 忽略舊版 localStorage 損毀或存取限制 */
    }
    return null;
  }

  async setSyncBaseline(baseline: unknown): Promise<void> {
    await db.sync_meta.put({ key: "ipad_sync_baseline", value: baseline });
    try {
      localStorage.removeItem("cardboard:ipad-sync-baseline");
    } catch {
      /* 忽略 localStorage 存取限制 */
    }
  }

  async clearSyncBaseline(): Promise<void> {
    await db.sync_meta.delete("ipad_sync_baseline");
    try {
      localStorage.removeItem("cardboard:ipad-sync-baseline");
    } catch {
      /* 忽略 localStorage 存取限制 */
    }
  }

  async cleanupMedia(): Promise<CleanupResult> {
    return { dry_run: true, orphans: [], stray_files: [] };
  }

  async getConceptGraph(): Promise<ConceptGraphResponse> {
    return { nodes: [], edges: [], hidden_edges: [] };
  }

  // ---- 行動軌跡與統計（僅電腦端 SQLite，Dexie 端大聲報錯避免靜默穿透） ----
  private activityUnsupported(): never {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "此功能僅電腦端可用", 400);
  }
  async getActivitySummary(): Promise<never> {
    return this.activityUnsupported();
  }
  async getActivityFlashback(): Promise<never> {
    return this.activityUnsupported();
  }
  async listActivityPlans(): Promise<never> {
    return this.activityUnsupported();
  }
  async createActivityPlan(): Promise<never> {
    return this.activityUnsupported();
  }
  async patchActivityPlan(): Promise<never> {
    return this.activityUnsupported();
  }
  async resetActivityPlan(): Promise<never> {
    return this.activityUnsupported();
  }
  async resetAllActivityPlans(): Promise<never> {
    return this.activityUnsupported();
  }
  async deleteActivityPlan(): Promise<never> {
    return this.activityUnsupported();
  }
  async listActivityTasks(): Promise<never> {
    return this.activityUnsupported();
  }
  async createActivityTask(): Promise<never> {
    return this.activityUnsupported();
  }
  async patchActivityTask(): Promise<never> {
    return this.activityUnsupported();
  }
  async deleteActivityTask(): Promise<never> {
    return this.activityUnsupported();
  }
  async createActivityRoutine(): Promise<never> {
    return this.activityUnsupported();
  }
  async patchActivityRoutine(): Promise<never> {
    return this.activityUnsupported();
  }
  async toggleActivityRoutine(): Promise<never> {
    return this.activityUnsupported();
  }
  async deleteActivityRoutine(): Promise<never> {
    return this.activityUnsupported();
  }
  async listDueActivityReminders(): Promise<never> {
    return this.activityUnsupported();
  }

  // ---- 3D 解剖標記點（僅電腦端 SQLite，Dexie 端大聲報錯避免靜默穿透 Proxy） ----
  private anatomyUnsupported(): never {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "3D 解剖 SQLite 同步僅電腦端可用", 400);
  }
  async listAnatomyPins(): Promise<never> {
    return this.anatomyUnsupported();
  }
  async upsertAnatomyPin(): Promise<never> {
    return this.anatomyUnsupported();
  }
  async deleteAnatomyPin(): Promise<never> {
    return this.anatomyUnsupported();
  }
  async importAnatomyPins(): Promise<never> {
    return this.anatomyUnsupported();
  }

  // ---- 橋樑詞關係句型與評估（第一版僅電腦端 SQLite 支援，Dexie 讀取回空、寫入大聲報錯） ----
  // @depends-on: ./driver.ts::StorageDriver
  // assumption: 關係句型與紀錄不納入同步封包與 Dexie，此處攔截呼叫避免 api Proxy 落回 httpApi
  // if broken: 若未來納入同步與 Dexie 表，需移除此 stub 並改讀寫 IndexedDB
  async listRelationPatterns(): Promise<{ patterns: RelationPattern[] }> {
    return { patterns: [] };
  }

  async createRelationPattern(_body: RelationPatternCreate): Promise<RelationPattern> {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "此功能僅電腦端可用", 400);
  }

  async patchRelationPattern(_id: string, _patch: RelationPatternPatch): Promise<RelationPattern> {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "此功能僅電腦端可用", 400);
  }

  async deleteRelationPattern(_id: string): Promise<{ deleted: boolean }> {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "此功能僅電腦端可用", 400);
  }

  async getCardRelation(_card_id: string): Promise<{ relation: CardRelation | null }> {
    return { relation: null };
  }

  async putCardRelation(_card_id: string, _body: CardRelationPut): Promise<{ relation: CardRelation }> {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "此功能僅電腦端可用", 400);
  }

  async deleteCardRelation(_card_id: string): Promise<{ removed: boolean }> {
    throw new ApiError("UNSUPPORTED_ON_DEXIE", "此功能僅電腦端可用", 400);
  }

  async getRelationsReport(): Promise<RelationsReport> {
    return { total_cards: 0, bridges: [], inconsistencies: [], candidates: [] };
  }

  // 電腦端專屬檔案連動與磁碟操作存根（fail-loud，阻斷靜默穿透）
  async writeCardFile(): Promise<never> {
    throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境不支援寫入本機檔案", 400);
  }
  async readCardFile(): Promise<never> {
    throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境不支援讀取本機檔案", 400);
  }
  async listCardFileBackups(_id: string): Promise<{ backups: { filename: string; time: string }[] }> {
    return { backups: [] };
  }
  async restoreCardFileBackup(_id: string, _backup_filename?: string): Promise<never> {
    throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境不支援還原實體檔案備份", 400);
  }
  async syncSaveToFile(): Promise<never> {
    throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境不支援儲存至本機檔案系統", 400);
  }
  async syncOverwrite(): Promise<never> {
    throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境請使用本機 IndexedDB 覆蓋匯入", 400);
  }
  async pickSystemFile(): Promise<never> {
    throw new ApiError("FILE_OPERATION_ERROR", "純前端靜態環境（GitHub Pages）不支援瀏覽選取本機實體檔案", 400);
  }

  // ---- 文獻庫、收藏夾、卡片引用與白板文獻節點（Dexie 版，契約與驗證規則對齊後端 literature.py／boards.py）----
  private async missingMediaIds(body: string): Promise<string[]> {
    const ids = extractMediaIds(body ?? "");
    const missing: string[] = [];
    for (const mid of ids) {
      const found = await db.media.get(mid);
      if (!found) missing.push(mid);
    }
    return missing;
  }

  private async buildLiteratureDetail(literatureId: string): Promise<Literature> {
    const row = await db.literature.get(literatureId);
    if (!row) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id: literatureId });

    const citRows = await db.card_literature.where("literature_id").equals(literatureId).toArray();
    const citations: LiteratureCitation[] = [];
    for (const cit of citRows) {
      const card = await db.cards.get(cit.card_id);
      if (!card) continue;
      citations.push({
        id: cit.id,
        card_id: cit.card_id,
        card_title: card.title,
        locator: cit.locator,
      });
    }
    citations.sort((a, b) => a.card_title.localeCompare(b.card_title) || a.locator.localeCompare(b.locator));

    const memRows = await db.literature_collection_items.where("literature_id").equals(literatureId).toArray();
    const collections: { id: string; name: string }[] = [];
    for (const m of memRows) {
      const col = await db.literature_collections.get(m.collection_id);
      if (col) collections.push({ id: col.id, name: col.name });
    }
    collections.sort((a, b) => a.name.localeCompare(b.name));

    const missing = await this.missingMediaIds(row.body);
    return {
      ...row,
      citations,
      collections,
      warnings: missing.length > 0 ? [{ code: "MISSING_MEDIA", ids: missing }] : [],
    };
  }

  private async computeLiteratureDeleteImpact(literatureId: string): Promise<LiteratureDeleteImpact> {
    const row = await db.literature.get(literatureId);
    if (!row) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id: literatureId });

    const citRows = await db.card_literature.where("literature_id").equals(literatureId).toArray();
    const cardIds = new Set(citRows.map((c) => c.card_id));
    const placements = await db.board_literatures.where("literature_id").equals(literatureId).toArray();
    const boardNames: string[] = [];
    for (const p of placements) {
      const b = await db.boards.get(p.board_id);
      if (b) boardNames.push(b.name);
    }
    boardNames.sort((a, b) => a.localeCompare(b));
    return {
      card_count: cardIds.size,
      citation_count: citRows.length,
      board_count: boardNames.length,
      board_names: boardNames,
    };
  }

  private async buildBoardLiterature(bl: SyncBoardLiteratureItem): Promise<BoardLiterature> {
    const lit = await db.literature.get(bl.literature_id);
    if (!lit) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id: bl.literature_id });
    return {
      literature_id: bl.literature_id,
      x: bl.x,
      y: bl.y,
      w: bl.w,
      h: bl.h,
      z: bl.z,
      title: lit.title,
      author: lit.author,
      snippet: lit.body.slice(0, 300),
      updated_at: lit.updated_at,
    };
  }

  async listLiterature(p: {
    q?: string;
    collection_id?: string;
    uncited?: boolean;
    limit?: number;
  }): Promise<{ items: LiteratureSummary[] }> {
    const q = p.q?.trim().toLowerCase() ?? "";
    const limit = Math.min(200, Math.max(1, p.limit ?? 50));

    let allowedIds: Set<string> | null = null;
    if (p.collection_id) {
      const col = await db.literature_collections.get(p.collection_id);
      if (!col) throw new ApiError("NOT_FOUND", "收藏夾不存在", 404, { collection_id: p.collection_id });
      const members = await db.literature_collection_items.where("collection_id").equals(p.collection_id).toArray();
      allowedIds = new Set(members.map((m) => m.literature_id));
    }

    const allCitations = await db.card_literature.toArray();
    const citedCardsByLit = new Map<string, Set<string>>();
    for (const cit of allCitations) {
      let s = citedCardsByLit.get(cit.literature_id);
      if (!s) {
        s = new Set<string>();
        citedCardsByLit.set(cit.literature_id, s);
      }
      s.add(cit.card_id);
    }

    let rows = await db.literature.toArray();
    if (allowedIds !== null) {
      rows = rows.filter((r) => allowedIds!.has(r.id));
    }
    if (p.uncited) {
      rows = rows.filter((r) => (citedCardsByLit.get(r.id)?.size ?? 0) === 0);
    }
    if (q) {
      rows = rows.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          r.body.toLowerCase().includes(q) ||
          r.author.toLowerCase().includes(q) ||
          r.url.toLowerCase().includes(q),
      );
    }
    rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const items: LiteratureSummary[] = rows.slice(0, limit).map((r) => ({
      id: r.id,
      title: r.title,
      author: r.author,
      url: r.url,
      captured_on: r.captured_on,
      updated_at: r.updated_at,
      snippet: r.body.slice(0, 160),
      cited_card_count: citedCardsByLit.get(r.id)?.size ?? 0,
    }));
    return { items };
  }

  async createLiterature(body: {
    title?: string;
    body?: string;
    author?: string;
    url?: string;
    captured_on?: string;
    collection_id?: string;
  }): Promise<Literature> {
    const itemFields = {
      title: body.title ?? "",
      body: body.body ?? "",
      author: body.author ?? "",
      url: body.url ?? "",
      captured_on: body.captured_on ?? "",
    };
    validateLiteratureFields(itemFields);
    return await db.transaction(
      "rw",
      [db.literature, db.literature_collections, db.literature_collection_items, db.card_literature, db.cards, db.media],
      async () => {
        if (body.collection_id) {
          const col = await db.literature_collections.get(body.collection_id);
          if (!col) throw new ApiError("NOT_FOUND", "收藏夾不存在", 404, { collection_id: body.collection_id });
        }
        const lid = newId();
        const now = utcNow();
        const row: SyncLiteratureItem = {
          id: lid,
          ...itemFields,
          created_at: now,
          updated_at: now,
        };
        await db.literature.add(row);
        if (body.collection_id) {
          await db.literature_collection_items.put({ collection_id: body.collection_id, literature_id: lid });
        }
        return await this.buildLiteratureDetail(lid);
      },
    );
  }

  async getLiterature(id: string): Promise<Literature> {
    return await this.buildLiteratureDetail(id);
  }

  async patchLiterature(
    id: string,
    patch: { title?: string; body?: string; author?: string; url?: string; captured_on?: string },
    expected_updated_at: string,
  ): Promise<Literature> {
    if (
      patch.title === undefined &&
      patch.body === undefined &&
      patch.author === undefined &&
      patch.url === undefined &&
      patch.captured_on === undefined
    ) {
      throw new ApiError("VALIDATION_ERROR", "至少要提供一個更新欄位", 422);
    }
    validateLiteratureFields(patch);
    return await db.transaction(
      "rw",
      [db.literature, db.literature_collections, db.literature_collection_items, db.card_literature, db.cards, db.media],
      async () => {
        const row = await db.literature.get(id);
        if (!row) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id: id });
        if (expected_updated_at !== undefined && row.updated_at !== expected_updated_at) {
          const current = await this.buildLiteratureDetail(id);
          throw new ApiError("STALE_VERSION", "這份文獻已在別處被修改，請重新載入後再儲存", 409, { current });
        }
        const updated: SyncLiteratureItem = {
          ...row,
          title: patch.title !== undefined ? patch.title : row.title,
          body: patch.body !== undefined ? patch.body : row.body,
          author: patch.author !== undefined ? patch.author : row.author,
          url: patch.url !== undefined ? patch.url : row.url,
          captured_on: patch.captured_on !== undefined ? patch.captured_on : row.captured_on,
          updated_at: utcNow(),
        };
        await db.literature.put(updated);
        return await this.buildLiteratureDetail(id);
      },
    );
  }

  async literatureDeletePreview(id: string): Promise<LiteratureDeleteImpact> {
    return await this.computeLiteratureDeleteImpact(id);
  }

  async deleteLiterature(id: string): Promise<{ deleted: boolean } & LiteratureDeleteImpact> {
    return await db.transaction(
      "rw",
      [db.literature, db.literature_collection_items, db.card_literature, db.board_literatures, db.boards],
      async () => {
        const impact = await this.computeLiteratureDeleteImpact(id);
        await db.literature_collection_items.where("literature_id").equals(id).delete();
        await db.card_literature.where("literature_id").equals(id).delete();
        await db.board_literatures.where("literature_id").equals(id).delete();
        await db.literature.delete(id);
        return { deleted: true, ...impact };
      },
    );
  }

  async listLiteratureCollections(): Promise<{ collections: LiteratureCollection[] }> {
    const cols = await db.literature_collections.toArray();
    const members = await db.literature_collection_items.toArray();
    const counts = new Map<string, number>();
    for (const m of members) {
      counts.set(m.collection_id, (counts.get(m.collection_id) ?? 0) + 1);
    }
    cols.sort((a, b) => a.name.localeCompare(b.name));
    return {
      collections: cols.map((c) => ({ id: c.id, name: c.name, item_count: counts.get(c.id) ?? 0 })),
    };
  }

  async createLiteratureCollection(name: string): Promise<LiteratureCollection> {
    const trimmed = validateCollectionName(name);
    return await db.transaction("rw", [db.literature_collections], async () => {
      const existing = await db.literature_collections.toArray();
      if (existing.some((c) => c.name === trimmed)) {
        throw new ApiError("VALIDATION_ERROR", `已有名為「${trimmed}」的收藏夾`, 422, { name: trimmed });
      }
      const cid = newId();
      await db.literature_collections.add({ id: cid, name: trimmed, created_at: utcNow() });
      return { id: cid, name: trimmed, item_count: 0 };
    });
  }

  async renameLiteratureCollection(id: string, name: string): Promise<LiteratureCollection> {
    const trimmed = validateCollectionName(name);
    return await db.transaction("rw", [db.literature_collections, db.literature_collection_items], async () => {
      const col = await db.literature_collections.get(id);
      if (!col) throw new ApiError("NOT_FOUND", "收藏夾不存在", 404, { collection_id: id });
      const existing = await db.literature_collections.toArray();
      if (existing.some((c) => c.name === trimmed && c.id !== id)) {
        throw new ApiError("VALIDATION_ERROR", `已有名為「${trimmed}」的收藏夾`, 422, { name: trimmed });
      }
      await db.literature_collections.update(id, { name: trimmed });
      const item_count = await db.literature_collection_items.where("collection_id").equals(id).count();
      return { id, name: trimmed, item_count };
    });
  }

  async deleteLiteratureCollection(id: string): Promise<{ deleted: boolean; item_count: number }> {
    return await db.transaction("rw", [db.literature_collections, db.literature_collection_items], async () => {
      const col = await db.literature_collections.get(id);
      if (!col) throw new ApiError("NOT_FOUND", "收藏夾不存在", 404, { collection_id: id });
      const item_count = await db.literature_collection_items.where("collection_id").equals(id).delete();
      await db.literature_collections.delete(id);
      return { deleted: true, item_count };
    });
  }

  async addLiteratureToCollection(collection_id: string, literature_id: string): Promise<{ existed: boolean }> {
    return await db.transaction("rw", [db.literature_collections, db.literature, db.literature_collection_items], async () => {
      const col = await db.literature_collections.get(collection_id);
      if (!col) throw new ApiError("NOT_FOUND", "收藏夾不存在", 404, { collection_id });
      const lit = await db.literature.get(literature_id);
      if (!lit) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id });
      const existing = await db.literature_collection_items.get([collection_id, literature_id]);
      if (existing) return { existed: true };
      await db.literature_collection_items.put({ collection_id, literature_id });
      return { existed: false };
    });
  }

  async removeLiteratureFromCollection(collection_id: string, literature_id: string): Promise<{ removed: boolean }> {
    return await db.transaction("rw", [db.literature_collection_items], async () => {
      const existing = await db.literature_collection_items.get([collection_id, literature_id]);
      if (!existing) throw new ApiError("NOT_FOUND", "這份文獻不在這個收藏夾裡", 404, { literature_id });
      await db.literature_collection_items.delete([collection_id, literature_id]);
      return { removed: true };
    });
  }

  async listCardLiterature(card_id: string): Promise<{ citations: CardLiteratureRef[] }> {
    const card = await db.cards.get(card_id);
    if (!card) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id });
    const rows = await db.card_literature.where("card_id").equals(card_id).toArray();
    const citations: CardLiteratureRef[] = [];
    for (const r of rows) {
      const lit = await db.literature.get(r.literature_id);
      if (!lit) continue;
      citations.push({
        id: r.id,
        literature_id: r.literature_id,
        title: lit.title,
        author: lit.author,
        locator: r.locator,
      });
    }
    citations.sort((a, b) => a.title.localeCompare(b.title) || a.locator.localeCompare(b.locator));
    return { citations };
  }

  async putCardLiterature(
    card_id: string,
    body: { literature_id: string; locator?: string },
  ): Promise<{ id: string; card_id: string; literature_id: string; locator: string; existed: boolean }> {
    const locator = normalizeLocator(body.locator);
    return await db.transaction("rw", [db.cards, db.literature, db.card_literature], async () => {
      const card = await db.cards.get(card_id);
      if (!card) throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id });
      const lit = await db.literature.get(body.literature_id);
      if (!lit) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id: body.literature_id });
      const existing = await db.card_literature
        .where({ card_id, literature_id: body.literature_id, locator })
        .first();
      if (existing) {
        return {
          id: existing.id,
          card_id,
          literature_id: body.literature_id,
          locator,
          existed: true,
        };
      }
      const cid = newId();
      await db.card_literature.add({
        id: cid,
        card_id,
        literature_id: body.literature_id,
        locator,
        created_at: utcNow(),
      });
      return {
        id: cid,
        card_id,
        literature_id: body.literature_id,
        locator,
        existed: false,
      };
    });
  }

  async patchLiteratureCitation(
    id: string,
    locator: string,
  ): Promise<{ id: string; card_id: string; literature_id: string; locator: string }> {
    const trimmed = normalizeLocator(locator);
    return await db.transaction("rw", [db.card_literature], async () => {
      const row = await db.card_literature.get(id);
      if (!row) throw new ApiError("NOT_FOUND", "引用不存在", 404, { citation_id: id });
      const dup = await db.card_literature
        .where({ card_id: row.card_id, literature_id: row.literature_id, locator: trimmed })
        .filter((r) => r.id !== id)
        .first();
      if (dup) {
        throw new ApiError("VALIDATION_ERROR", "這張卡片已經有引用同一份文獻的相同位置", 422);
      }
      await db.card_literature.update(id, { locator: trimmed });
      return {
        id,
        card_id: row.card_id,
        literature_id: row.literature_id,
        locator: trimmed,
      };
    });
  }

  async deleteLiteratureCitation(id: string): Promise<{ removed: boolean }> {
    return await db.transaction("rw", [db.card_literature], async () => {
      const row = await db.card_literature.get(id);
      if (!row) throw new ApiError("NOT_FOUND", "引用不存在", 404, { citation_id: id });
      await db.card_literature.delete(id);
      return { removed: true };
    });
  }

  async addLiteratureToBoard(
    board_id: string,
    body: { literature_id: string; x: number; y: number; w?: number; h?: number },
  ): Promise<BoardLiterature> {
    if (!Number.isFinite(body.x) || !Number.isFinite(body.y)) {
      throw new ApiError("VALIDATION_ERROR", "文獻座標必須為有限數值", 422);
    }
    if (body.w !== undefined && (!Number.isFinite(body.w) || body.w <= 0)) {
      throw new ApiError("VALIDATION_ERROR", "文獻寬度必須為大於 0 的有限數值", 422);
    }
    if (body.h !== undefined && (!Number.isFinite(body.h) || body.h <= 0)) {
      throw new ApiError("VALIDATION_ERROR", "文獻高度必須為大於 0 的有限數值", 422);
    }
    return await db.transaction("rw", [db.boards, db.literature, db.board_literatures], async () => {
      await this.assertWritableBoard(board_id);
      const lit = await db.literature.get(body.literature_id);
      if (!lit) throw new ApiError("NOT_FOUND", "文獻不存在", 404, { literature_id: body.literature_id });
      const existing = await db.board_literatures.get([board_id, body.literature_id]);
      if (existing) {
        throw new ApiError("VALIDATION_ERROR", "這份文獻已經在這塊白板上", 422, { literature_id: body.literature_id });
      }
      const row: SyncBoardLiteratureItem = {
        board_id,
        literature_id: body.literature_id,
        x: body.x,
        y: body.y,
        w: body.w !== undefined ? body.w : DEFAULT_LIT_WIDTH,
        h: body.h !== undefined ? body.h : null,
        z: 0,
      };
      await db.board_literatures.add(row);
      await db.boards.update(board_id, { updated_at: utcNow() });
      return await this.buildBoardLiterature(row);
    });
  }

  async patchBoardLiterature(
    board_id: string,
    literature_id: string,
    patch: { x?: number; y?: number; w?: number; h?: number },
  ): Promise<BoardLiterature> {
    if (patch.x !== undefined && !Number.isFinite(patch.x)) {
      throw new ApiError("VALIDATION_ERROR", "文獻座標 x 必須為有限數值", 422);
    }
    if (patch.y !== undefined && !Number.isFinite(patch.y)) {
      throw new ApiError("VALIDATION_ERROR", "文獻座標 y 必須為有限數值", 422);
    }
    if (patch.w !== undefined && (!Number.isFinite(patch.w) || patch.w <= 0)) {
      throw new ApiError("VALIDATION_ERROR", "文獻寬度 w 必須為大於 0 的有限數值", 422);
    }
    if (patch.h !== undefined && (!Number.isFinite(patch.h) || patch.h <= 0)) {
      throw new ApiError("VALIDATION_ERROR", "文獻高度 h 必須為大於 0 的有限數值", 422);
    }
    return await db.transaction("rw", [db.boards, db.literature, db.board_literatures], async () => {
      await this.assertWritableBoard(board_id);
      const row = await db.board_literatures.get([board_id, literature_id]);
      if (!row) throw new ApiError("NOT_FOUND", "這份文獻不在這塊白板上", 404, { literature_id });
      const updated: SyncBoardLiteratureItem = {
        ...row,
        x: patch.x !== undefined ? patch.x : row.x,
        y: patch.y !== undefined ? patch.y : row.y,
        w: patch.w !== undefined ? patch.w : row.w,
        h: patch.h !== undefined ? patch.h : row.h,
      };
      await db.board_literatures.put(updated);
      await db.boards.update(board_id, { updated_at: utcNow() });
      return await this.buildBoardLiterature(updated);
    });
  }

  async removeLiteratureFromBoard(board_id: string, literature_id: string): Promise<{ removed: boolean }> {
    return await db.transaction("rw", [db.boards, db.board_literatures], async () => {
      await this.assertWritableBoard(board_id);
      const row = await db.board_literatures.get([board_id, literature_id]);
      if (!row) throw new ApiError("NOT_FOUND", "這份文獻不在這塊白板上", 404, { literature_id });
      await db.board_literatures.delete([board_id, literature_id]);
      await db.boards.update(board_id, { updated_at: utcNow() });
      return { removed: true };
    });
  }

  // ---- 白板圖片與圖片連線（Dexie 版，契約與驗證規則對齊後端 boards.py）----
  async createBoardImage(
    board_id: string,
    body: { media_id: string; x: number; y: number; w: number; h: number },
  ): Promise<BoardImage> {
    validateFiniteCoord(body.x, body.y);
    validatePositiveDimension(body.w, body.h);
    return await db.transaction("rw", [db.boards, db.media, db.board_images], async () => {
      await this.assertWritableBoard(board_id);
      const media =
        (await db.media.get(body.media_id)) ??
        (body.media_id !== body.media_id.toLowerCase() ? await db.media.get(body.media_id.toLowerCase()) : undefined);
      if (!media) throw new ApiError("NOT_FOUND", "圖檔不存在於媒體庫", 404, { media_id: body.media_id });
      if (media.kind !== "image") throw new ApiError("VALIDATION_ERROR", "只能放圖片，不能放影片", 422, { media_id: body.media_id });
      const now = utcNow();
      const row: BoardImage = {
        id: newId(),
        board_id,
        media_id: media.id,
        x: body.x,
        y: body.y,
        w: body.w,
        h: body.h,
        crop_x: 0,
        crop_y: 0,
        crop_w: 1,
        crop_h: 1,
        created_at: now,
      };
      await db.board_images.add(row);
      await db.boards.update(board_id, { updated_at: now });
      return row;
    });
  }

  async patchBoardImage(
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
  ): Promise<BoardImage> {
    if (patch.x !== undefined && !Number.isFinite(patch.x)) {
      throw new ApiError("VALIDATION_ERROR", "圖片座標 x 必須為有限數值", 422);
    }
    if (patch.y !== undefined && !Number.isFinite(patch.y)) {
      throw new ApiError("VALIDATION_ERROR", "圖片座標 y 必須為有限數值", 422);
    }
    if (patch.w !== undefined && (!Number.isFinite(patch.w) || patch.w <= 0)) {
      throw new ApiError("VALIDATION_ERROR", "圖片寬度 w 必須為大於 0 的有限數值", 422);
    }
    if (patch.h !== undefined && (!Number.isFinite(patch.h) || patch.h <= 0)) {
      throw new ApiError("VALIDATION_ERROR", "圖片高度 h 必須為大於 0 的有限數值", 422);
    }
    validateCropPatch(patch);
    return await db.transaction("rw", [db.boards, db.board_images], async () => {
      await this.assertWritableBoard(board_id);
      const row = await db.board_images.get(image_id);
      if (!row || row.board_id !== board_id) {
        throw new ApiError("NOT_FOUND", "圖片不存在", 404, { image_id });
      }
      const updated: BoardImage = {
        ...row,
        x: patch.x !== undefined ? patch.x : row.x,
        y: patch.y !== undefined ? patch.y : row.y,
        w: patch.w !== undefined ? patch.w : row.w,
        h: patch.h !== undefined ? patch.h : row.h,
        crop_x: patch.crop_x !== undefined ? patch.crop_x : row.crop_x,
        crop_y: patch.crop_y !== undefined ? patch.crop_y : row.crop_y,
        crop_w: patch.crop_w !== undefined ? patch.crop_w : row.crop_w,
        crop_h: patch.crop_h !== undefined ? patch.crop_h : row.crop_h,
      };
      validatePositiveDimension(updated.w, updated.h);
      validateCropRect(updated);
      await db.board_images.put(updated);
      await db.boards.update(board_id, { updated_at: utcNow() });
      return updated;
    });
  }

  async deleteBoardImage(board_id: string, image_id: string): Promise<{ deleted: boolean }> {
    await db.transaction("rw", [db.boards, db.board_images, db.board_image_links], async () => {
      await this.assertWritableBoard(board_id);
      const row = await db.board_images.get(image_id);
      if (!row || row.board_id !== board_id) {
        throw new ApiError("NOT_FOUND", "圖片不存在", 404, { image_id });
      }
      await db.board_image_links.where("image_id").equals(image_id).delete();
      await db.board_images.delete(image_id);
      await db.boards.update(board_id, { updated_at: utcNow() });
    });
    return { deleted: true };
  }

  async putBoardImageLink(
    board_id: string,
    image_id: string,
    card_id: string,
  ): Promise<{ existed: boolean }> {
    return await db.transaction("rw", [db.boards, db.board_images, db.board_cards, db.board_image_links], async () => {
      await this.assertWritableBoard(board_id);
      const img = await db.board_images.get(image_id);
      if (!img || img.board_id !== board_id) {
        throw new ApiError("NOT_FOUND", "圖片不在這塊白板上", 404, { image_id });
      }
      const onBoard = await db.board_cards.where({ board_id, card_id }).first();
      if (!onBoard) {
        throw new ApiError("NOT_FOUND", "卡片不在這塊白板上", 404, { card_id });
      }
      const existing = await db.board_image_links.get([image_id, card_id]);
      if (existing) return { existed: true };
      const now = utcNow();
      await db.board_image_links.put({ image_id, card_id, created_at: now });
      await db.boards.update(board_id, { updated_at: now });
      return { existed: false };
    });
  }

  async deleteBoardImageLink(
    board_id: string,
    image_id: string,
    card_id: string,
  ): Promise<{ deleted: boolean }> {
    await db.transaction("rw", [db.boards, db.board_images, db.board_image_links], async () => {
      await this.assertWritableBoard(board_id);
      const img = await db.board_images.get(image_id);
      if (!img || img.board_id !== board_id) {
        throw new ApiError("NOT_FOUND", "這條圖片連線不存在", 404, { image_id, card_id });
      }
      const existing = await db.board_image_links.get([image_id, card_id]);
      if (!existing) {
        throw new ApiError("NOT_FOUND", "這條圖片連線不存在", 404, { image_id, card_id });
      }
      await db.board_image_links.delete([image_id, card_id]);
      await db.boards.update(board_id, { updated_at: utcNow() });
    });
    return { deleted: true };
  }

  // ---- 今日總結與靈感日記（嚴格複製 backend daily.py 狀態機與不變量）----
  // @depends-on ./driver.ts::StorageDriver
  // @depends-on backend daily.py
  private async buildDailyStreamDetail(streamId: string): Promise<DailyStream> {
    const row = await db.daily_streams.get(streamId);
    if (!row) {
      throw new ApiError("NOT_FOUND", "主題串不存在", 404, { stream_id: streamId });
    }
    const bindings = await db.daily_stream_cards.where("stream_id").equals(streamId).toArray();
    bindings.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.card_id.localeCompare(b.card_id));
    const cards: { id: string; title: string }[] = [];
    for (const b of bindings) {
      const c = await db.cards.get(b.card_id);
      if (c) cards.push({ id: c.id, title: c.title });
    }
    return { ...row, cards };
  }

  private async loadDailyStream(streamId: string, expectedUpdatedAt?: string): Promise<DailyStream> {
    const cur = await this.buildDailyStreamDetail(streamId);
    if (expectedUpdatedAt !== undefined && cur.updated_at !== expectedUpdatedAt) {
      throw new ApiError("STALE_VERSION", "這個主題串已在別處被修改，請重新載入後再儲存", 409, { current: cur });
    }
    return cur;
  }

  private ensureDailyStreamState(row: DailyStream, allowed: readonly DailyStatus[], action: string): void {
    if (row.converted_card_id !== null) {
      throw new ApiError("INVALID_STATE", `此主題串已轉為卡片，內容唯讀，無法${action}`, 409, { stream_id: row.id });
    }
    if (!allowed.includes(row.status)) {
      throw new ApiError("INVALID_STATE", `目前狀態為 ${row.status}，無法${action}`, 409, {
        stream_id: row.id,
        status: row.status,
      });
    }
  }

  private ensureDailyCardKind(row: DailyStream, action: string): void {
    if (row.kind !== "card") {
      throw new ApiError("INVALID_STATE", `靈感日記不適用${action}`, 409, { stream_id: row.id });
    }
  }

  async listDailyStreams(day: string): Promise<{ items: DailyStream[] }> {
    const validDay = parseDay(day);
    return db.transaction("r", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const rows = await db.daily_streams.where("day").equals(validDay).sortBy("position");
      const items: DailyStream[] = [];
      for (const r of rows) {
        items.push(await this.buildDailyStreamDetail(r.id));
      }
      return { items };
    });
  }

  async listDailyStreamsRange(p: {
    from_day?: string;
    to_day?: string;
    kind?: DailyStreamKind;
    q?: string;
    limit?: number;
  }): Promise<DailyStreamsRangeResponse> {
    const parsedFrom = p.from_day ? parseDay(p.from_day) : undefined;
    const parsedTo = p.to_day ? parseDay(p.to_day) : undefined;
    if (parsedFrom && parsedTo && parsedFrom > parsedTo) {
      throw new ApiError("VALIDATION_ERROR", "from_day 不可晚於 to_day", 422);
    }
    const limit = Math.min(MAX_DAILY_ARCHIVE, Math.max(1, p.limit ?? MAX_DAILY_ARCHIVE));
    const kw = (p.q ?? "").trim().toLowerCase();

    return db.transaction("r", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      let rows = await db.daily_streams.toArray();
      if (parsedFrom) rows = rows.filter((r) => r.day >= parsedFrom);
      if (parsedTo) rows = rows.filter((r) => r.day <= parsedTo);
      if (p.kind !== undefined) rows = rows.filter((r) => r.kind === p.kind);
      if (kw) {
        rows = rows.filter(
          (r) =>
            r.title.toLowerCase().includes(kw) ||
            r.recall_text.toLowerCase().includes(kw) ||
            r.review_text.toLowerCase().includes(kw),
        );
      }
      rows.sort((a, b) => b.day.localeCompare(a.day) || a.position - b.position);
      const truncated = rows.length > limit;
      const items: DailyStream[] = [];
      for (const r of rows.slice(0, limit)) {
        items.push(await this.buildDailyStreamDetail(r.id));
      }
      return { items, truncated };
    });
  }

  async createDailyStream(
    day: string,
    opts?: { kind?: DailyStreamKind; title?: string; review_text?: string },
  ): Promise<DailyStream> {
    const validDay = parseDay(day);
    const kind: DailyStreamKind = opts?.kind ?? "card";
    const title = opts?.title ?? "";
    const review_text = opts?.review_text ?? "";
    if (title.length > 500 || review_text.length > DAILY_TEXT_MAX) {
      throw new ApiError("VALIDATION_ERROR", "輸入文字超過長度上限", 422);
    }
    if (kind === "card" && review_text) {
      throw new ApiError("VALIDATION_ERROR", "卡片總結建立時不可直接填入對照內容", 422);
    }
    const status: DailyStatus = kind === "journal" ? "done" : "recalling";

    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const sid = newId();
      const now = utcNow();
      const existing = await db.daily_streams.where("day").equals(validDay).toArray();
      const pos = existing.reduce((m, r) => Math.max(m, r.position), -1) + 1;
      const row: DbDailyStream = {
        id: sid,
        day: validDay,
        position: pos,
        kind,
        title,
        status,
        recall_text: "",
        review_text,
        peeked_at: null,
        unlocked_at: null,
        converted_card_id: null,
        created_at: now,
        updated_at: now,
      };
      await db.daily_streams.add(row);
      return this.buildDailyStreamDetail(sid);
    });
  }

  async patchDailyStream(
    id: string,
    patch: { title?: string; recall_text?: string; review_text?: string },
    expected_updated_at: string,
  ): Promise<DailyStream> {
    if (patch.title === undefined && patch.recall_text === undefined && patch.review_text === undefined) {
      throw new ApiError("VALIDATION_ERROR", "至少要提供一個更新欄位", 422);
    }
    if (
      (patch.title !== undefined && patch.title.length > 500) ||
      (patch.recall_text !== undefined && patch.recall_text.length > DAILY_TEXT_MAX) ||
      (patch.review_text !== undefined && patch.review_text.length > DAILY_TEXT_MAX)
    ) {
      throw new ApiError("VALIDATION_ERROR", "輸入文字超過長度上限", 422);
    }

    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const row = await this.loadDailyStream(id, expected_updated_at);
      this.ensureDailyStreamState(row, ["recalling", "comparing", "done"], "修改");
      if (row.kind === "journal") {
        if (patch.recall_text !== undefined) {
          throw new ApiError("INVALID_STATE", "靈感日記不包含盲寫欄位", 409, { stream_id: id });
        }
      } else {
        if (patch.recall_text !== undefined && row.status !== "recalling") {
          throw new ApiError("INVALID_STATE", "解鎖後盲寫內容已凍結，無法修改", 409, { stream_id: id });
        }
        if (patch.review_text !== undefined && row.status !== "comparing") {
          throw new ApiError("INVALID_STATE", "只有在對照階段可以修改對照內容", 409, { stream_id: id });
        }
      }
      await db.daily_streams.update(id, {
        title: patch.title !== undefined ? patch.title : row.title,
        recall_text: patch.recall_text !== undefined ? patch.recall_text : row.recall_text,
        review_text: patch.review_text !== undefined ? patch.review_text : row.review_text,
        updated_at: utcNow(),
      });
      return this.buildDailyStreamDetail(id);
    });
  }

  async unlockDailyStream(id: string, recall_text: string, expected_updated_at: string): Promise<DailyStream> {
    if (recall_text.length > DAILY_TEXT_MAX) {
      throw new ApiError("VALIDATION_ERROR", "盲寫內容超過長度上限", 422);
    }
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const row = await this.loadDailyStream(id, expected_updated_at);
      this.ensureDailyCardKind(row, "解鎖");
      this.ensureDailyStreamState(row, ["recalling"], "解鎖");
      const now = utcNow();
      await db.daily_streams.update(id, {
        status: "comparing",
        recall_text,
        unlocked_at: now,
        updated_at: now,
      });
      return this.buildDailyStreamDetail(id);
    });
  }

  async finishDailyStream(id: string, review_text: string, expected_updated_at: string): Promise<DailyStream> {
    if (review_text.length > DAILY_TEXT_MAX) {
      throw new ApiError("VALIDATION_ERROR", "對照內容超過長度上限", 422);
    }
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const row = await this.loadDailyStream(id, expected_updated_at);
      this.ensureDailyCardKind(row, "完成");
      this.ensureDailyStreamState(row, ["comparing"], "完成");
      await db.daily_streams.update(id, {
        status: "done",
        review_text,
        updated_at: utcNow(),
      });
      return this.buildDailyStreamDetail(id);
    });
  }

  async reopenDailyStream(id: string, expected_updated_at: string): Promise<DailyStream> {
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const row = await this.loadDailyStream(id, expected_updated_at);
      this.ensureDailyCardKind(row, "重新開啟");
      this.ensureDailyStreamState(row, ["done"], "重新開啟");
      await db.daily_streams.update(id, {
        status: "comparing",
        updated_at: utcNow(),
      });
      return this.buildDailyStreamDetail(id);
    });
  }

  async peekDailyStream(id: string): Promise<DailyStream> {
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const row = await this.loadDailyStream(id);
      this.ensureDailyCardKind(row, "標記提示");
      this.ensureDailyStreamState(row, ["recalling"], "標記提示");
      if (row.peeked_at === null) {
        await db.daily_streams.update(id, { peeked_at: utcNow() });
      }
      return this.buildDailyStreamDetail(id);
    });
  }

  async bindDailyCard(stream_id: string, card_id: string): Promise<DailyStream> {
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards, db.sync_tombstones], async () => {
      const row = await this.loadDailyStream(stream_id);
      this.ensureDailyStreamState(row, ["comparing", "done"], "綁定卡片");
      const card = await db.cards.get(card_id);
      if (!card) {
        throw new ApiError("NOT_FOUND", "卡片不存在", 404, { card_id });
      }
      const existing = await db.daily_stream_cards.where({ stream_id, card_id }).first();
      if (!existing) {
        await db.daily_stream_cards.add({ stream_id, card_id, created_at: utcNow() });
      }
      await clearTombstone("daily_stream_card", `${stream_id}|${card_id}`);
      return this.buildDailyStreamDetail(stream_id);
    });
  }

  async unbindDailyCard(stream_id: string, card_id: string): Promise<DailyStream> {
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards, db.sync_tombstones], async () => {
      const row = await this.loadDailyStream(stream_id);
      this.ensureDailyStreamState(row, ["comparing", "done"], "解除綁定");
      const cnt = await db.daily_stream_cards.where({ stream_id, card_id }).delete();
      if (cnt > 0) {
        await recordTombstone("daily_stream_card", `${stream_id}|${card_id}`, `${row.day} ${row.title}`.trim());
      }
      return this.buildDailyStreamDetail(stream_id);
    });
  }

  async convertDailyStream(id: string, expected_updated_at: string): Promise<DailyStream> {
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.cards], async () => {
      const row = await this.loadDailyStream(id);
      if (row.converted_card_id !== null) {
        return row;
      }
      if (row.updated_at !== expected_updated_at) {
        throw new ApiError("STALE_VERSION", "這個主題串已在別處被修改，請重新載入後再儲存", 409, { current: row });
      }
      this.ensureDailyStreamState(row, ["done"], "轉成卡片");
      const title = row.title.trim();
      if (!title) {
        throw new ApiError("VALIDATION_ERROR", "請先為主題串命名，卡片標題會沿用它", 422, { stream_id: id });
      }

      let bodyText = "";
      let sourceLabel = "";
      if (row.kind === "journal") {
        bodyText = row.review_text.trim();
        if (!bodyText) {
          throw new ApiError("VALIDATION_ERROR", "靈感日記沒有任何內容，無法轉成卡片", 422, { stream_id: id });
        }
        sourceLabel = `靈感日記 ${row.day}｜${title}`;
      } else {
        const sections: string[] = [];
        if (row.recall_text.trim()) {
          sections.push("## 憑記憶提取\n\n" + row.recall_text.trim());
        }
        if (row.review_text.trim()) {
          sections.push("## 對照後補充\n\n" + row.review_text.trim());
        }
        if (sections.length === 0) {
          throw new ApiError("VALIDATION_ERROR", "主題串沒有任何內容，無法轉成卡片", 422, { stream_id: id });
        }
        bodyText = sections.join("\n\n");
        sourceLabel = `今日總結 ${row.day}｜${title}`;
      }

      const cid = newId();
      const now = utcNow();
      await db.cards.add({
        id: cid,
        title,
        body: bodyText,
        card_type: "untyped",
        curation_status: "inbox",
        sources: [sourceLabel],
        created_at: now,
        updated_at: now,
      });
      await db.daily_streams.update(id, { converted_card_id: cid, updated_at: now });
      return this.buildDailyStreamDetail(id);
    });
  }

  async deleteDailyStream(id: string): Promise<{ deleted: boolean }> {
    return db.transaction("rw", [db.daily_streams, db.daily_stream_cards, db.sync_tombstones], async () => {
      const row = await db.daily_streams.get(id);
      if (!row) {
        throw new ApiError("NOT_FOUND", "主題串不存在", 404, { stream_id: id });
      }
      await db.daily_streams.delete(id);
      await db.daily_stream_cards.where("stream_id").equals(id).delete();
      await recordTombstone("daily_stream", id, `${row.day} ${row.title}`.trim());
      return { deleted: true };
    });
  }

  async listDailyChanges(from: string, to: string): Promise<DailyChangesResponse> {
    const lo = parseUtcBound(from, "from");
    const hi = parseUtcBound(to, "to");
    if (lo >= hi) {
      throw new ApiError("VALIDATION_ERROR", "from 必須早於 to", 422);
    }
    const allCards = await db.cards.toArray();
    const matched: { card: DbCard; createdMs: number; updatedMs: number }[] = [];
    for (const c of allCards) {
      const createdMs = Date.parse(c.created_at);
      const updatedMs = Date.parse(c.updated_at);
      if ((createdMs >= lo && createdMs < hi) || (updatedMs >= lo && updatedMs < hi)) {
        matched.push({ card: c, createdMs, updatedMs });
      }
    }
    matched.sort((a, b) => b.updatedMs - a.updatedMs || b.card.updated_at.localeCompare(a.card.updated_at));
    const truncated = matched.length > MAX_DAILY_CHANGES;
    const items: DailyChange[] = matched.slice(0, MAX_DAILY_CHANGES).map(({ card, createdMs }) => ({
      id: card.id,
      title: card.title,
      body: card.body,
      card_type: card.card_type ?? "untyped",
      created_at: card.created_at,
      updated_at: card.updated_at,
      kind: createdMs >= lo && createdMs < hi ? "new" : "updated",
    }));
    return { items, truncated };
  }

  // ---- 心智圖（雙端支援：IndexedDB 本地交易實作） ----
  private async normalizeDexieMindSiblings(board_id: string, parent_id: string | null): Promise<void> {
    const all = await db.mind_nodes.where("board_id").equals(board_id).toArray();
    const sibs = all
      .filter((n) => n.parent_id === parent_id)
      .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    for (let i = 0; i < sibs.length; i++) {
      if (sibs[i].sort_order !== i) {
        await db.mind_nodes.update(sibs[i].id, { sort_order: i });
      }
    }
  }

  private async buildDexieMindMap(board_id: string): Promise<MindMapData> {
    const board = await db.boards.get(board_id);
    if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
    const rawNodes = await db.mind_nodes.where("board_id").equals(board_id).toArray();
    rawNodes.sort(
      (a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );

    const nodes: MindNode[] = [];
    for (const n of rawNodes) {
      let ref_status: MindNodeRefStatus | null = null;
      let ref_title: string | null = null;
      if (n.type === "card" && n.ref_id) {
        const card = await db.cards.get(n.ref_id);
        if (card) {
          ref_status = "ok";
          ref_title = card.title;
        } else {
          ref_status = "missing";
          ref_title = n.ref_title_snapshot;
        }
      } else if (n.type === "board" && n.ref_id) {
        const refBoard = await db.boards.get(n.ref_id);
        if (!refBoard) {
          ref_status = "missing";
          ref_title = n.ref_title_snapshot;
        } else if (refBoard.question?.archived_at) {
          ref_status = "archived";
          ref_title = refBoard.name;
        } else {
          ref_status = "ok";
          ref_title = refBoard.name;
        }
      }
      nodes.push({
        ...n,
        ref_status,
        ref_title,
      });
    }

    const mindmap_title = board.mindmap_title ?? "";
    return {
      board_id: board.id,
      board_name: board.name,
      mindmap_title,
      display_title: mindmap_title.trim() || board.name,
      nodes,
    };
  }

  private getDexieMindNodeDescendants(allNodes: DbMindNode[], nodeId: string): { id: string; parent_id: string | null; depth: number }[] {
    const childrenByParent = new Map<string, DbMindNode[]>();
    for (const n of allNodes) {
      if (n.parent_id !== null) {
        const list = childrenByParent.get(n.parent_id) ?? [];
        list.push(n);
        childrenByParent.set(n.parent_id, list);
      }
    }
    const result: { id: string; parent_id: string | null; depth: number }[] = [];
    const seen = new Set<string>([nodeId]);
    const queue: { id: string; depth: number }[] = [{ id: nodeId, depth: 0 }];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const child of childrenByParent.get(cur.id) ?? []) {
        if (seen.has(child.id)) {
          throw new ApiError("CYCLE_DETECTED", "心智圖節點父子關係出現循環", 409, { node_id: nodeId });
        }
        seen.add(child.id);
        const nextDepth = cur.depth + 1;
        result.push({ id: child.id, parent_id: child.parent_id, depth: nextDepth });
        queue.push({ id: child.id, depth: nextDepth });
      }
    }
    return result;
  }

  async getMindMap(board_id: string): Promise<MindMapData> {
    return db.transaction("r", [db.boards, db.mind_nodes, db.cards], async () => {
      return this.buildDexieMindMap(board_id);
    });
  }

  async patchMindMapTitle(board_id: string, mindmap_title: string): Promise<MindMapData> {
    if (mindmap_title.length > 200) {
      throw new ApiError("VALIDATION_ERROR", "心智圖名稱不可超過 200 字元", 422);
    }
    return db.transaction("rw", [db.boards, db.mind_nodes, db.cards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      if (board.question?.archived_at) {
        throw new ApiError("INVALID_STATE", "這塊問題已封存，只能查看", 409, { board_id });
      }
      await db.boards.update(board_id, { mindmap_title: mindmap_title.trim(), updated_at: utcNow() });
      return this.buildDexieMindMap(board_id);
    });
  }

  async createMindNode(
    board_id: string,
    body: {
      parent_id?: string | null;
      type?: MindNodeType;
      text?: string;
      edge_label?: string;
      ref_id?: string | null;
      position?: number;
    },
  ): Promise<MindMapData> {
    const type: MindNodeType = body.type ?? "text";
    const text = body.text ?? "";
    const edgeLabel = (body.edge_label ?? "").trim();
    const parentId = body.parent_id ?? null;
    const refId = body.ref_id ?? null;
    if (text.length > 2000 || edgeLabel.length > 40) {
      throw new ApiError("VALIDATION_ERROR", "節點文字或連線標籤超過長度上限", 422);
    }
    if (type === "text" && refId !== null) {
      throw new ApiError("VALIDATION_ERROR", "純文字節點不可指定 ref_id", 422);
    }
    if ((type === "card" || type === "board") && (!refId || !refId.trim())) {
      throw new ApiError("VALIDATION_ERROR", "卡片或白板參照節點必須指定 ref_id", 422);
    }

    return db.transaction("rw", [db.boards, db.mind_nodes, db.cards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      if (board.question?.archived_at) {
        throw new ApiError("INVALID_STATE", "這塊問題已封存，只能查看", 409, { board_id });
      }
      if (parentId !== null) {
        const parent = await db.mind_nodes.get(parentId);
        if (!parent || parent.board_id !== board_id) {
          throw new ApiError("NOT_FOUND", "父節點不存在於此白板的心智圖", 404, { parent_id: parentId });
        }
      }

      let snapshot = "";
      if (type === "card" && refId) {
        const card = await db.cards.get(refId);
        if (!card) throw new ApiError("NOT_FOUND", "參照的卡片不存在", 404, { card_id: refId });
        snapshot = card.title;
      } else if (type === "board" && refId) {
        const refBoard = await db.boards.get(refId);
        if (!refBoard) throw new ApiError("NOT_FOUND", "參照的白板不存在", 404, { board_id: refId });
        snapshot = refBoard.name;
      }

      const allNodes = await db.mind_nodes.where("board_id").equals(board_id).toArray();
      const siblings = allNodes
        .filter((n) => n.parent_id === parentId)
        .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      const insertPos =
        body.position === undefined ? siblings.length : Math.max(0, Math.min(body.position, siblings.length));
      const nid = newId();
      const now = utcNow();

      await db.mind_nodes.add({
        id: nid,
        board_id,
        parent_id: parentId,
        sort_order: insertPos,
        type,
        text,
        edge_label: edgeLabel,
        ref_id: type === "text" ? null : refId,
        ref_title_snapshot: snapshot,
        collapsed: 0,
        created_at: now,
        updated_at: now,
      });

      const orderedIds = siblings.map((s) => s.id);
      orderedIds.splice(insertPos, 0, nid);
      for (let i = 0; i < orderedIds.length; i++) {
        await db.mind_nodes.update(orderedIds[i], { sort_order: i });
      }
      await db.boards.update(board_id, { updated_at: now });
      return this.buildDexieMindMap(board_id);
    });
  }

  async patchMindNode(
    board_id: string,
    node_id: string,
    patch: { text?: string; edge_label?: string; collapsed?: 0 | 1 },
  ): Promise<MindMapData> {
    if (patch.text === undefined && patch.edge_label === undefined && patch.collapsed === undefined) {
      throw new ApiError("VALIDATION_ERROR", "至少要提供一個更新欄位", 422);
    }
    if (
      (patch.text !== undefined && patch.text.length > 2000) ||
      (patch.edge_label !== undefined && patch.edge_label.trim().length > 40)
    ) {
      throw new ApiError("VALIDATION_ERROR", "節點文字或連線標籤超過長度上限", 422);
    }

    return db.transaction("rw", [db.boards, db.mind_nodes, db.cards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      if (board.question?.archived_at) {
        throw new ApiError("INVALID_STATE", "這塊問題已封存，只能查看", 409, { board_id });
      }
      const cur = await db.mind_nodes.get(node_id);
      if (!cur || cur.board_id !== board_id) {
        throw new ApiError("NOT_FOUND", "心智圖節點不存在", 404, { node_id });
      }
      const now = utcNow();
      // 原因：折疊／展開只是畫面狀態，不動 updated_at，避免同步比對把節點判成「已更新」（與後端 mindmap.py 一致）
      await db.mind_nodes.update(node_id, {
        text: patch.text !== undefined ? patch.text : cur.text,
        edge_label: patch.edge_label !== undefined ? patch.edge_label.trim() : cur.edge_label,
        collapsed: patch.collapsed !== undefined ? patch.collapsed : cur.collapsed,
        ...(patch.text !== undefined || patch.edge_label !== undefined ? { updated_at: now } : {}),
      });
      await db.boards.update(board_id, { updated_at: now });
      return this.buildDexieMindMap(board_id);
    });
  }

  async patchMindNodesCollapsed(
    board_id: string,
    items: { id: string; collapsed: 0 | 1 }[],
  ): Promise<MindMapData> {
    if (items.length === 0) {
      throw new ApiError("VALIDATION_ERROR", "至少要提供一個要更新的節點", 422);
    }
    for (const item of items) {
      if (item.collapsed !== 0 && item.collapsed !== 1) {
        throw new ApiError("VALIDATION_ERROR", "collapsed 必須為 0 或 1", 422, { node_id: item.id });
      }
    }

    return db.transaction("rw", [db.boards, db.mind_nodes, db.cards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      if (board.question?.archived_at) {
        throw new ApiError("INVALID_STATE", "這塊問題已封存，只能查看", 409, { board_id });
      }
      const now = utcNow();
      for (const item of items) {
        const cur = await db.mind_nodes.get(item.id);
        if (!cur || cur.board_id !== board_id) {
          throw new ApiError("NOT_FOUND", "心智圖節點不存在", 404, { node_id: item.id });
        }
        // 原因：同上，批次折疊不動節點的 updated_at
        await db.mind_nodes.update(item.id, {
          collapsed: item.collapsed,
        });
      }
      await db.boards.update(board_id, { updated_at: now });
      return this.buildDexieMindMap(board_id);
    });
  }

  async moveMindNode(
    board_id: string,
    node_id: string,
    body: { parent_id: string | null; position: number },
  ): Promise<MindMapData> {
    return db.transaction("rw", [db.boards, db.mind_nodes, db.cards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      if (board.question?.archived_at) {
        throw new ApiError("INVALID_STATE", "這塊問題已封存，只能查看", 409, { board_id });
      }
      const allNodes = await db.mind_nodes.where("board_id").equals(board_id).toArray();
      const cur = allNodes.find((n) => n.id === node_id);
      if (!cur) {
        throw new ApiError("NOT_FOUND", "心智圖節點不存在", 404, { node_id });
      }

      const newParentId = body.parent_id;
      if (newParentId !== null) {
        if (newParentId === node_id) {
          throw new ApiError("CYCLE_DETECTED", "不能將節點移到自己底下", 409, { node_id });
        }
        const targetParent = allNodes.find((n) => n.id === newParentId);
        if (!targetParent) {
          throw new ApiError("NOT_FOUND", "目標父節點不存在於此白板的心智圖", 404, { parent_id: newParentId });
        }
        const descIds = new Set(this.getDexieMindNodeDescendants(allNodes, node_id).map((d) => d.id));
        if (descIds.has(newParentId)) {
          throw new ApiError("CYCLE_DETECTED", "不能將節點移到自己的後代底下", 409, {
            node_id,
            parent_id: newParentId,
          });
        }
      }

      const oldParentId = cur.parent_id;
      const now = utcNow();
      await db.mind_nodes.update(node_id, { parent_id: newParentId, updated_at: now });
      if (oldParentId !== newParentId) {
        await this.normalizeDexieMindSiblings(board_id, oldParentId);
      }

      const refreshed = await db.mind_nodes.where("board_id").equals(board_id).toArray();
      const targetSibs = refreshed
        .filter((n) => n.parent_id === newParentId && n.id !== node_id)
        .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      const orderedIds = targetSibs.map((s) => s.id);
      const insertPos = Math.max(0, Math.min(body.position, orderedIds.length));
      orderedIds.splice(insertPos, 0, node_id);
      for (let i = 0; i < orderedIds.length; i++) {
        await db.mind_nodes.update(orderedIds[i], { sort_order: i });
      }

      await db.boards.update(board_id, { updated_at: now });
      return this.buildDexieMindMap(board_id);
    });
  }

  async deleteMindNode(
    board_id: string,
    node_id: string,
    children: MindNodeChildrenMode = "block",
  ): Promise<MindMapData> {
    return db.transaction("rw", [db.boards, db.mind_nodes, db.cards], async () => {
      const board = await db.boards.get(board_id);
      if (!board) throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id });
      if (board.question?.archived_at) {
        throw new ApiError("INVALID_STATE", "這塊問題已封存，只能查看", 409, { board_id });
      }
      const allNodes = await db.mind_nodes.where("board_id").equals(board_id).toArray();
      const cur = allNodes.find((n) => n.id === node_id);
      if (!cur) {
        throw new ApiError("NOT_FOUND", "心智圖節點不存在", 404, { node_id });
      }

      const desc = this.getDexieMindNodeDescendants(allNodes, node_id);
      const direct = desc.filter((d) => d.depth === 1);
      if (desc.length > 0 && children === "block") {
        throw new ApiError(
          "IN_USE",
          `此節點底下還有 ${desc.length} 個子節點，請選擇連同子樹刪除或將子節點上提一級`,
          409,
          { child_count: desc.length, direct_child_count: direct.length },
        );
      }

      const parentId = cur.parent_id;
      const now = utcNow();

      if (desc.length > 0 && children === "promote") {
        const siblings = allNodes
          .filter((n) => n.parent_id === parentId)
          .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        const directNodes = allNodes
          .filter((n) => n.parent_id === node_id)
          .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        const directIds = directNodes.map((n) => n.id);

        for (const dId of directIds) {
          await db.mind_nodes.update(dId, { parent_id: parentId, updated_at: now });
        }
        await db.mind_nodes.delete(node_id);

        const mergedIds: string[] = [];
        for (const s of siblings) {
          if (s.id === node_id) {
            mergedIds.push(...directIds);
          } else {
            mergedIds.push(s.id);
          }
        }
        for (let i = 0; i < mergedIds.length; i++) {
          await db.mind_nodes.update(mergedIds[i], { sort_order: i });
        }
      } else {
        const toDelete = [node_id, ...desc.map((d) => d.id)];
        await db.mind_nodes.bulkDelete(toDelete);
        await this.normalizeDexieMindSiblings(board_id, parentId);
      }

      await db.boards.update(board_id, { updated_at: now });
      return this.buildDexieMindMap(board_id);
    });
  }
}

