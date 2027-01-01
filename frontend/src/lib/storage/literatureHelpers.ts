// @depends-on ../../api.ts (ApiError)
// @depends-on ../../types.ts (SyncLiteratureBundle, SyncLiteratureItem, SyncLiteratureCollectionItem, SyncLiteratureMemberItem, SyncCardLiteratureItem, SyncBoardLiteratureItem)
// @depends-on backend schemas.py::LITERATURE_BODY_MAX, LITERATURE_URL_PATTERN, LITERATURE_DATE_PATTERN, SyncLiteratureBundle
import { ApiError } from "../../api";
import type {
  SyncBoardLiteratureItem,
  SyncCardLiteratureItem,
  SyncLiteratureBundle,
  SyncLiteratureCollectionItem,
  SyncLiteratureItem,
  SyncLiteratureMemberItem,
} from "../../types";

export const LITERATURE_TITLE_MAX = 500;
export const LITERATURE_AUTHOR_MAX = 500;
export const LITERATURE_BODY_MAX = 500_000;
export const LITERATURE_URL_MAX = 2000;
export const LITERATURE_LOCATOR_MAX = 200;
export const DEFAULT_LIT_WIDTH = 280;

export const LITERATURE_URL_RE = /^(https?:\/\/\S+)?$/;
export const LITERATURE_DATE_RE = /^(\d{4}-\d{2}-\d{2})?$/;

export type FullSyncLiteratureBundle = {
  items: SyncLiteratureItem[];
  collections: SyncLiteratureCollectionItem[];
  collection_items: SyncLiteratureMemberItem[];
  citations: SyncCardLiteratureItem[];
  board_placements: SyncBoardLiteratureItem[];
};

export function validateLiteratureUrl(url: string): void {
  if (url.length > LITERATURE_URL_MAX) {
    throw new ApiError("VALIDATION_ERROR", `網址長度不可超過 ${LITERATURE_URL_MAX} 字`, 422);
  }
  if (!LITERATURE_URL_RE.test(url)) {
    throw new ApiError("VALIDATION_ERROR", "網址必須以 http:// 或 https:// 開頭，且不可包含空白", 422, { url });
  }
}

export function validateCapturedOn(value: string): void {
  if (!value) return;
  if (!LITERATURE_DATE_RE.test(value)) {
    throw new ApiError("VALIDATION_ERROR", "擷取日期格式錯誤（需為 YYYY-MM-DD）", 422, { captured_on: value });
  }
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new ApiError("VALIDATION_ERROR", "擷取日期不是有效的日期", 422, { captured_on: value });
  }
}

export function validateLiteratureFields(fields: {
  title?: string;
  body?: string;
  author?: string;
  url?: string;
  captured_on?: string;
}): void {
  if (fields.title !== undefined && fields.title.length > LITERATURE_TITLE_MAX) {
    throw new ApiError("VALIDATION_ERROR", `標題長度不可超過 ${LITERATURE_TITLE_MAX} 字`, 422);
  }
  if (fields.author !== undefined && fields.author.length > LITERATURE_AUTHOR_MAX) {
    throw new ApiError("VALIDATION_ERROR", `作者／來源長度不可超過 ${LITERATURE_AUTHOR_MAX} 字`, 422);
  }
  if (fields.body !== undefined && fields.body.length > LITERATURE_BODY_MAX) {
    throw new ApiError("VALIDATION_ERROR", `內文長度不可超過 ${LITERATURE_BODY_MAX} 字`, 422);
  }
  if (fields.url !== undefined) {
    validateLiteratureUrl(fields.url);
  }
  if (fields.captured_on !== undefined) {
    validateCapturedOn(fields.captured_on);
  }
}

export function normalizeLocator(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length > LITERATURE_LOCATOR_MAX) {
    throw new ApiError("VALIDATION_ERROR", `引用位置長度不可超過 ${LITERATURE_LOCATOR_MAX} 字`, 422);
  }
  return trimmed;
}

export function validateCollectionName(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    throw new ApiError("VALIDATION_ERROR", "收藏夾名稱不可為空白", 422);
  }
  return trimmed;
}

export function resolveLiteratureBundleForOverwrite(opts: {
  incoming: SyncLiteratureBundle | undefined;
  kept: FullSyncLiteratureBundle;
  importedCardIds: ReadonlySet<string>;
  importedBoardIds: ReadonlySet<string>;
}): FullSyncLiteratureBundle {
  if (opts.incoming === undefined) {
    const litIds = new Set(opts.kept.items.map((it) => it.id));
    const colIds = new Set(opts.kept.collections.map((c) => c.id));
    return {
      items: opts.kept.items,
      collections: opts.kept.collections,
      collection_items: opts.kept.collection_items.filter(
        (m) => colIds.has(m.collection_id) && litIds.has(m.literature_id),
      ),
      citations: opts.kept.citations.filter(
        (cit) => opts.importedCardIds.has(cit.card_id) && litIds.has(cit.literature_id),
      ),
      board_placements: opts.kept.board_placements.filter(
        (p) => opts.importedBoardIds.has(p.board_id) && litIds.has(p.literature_id),
      ),
    };
  }

  const inc = opts.incoming;
  if (
    !inc ||
    typeof inc !== "object" ||
    !Array.isArray(inc.items) ||
    !Array.isArray(inc.collections) ||
    !Array.isArray(inc.collection_items) ||
    !Array.isArray(inc.citations)
  ) {
    throw new ApiError("VALIDATION_ERROR", "備份中的 literature 區塊格式不正確", 422);
  }

  const items: SyncLiteratureItem[] = [];
  const itemIds = new Set<string>();
  for (const raw of inc.items) {
    const url = raw.url ?? "";
    const captured_on = raw.captured_on ?? "";
    validateLiteratureUrl(url);
    validateCapturedOn(captured_on);
    if (itemIds.has(raw.id)) continue;
    itemIds.add(raw.id);
    items.push({
      id: raw.id,
      title: raw.title ?? "",
      body: raw.body ?? "",
      author: raw.author ?? "",
      url,
      captured_on,
      created_at: raw.created_at,
      updated_at: raw.updated_at,
    });
  }

  const collections: SyncLiteratureCollectionItem[] = [];
  const colIds = new Set<string>();
  for (const raw of inc.collections) {
    if (colIds.has(raw.id)) continue;
    colIds.add(raw.id);
    collections.push({
      id: raw.id,
      name: raw.name,
      created_at: raw.created_at,
    });
  }

  const collection_items: SyncLiteratureMemberItem[] = [];
  const seenMembers = new Set<string>();
  for (const raw of inc.collection_items) {
    if (!colIds.has(raw.collection_id) || !itemIds.has(raw.literature_id)) {
      throw new ApiError("VALIDATION_ERROR", "備份中的收藏夾成員參照不存在的收藏夾或文獻，無法還原", 422, {
        collection_id: raw.collection_id,
        literature_id: raw.literature_id,
      });
    }
    const key = `${raw.collection_id}:${raw.literature_id}`;
    if (seenMembers.has(key)) continue;
    seenMembers.add(key);
    collection_items.push({
      collection_id: raw.collection_id,
      literature_id: raw.literature_id,
    });
  }

  const citations: SyncCardLiteratureItem[] = [];
  const seenCitIds = new Set<string>();
  const seenCitKeys = new Set<string>();
  for (const raw of inc.citations) {
    if (!opts.importedCardIds.has(raw.card_id) || !itemIds.has(raw.literature_id)) {
      throw new ApiError("VALIDATION_ERROR", "備份中的文獻引用參照不存在的卡片或文獻，無法還原", 422, {
        citation_id: raw.id,
        card_id: raw.card_id,
        literature_id: raw.literature_id,
      });
    }
    const locator = raw.locator ?? "";
    const uKey = `${raw.card_id}\0${raw.literature_id}\0${locator}`;
    if (seenCitIds.has(raw.id) || seenCitKeys.has(uKey)) continue;
    seenCitIds.add(raw.id);
    seenCitKeys.add(uKey);
    citations.push({
      id: raw.id,
      card_id: raw.card_id,
      literature_id: raw.literature_id,
      locator,
      created_at: raw.created_at,
    });
  }

  let board_placements: SyncBoardLiteratureItem[];
  if (inc.board_placements === undefined) {
    board_placements = opts.kept.board_placements.filter(
      (p) => opts.importedBoardIds.has(p.board_id) && itemIds.has(p.literature_id),
    );
  } else {
    if (!Array.isArray(inc.board_placements)) {
      throw new ApiError("VALIDATION_ERROR", "備份中的 literature.board_placements 必須為陣列", 422);
    }
    board_placements = [];
    const seenPlacements = new Set<string>();
    for (const raw of inc.board_placements) {
      if (!opts.importedBoardIds.has(raw.board_id) || !itemIds.has(raw.literature_id)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的白板文獻節點參照不存在的白板或文獻，無法還原", 422, {
          board_id: raw.board_id,
          literature_id: raw.literature_id,
        });
      }
      if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的白板文獻節點座標無效，無法還原", 422, {
          board_id: raw.board_id,
          literature_id: raw.literature_id,
        });
      }
      if (raw.w !== null && raw.w !== undefined && (!Number.isFinite(raw.w) || raw.w <= 0)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的白板文獻節點寬度必須大於 0", 422);
      }
      if (raw.h !== null && raw.h !== undefined && (!Number.isFinite(raw.h) || raw.h <= 0)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的白板文獻節點高度必須大於 0", 422);
      }
      const key = `${raw.board_id}:${raw.literature_id}`;
      if (seenPlacements.has(key)) continue;
      seenPlacements.add(key);
      board_placements.push({
        board_id: raw.board_id,
        literature_id: raw.literature_id,
        x: raw.x,
        y: raw.y,
        w: raw.w ?? null,
        h: raw.h ?? null,
        z: raw.z ?? 0,
      });
    }
  }

  return { items, collections, collection_items, citations, board_placements };
}
