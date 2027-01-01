import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api";
import type { BoardImage, SyncPackage } from "../../types";
import {
  CROP_EPS,
  collectOverwriteReferencedMediaIds,
  inferMimeFromFilename,
  resolveBoardImagesForOverwrite,
  resolveUploadMimeFromHeader,
  sniffImageMimeFromBytes,
  validateBoardImagesPackagePair,
  validateCropPatch,
  validateCropRect,
  validatePositiveDimension,
} from "./boardImageHelpers";
import { db, type DbBoardImageLink } from "./dexieDb";
import { IndexedDbDriver } from "./indexedDbDriver";

const MEDIA_A = "11111111-1111-4111-8111-111111111111";
const MEDIA_B = "22222222-2222-4222-8222-222222222222";
const MEDIA_C = "33333333-3333-4333-8333-333333333333";
const MEDIA_ORPHAN = "44444444-4444-4444-8444-444444444444";

const makeImg = (overrides: Partial<BoardImage> = {}): BoardImage => ({
  id: "img-1",
  board_id: "b-1",
  media_id: MEDIA_A,
  x: 10,
  y: 20,
  w: 200,
  h: 150,
  crop_x: 0,
  crop_y: 0,
  crop_w: 1,
  crop_h: 1,
  created_at: "2027-01-01T00:00:00.000Z",
  ...overrides,
});

function createMemTable<T extends Record<string, any>>(
  keyFn: (row: T) => any,
  store: Map<string, T> = new Map(),
) {
  const serializeKey = (k: any) => (Array.isArray(k) ? JSON.stringify(k) : String(k));
  const matches = (row: T, whereSpec: any, op: "equals" | "anyOf", val: any) => {
    if (typeof whereSpec === "object" && whereSpec !== null) {
      return Object.entries(whereSpec).every(([k, v]) => row[k] === v);
    }
    if (op === "equals") return row[whereSpec] === val;
    return Array.isArray(val) && val.includes(row[whereSpec]);
  };
  const makeCollection = (filterFn: (row: T) => boolean) => ({
    toArray: async () => Array.from(store.values()).filter(filterFn),
    count: async () => Array.from(store.values()).filter(filterFn).length,
    first: async () => Array.from(store.values()).find(filterFn),
    filter: (fn: (row: T) => boolean) => makeCollection((r) => filterFn(r) && fn(r)),
    modify: async (fnOrObj: any) => {
      for (const [k, row] of store.entries()) {
        if (!filterFn(row)) continue;
        if (typeof fnOrObj === "function") fnOrObj(row);
        else store.set(k, { ...row, ...fnOrObj });
      }
    },
    delete: async () => {
      let count = 0;
      for (const [k, row] of Array.from(store.entries())) {
        if (!filterFn(row)) continue;
        store.delete(k);
        count++;
      }
      return count;
    },
    primaryKeys: async () =>
      Array.from(store.values())
        .filter(filterFn)
        .map((r) => keyFn(r)),
  });

  return {
    store,
    get: async (k: any) => store.get(serializeKey(k)),
    add: async (row: T) => {
      const k = keyFn(row);
      const sk = serializeKey(k);
      if (store.has(sk)) throw new Error(`Duplicate key: ${sk}`);
      store.set(sk, { ...row });
      return k;
    },
    put: async (row: T) => {
      const k = keyFn(row);
      store.set(serializeKey(k), { ...row });
      return k;
    },
    bulkPut: async (rows: T[]) => {
      for (const row of rows) store.set(serializeKey(keyFn(row)), { ...row });
    },
    bulkDelete: async (keys: any[]) => {
      for (const k of keys) store.delete(serializeKey(k));
    },
    update: async (k: any, patch: Partial<T>) => {
      const sk = serializeKey(k);
      const cur = store.get(sk);
      if (!cur) return 0;
      store.set(sk, { ...cur, ...patch });
      return 1;
    },
    delete: async (k: any) => {
      store.delete(serializeKey(k));
    },
    clear: async () => {
      store.clear();
    },
    toArray: async () => Array.from(store.values()),
    toCollection: () => makeCollection(() => true),
    filter: (fn: (row: T) => boolean) => makeCollection(fn),
    orderBy: (field: string) => ({
      toArray: async () =>
        Array.from(store.values()).sort((a, b) => String(a[field] ?? "").localeCompare(String(b[field] ?? ""))),
    }),
    where: (spec: any) => {
      if (typeof spec === "object" && spec !== null) {
        return makeCollection((r) => matches(r, spec, "equals", null));
      }
      return {
        equals: (val: any) => makeCollection((r) => matches(r, spec, "equals", val)),
        anyOf: (vals: any[]) => makeCollection((r) => matches(r, spec, "anyOf", vals)),
      };
    },
  };
}

function stubDexieTables() {
  let seq = 1;
  const boards = createMemTable<any>((r) => r.id);
  const cards = createMemTable<any>((r) => r.id);
  const tags = createMemTable<any>((r) => r.id);
  const tag_aliases = createMemTable<any>((r) => (r.id ??= seq++));
  const card_tags = createMemTable<any>((r) => (r.id ??= seq++));
  const links = createMemTable<any>((r) => (r.id ??= seq++));
  const board_cards = createMemTable<any>((r) => (r.id ??= seq++));
  const board_groups = createMemTable<any>((r) => r.id);
  const board_notes = createMemTable<any>((r) => r.id);
  const board_images = createMemTable<BoardImage>((r) => r.id);
  const board_image_links = createMemTable<DbBoardImageLink>((r) => [r.image_id, r.card_id]);
  const board_sketch_nodes = createMemTable<any>((r) => r.id);
  const board_sketch_edges = createMemTable<any>((r) => r.id);
  const literature = createMemTable<any>((r) => r.id);
  const literature_collections = createMemTable<any>((r) => r.id);
  const literature_collection_items = createMemTable<any>((r) => [r.collection_id, r.literature_id]);
  const card_literature = createMemTable<any>((r) => r.id);
  const board_literatures = createMemTable<any>((r) => [r.board_id, r.literature_id]);
  const daily_streams = createMemTable<any>((r) => r.id);
  const daily_stream_cards = createMemTable<any>((r) => (r.id ??= seq++));
  const mind_nodes = createMemTable<any>((r) => r.id);
  const question_relations = createMemTable<any>((r) => r.id);
  const sync_tombstones = createMemTable<any>((r) => r.key);
  const media = createMemTable<any>((r) => r.id);

  const map: Record<string, any> = {
    boards,
    cards,
    tags,
    tag_aliases,
    card_tags,
    links,
    board_cards,
    board_groups,
    board_notes,
    board_images,
    board_image_links,
    board_sketch_nodes,
    board_sketch_edges,
    literature,
    literature_collections,
    literature_collection_items,
    card_literature,
    board_literatures,
    daily_streams,
    daily_stream_cards,
    mind_nodes,
    question_relations,
    sync_tombstones,
    media,
  };

  for (const [name, mock] of Object.entries(map)) {
    vi.spyOn(db, name as keyof typeof db, "get").mockReturnValue(mock);
  }
  vi.spyOn(db, "transaction").mockImplementation(async (...args: any[]) => {
    const fn = args[args.length - 1];
    return await fn();
  });

  return map;
}

describe("boardImageHelpers 純函式", () => {
  it("裁切與尺寸驗證：接受合法與 1e-6 容差邊界，拒絕部分欄位、越界與 <= 0", () => {
    expect(() => validatePositiveDimension(1, 0.5)).not.toThrow();
    expect(() => validatePositiveDimension(0, 100)).toThrowError(ApiError);
    expect(() => validatePositiveDimension(100, -1)).toThrowError(ApiError);
    expect(() => validatePositiveDimension(Number.NaN, 10)).toThrowError(ApiError);

    expect(validateCropPatch({})).toBe(false);
    expect(validateCropPatch({ crop_x: 0.1, crop_y: 0.2, crop_w: 0.5, crop_h: 0.5 })).toBe(true);
    expect(() => validateCropRect({ crop_x: 0.4, crop_y: 0, crop_w: 0.6 + CROP_EPS * 0.5, crop_h: 1 })).not.toThrow();

    try {
      validateCropPatch({ crop_x: 0.1 });
      expect.unreachable("只給部分裁切欄必須拋錯");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(422);
      expect((e as ApiError).code).toBe("VALIDATION_ERROR");
    }

    expect(() => validateCropRect({ crop_x: 0.5, crop_y: 0, crop_w: 0.5 + CROP_EPS * 10, crop_h: 1 })).toThrowError(ApiError);
    expect(() => validateCropRect({ crop_x: -0.01, crop_y: 0, crop_w: 0.5, crop_h: 0.5 })).toThrowError(ApiError);
    expect(() => validateCropRect({ crop_x: 0, crop_y: 0, crop_w: 0, crop_h: 0.5 })).toThrowError(ApiError);
    expect(() => validateCropRect({ crop_x: 0, crop_y: 0, crop_w: 0.5, crop_h: 1.01 })).toThrowError(ApiError);
  });

  it("整庫覆蓋規則：單欄缺席 422、跨白板無效連線 422、雙欄缺席保留並修剪孤兒", () => {
    expect(validateBoardImagesPackagePair(undefined, undefined)).toBe("absent");
    expect(validateBoardImagesPackagePair([], [])).toBe("present");
    expect(() => validateBoardImagesPackagePair([], undefined)).toThrowError(/必須同時提供/);
    expect(() => validateBoardImagesPackagePair(undefined, [])).toThrowError(/必須同時提供/);

    expect(() =>
      resolveBoardImagesForOverwrite({
        mode: "present",
        incomingImages: [makeImg({ id: "img-1", board_id: "b-1" })],
        incomingLinks: [{ image_id: "img-1", card_id: "c-other", created_at: "2027-01-01T00:00:00Z" }],
        keptImages: [],
        keptLinks: [],
        importedBoardIds: new Set(["b-1", "b-2"]),
        importedBoardCardKeys: new Set(["b-2:c-other"]),
        fallbackNow: () => "2027-01-01T00:00:00Z",
      }),
    ).toThrowError(/不在同一塊白板/);

    const absentRes = resolveBoardImagesForOverwrite({
      mode: "absent",
      keptImages: [
        makeImg({ id: "img-keep", board_id: "b-1", media_id: MEDIA_A }),
        makeImg({ id: "img-drop", board_id: "b-gone", media_id: MEDIA_B }),
      ],
      keptLinks: [
        { image_id: "img-keep", card_id: "c-keep", created_at: "t1" },
        { image_id: "img-keep", card_id: "c-gone", created_at: "t2" },
        { image_id: "img-drop", card_id: "c-keep", created_at: "t3" },
      ],
      importedBoardIds: new Set(["b-1"]),
      importedBoardCardKeys: new Set(["b-1:c-keep"]),
      fallbackNow: () => "2027-01-01T00:00:00Z",
    });
    expect(absentRes.images.map((i) => i.id)).toEqual(["img-keep"]);
    expect(absentRes.links).toEqual([{ image_id: "img-keep", card_id: "c-keep", created_at: "t1" }]);
    expect(absentRes.imagesPruned).toBe(1);
    expect(absentRes.imageLinksPruned).toBe(2);
  });

  it("步驟 9 孤兒媒體參照收集：同時保留卡片內文、白板圖片與文獻內文", () => {
    const refs = collectOverwriteReferencedMediaIds({
      cards: [{ body: `內文圖 ![](media:${MEDIA_A.toUpperCase()})` }],
      boardImages: [makeImg({ media_id: MEDIA_B.toUpperCase() })],
      literatureItems: [{ body: `文獻圖 ![](media:${MEDIA_C})` }],
    });
    expect(refs.has(MEDIA_A)).toBe(true);
    expect(refs.has(MEDIA_B)).toBe(true);
    expect(refs.has(MEDIA_C)).toBe(true);
    expect(refs.has(MEDIA_ORPHAN)).toBe(false);
  });

  it("MIME 魔術位元組推斷：PNG／JPEG／WEBP／GIF 與空值 fallback", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

    expect(sniffImageMimeFromBytes(png)).toBe("image/png");
    expect(sniffImageMimeFromBytes(jpg)).toBe("image/jpeg");
    expect(sniffImageMimeFromBytes(gif)).toBe("image/gif");
    expect(sniffImageMimeFromBytes(webp)).toBe("image/webp");
    expect(sniffImageMimeFromBytes(new Uint8Array([1, 2, 3]))).toBeNull();

    expect(inferMimeFromFilename("photo.JPG")).toBe("image/jpeg");
    expect(inferMimeFromFilename("clip.mp4")).toBe("video/mp4");
    expect(resolveUploadMimeFromHeader("video/webm", "x.bin", png)).toBe("video/webm");
    expect(resolveUploadMimeFromHeader("", "unknown", jpg)).toBe("image/jpeg");
    expect(resolveUploadMimeFromHeader("", "pasted.webp", new Uint8Array([1, 2]))).toBe("image/webp");
    expect(resolveUploadMimeFromHeader("", "mystery", new Uint8Array([1, 2]))).toBe("image/png");
  });
});

describe("IndexedDbDriver 白板圖片 API、級聯清理與整庫覆蓋", () => {
  let tables: ReturnType<typeof stubDexieTables>;
  let driver: IndexedDbDriver;

  beforeEach(() => {
    tables = stubDexieTables();
    driver = new IndexedDbDriver();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("5 個圖片節點 API 與 getBoard／驗證錯誤碼正確對齊後端契約", async () => {
    await tables.boards.put({ id: "b-1", name: "Board 1", kind: "board", mindmap_title: "" });
    await tables.boards.put({ id: "b-2", name: "Board 2", kind: "board", mindmap_title: "" });
    await tables.cards.put({
      id: "c-1",
      title: "Card 1",
      body: "",
      card_type: "untyped",
      curation_status: "inbox",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
    });
    await tables.board_cards.put({ board_id: "b-1", card_id: "c-1", x: 0, y: 0, w: 280, h: null, z: 0 });
    await tables.media.put({
      id: MEDIA_A,
      kind: "image",
      mime: "image/png",
      byte_size: 16,
      data_blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      created_at: "2027-01-01T00:00:00Z",
    });
    await tables.media.put({
      id: MEDIA_B,
      kind: "video",
      mime: "video/mp4",
      byte_size: 16,
      data_blob: new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" }),
      created_at: "2027-01-01T00:00:00Z",
    });

    await expect(driver.createBoardImage("b-1", { media_id: MEDIA_B, x: 0, y: 0, w: 100, h: 100 })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });
    await expect(driver.createBoardImage("b-1", { media_id: MEDIA_C, x: 0, y: 0, w: 100, h: 100 })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    const created = await driver.createBoardImage("b-1", { media_id: MEDIA_A, x: 10, y: 20, w: 200, h: 150 });
    expect(created.crop_x).toBe(0);
    expect(created.crop_w).toBe(1);

    await expect(driver.patchBoardImage("b-1", created.id, { crop_x: 0.2 })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });
    await expect(driver.patchBoardImage("b-2", created.id, { x: 50 })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    const patched = await driver.patchBoardImage("b-1", created.id, {
      x: 30,
      crop_x: 0.1,
      crop_y: 0.1,
      crop_w: 0.8,
      crop_h: 0.8,
    });
    expect(patched.x).toBe(30);
    expect(patched.crop_w).toBe(0.8);

    await expect(driver.putBoardImageLink("b-2", created.id, "c-1")).rejects.toMatchObject({ status: 404 });
    expect(await driver.putBoardImageLink("b-1", created.id, "c-1")).toEqual({ existed: false });
    expect(await driver.putBoardImageLink("b-1", created.id, "c-1")).toEqual({ existed: true });

    const bd = await driver.getBoard("b-1");
    expect(bd.images).toHaveLength(1);
    expect(bd.image_links).toEqual([{ image_id: created.id, card_id: "c-1" }]);
    expect("created_at" in bd.image_links![0]).toBe(false);

    expect(await driver.deleteBoardImageLink("b-1", created.id, "c-1")).toEqual({ deleted: true });
    await expect(driver.deleteBoardImageLink("b-1", created.id, "c-1")).rejects.toMatchObject({ status: 404 });

    expect(await driver.deleteBoardImage("b-1", created.id)).toEqual({ deleted: true });
    expect(await tables.media.get(MEDIA_A)).toBeTruthy();
  });

  it("3 處級聯清理：removeFromBoard 只清本板、deleteCard 清全部、deleteBoard 清本板圖片與連線", async () => {
    await tables.boards.put({ id: "b-1", name: "B1", kind: "board", mindmap_title: "" });
    await tables.boards.put({ id: "b-2", name: "B2", kind: "board", mindmap_title: "" });
    await tables.cards.put({
      id: "c-1",
      title: "C1",
      body: "",
      card_type: "untyped",
      curation_status: "inbox",
      created_at: "t",
      updated_at: "t",
    });
    await tables.board_cards.put({ board_id: "b-1", card_id: "c-1", x: 0, y: 0, w: 280, h: null, z: 0 });
    await tables.board_cards.put({ board_id: "b-2", card_id: "c-1", x: 0, y: 0, w: 280, h: null, z: 0 });
    await tables.board_images.put(makeImg({ id: "img-1", board_id: "b-1", media_id: MEDIA_A }));
    await tables.board_images.put(makeImg({ id: "img-2", board_id: "b-2", media_id: MEDIA_B }));
    await tables.board_image_links.put({ image_id: "img-1", card_id: "c-1", created_at: "t" });
    await tables.board_image_links.put({ image_id: "img-2", card_id: "c-1", created_at: "t" });

    await driver.removeFromBoard("b-1", "c-1");
    expect(await tables.board_image_links.get(["img-1", "c-1"])).toBeUndefined();
    expect(await tables.board_image_links.get(["img-2", "c-1"])).toBeTruthy();

    await driver.deleteCard("c-1");
    expect(await tables.board_image_links.get(["img-2", "c-1"])).toBeUndefined();
    expect(await tables.board_images.get("img-2")).toBeTruthy();

    await driver.deleteBoard("b-1");
    expect(await tables.board_images.get("img-1")).toBeUndefined();
    expect(await tables.board_images.get("img-2")).toBeTruthy();
  });

  it("syncExport 成對匯出且 importPackageOverwrite 保留白板圖片與卡片內文對應的 db.media", async () => {
    await tables.boards.put({ id: "b-1", name: "B1", kind: "board", mindmap_title: "" });
    await tables.cards.put({
      id: "c-1",
      title: "C1",
      body: `![](media:${MEDIA_A})`,
      card_type: "untyped",
      curation_status: "inbox",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
    });
    await tables.board_cards.put({ board_id: "b-1", card_id: "c-1", x: 0, y: 0, w: 280, h: null, z: 0 });
    await tables.board_images.put(makeImg({ id: "img-1", board_id: "b-1", media_id: MEDIA_B }));
    await tables.board_image_links.put({ image_id: "img-1", card_id: "c-1", created_at: "2027-01-01T00:00:00Z" });
    await tables.media.put({ id: MEDIA_A, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });
    await tables.media.put({ id: MEDIA_B, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });
    await tables.media.put({ id: MEDIA_ORPHAN, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });

    const exported = await driver.syncExport();
    expect(exported.board_images).toHaveLength(1);
    expect(exported.board_image_links).toEqual([
      { image_id: "img-1", card_id: "c-1", created_at: "2027-01-01T00:00:00Z" },
    ]);

    await driver.importPackageOverwrite(exported);
    expect(await tables.media.get(MEDIA_A)).toBeTruthy();
    expect(await tables.media.get(MEDIA_B)).toBeTruthy();
    expect(await tables.media.get(MEDIA_ORPHAN)).toBeUndefined();

    // 雙欄缺席的舊封包覆蓋：保留既有白板圖片與其 db.media Blob
    const legacyPkg: SyncPackage = {
      ...exported,
      board_images: undefined,
      board_image_links: undefined,
    };
    await driver.importPackageOverwrite(legacyPkg);
    expect(await tables.board_images.get("img-1")).toBeTruthy();
    expect(await tables.media.get(MEDIA_B)).toBeTruthy();

    // 單欄缺席必須拋 422
    await expect(
      driver.importPackageOverwrite({ ...exported, board_image_links: undefined }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 422 });
  });

  it("uploadMedia 當 file.type 為空時依魔術位元組推斷 MIME", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const file = new File([pngBytes], "clipboard", { type: "" });
    const info = await driver.uploadMedia(file);
    expect(info.mime).toBe("image/png");
    expect(info.kind).toBe("image");
    const saved = await tables.media.get(info.id);
    expect(saved.mime).toBe("image/png");
  });
});
