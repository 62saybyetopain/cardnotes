import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api";
import type { SyncPackage } from "../../types";
import { db } from "./dexieDb";
import { IndexedDbDriver } from "./indexedDbDriver";
import {
  LITERATURE_AUTHOR_MAX,
  LITERATURE_BODY_MAX,
  LITERATURE_TITLE_MAX,
  LITERATURE_URL_MAX,
  normalizeLocator,
  resolveLiteratureBundleForOverwrite,
  validateCapturedOn,
  validateLiteratureFields,
  validateLiteratureUrl,
} from "./literatureHelpers";

const MEDIA_CARD = "11111111-1111-4111-8111-111111111111";
const MEDIA_LIT = "22222222-2222-4222-8222-222222222222";
const MEDIA_ORPHAN = "33333333-3333-4333-8333-333333333333";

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
  const map: Record<string, any> = {
    boards: createMemTable<any>((r) => r.id),
    cards: createMemTable<any>((r) => r.id),
    tags: createMemTable<any>((r) => r.id),
    tag_aliases: createMemTable<any>((r) => (r.id ??= seq++)),
    card_tags: createMemTable<any>((r) => (r.id ??= seq++)),
    links: createMemTable<any>((r) => (r.id ??= seq++)),
    board_cards: createMemTable<any>((r) => (r.id ??= seq++)),
    board_groups: createMemTable<any>((r) => r.id),
    board_notes: createMemTable<any>((r) => r.id),
    board_images: createMemTable<any>((r) => r.id),
    board_image_links: createMemTable<any>((r) => [r.image_id, r.card_id]),
    board_sketch_nodes: createMemTable<any>((r) => r.id),
    board_sketch_edges: createMemTable<any>((r) => r.id),
    literature: createMemTable<any>((r) => r.id),
    literature_collections: createMemTable<any>((r) => r.id),
    literature_collection_items: createMemTable<any>((r) => [r.collection_id, r.literature_id]),
    card_literature: createMemTable<any>((r) => r.id),
    board_literatures: createMemTable<any>((r) => [r.board_id, r.literature_id]),
    daily_streams: createMemTable<any>((r) => r.id),
    daily_stream_cards: createMemTable<any>((r) => (r.id ??= seq++)),
    mind_nodes: createMemTable<any>((r) => r.id),
    question_relations: createMemTable<any>((r) => r.id),
    sync_tombstones: createMemTable<any>((r) => r.key),
    media: createMemTable<any>((r) => r.id),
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

describe("literatureHelpers 欄位驗證與覆蓋規則", () => {
  it("驗證 URL 格式、真假日期（拒絕 2026-02-30／2026-13-01）、長度上限與 locator trim", () => {
    expect(() => validateLiteratureUrl("")).not.toThrow();
    expect(() => validateLiteratureUrl("https://example.com/paper?a=1")).not.toThrow();
    expect(() => validateLiteratureUrl("http://example.com")).not.toThrow();
    expect(() => validateLiteratureUrl("javascript:alert(1)")).toThrowError(ApiError);
    expect(() => validateLiteratureUrl("https://example.com/a b")).toThrowError(ApiError);
    expect(() => validateLiteratureUrl("https://a.com/" + "x".repeat(LITERATURE_URL_MAX))).toThrowError(ApiError);

    expect(() => validateCapturedOn("")).not.toThrow();
    expect(() => validateCapturedOn("2024-02-29")).not.toThrow();
    expect(() => validateCapturedOn("2026-02-30")).toThrowError(ApiError);
    expect(() => validateCapturedOn("2026-13-01")).toThrowError(ApiError);
    expect(() => validateCapturedOn("2026-2-1")).toThrowError(ApiError);

    expect(() => validateLiteratureFields({ title: "a".repeat(LITERATURE_TITLE_MAX + 1) })).toThrowError(ApiError);
    expect(() => validateLiteratureFields({ author: "a".repeat(LITERATURE_AUTHOR_MAX + 1) })).toThrowError(ApiError);
    expect(() => validateLiteratureFields({ body: "a".repeat(LITERATURE_BODY_MAX + 1) })).toThrowError(ApiError);

    expect(normalizeLocator("  p. 42  ")).toBe("p. 42");
    expect(() => normalizeLocator("a".repeat(201))).toThrowError(ApiError);
  });

  it("resolveLiteratureBundleForOverwrite 擋下無效外鍵，並區分 board_placements undefined vs []", () => {
    const kept = {
      items: [
        {
          id: "lit-1",
          title: "Kept",
          body: "",
          author: "",
          url: "",
          captured_on: "",
          created_at: "t",
          updated_at: "t",
        },
      ],
      collections: [{ id: "col-1", name: "C1", created_at: "t" }],
      collection_items: [{ collection_id: "col-1", literature_id: "lit-1" }],
      citations: [
        { id: "cit-ok", card_id: "c-1", literature_id: "lit-1", locator: "", created_at: "t" },
        { id: "cit-drop", card_id: "c-gone", literature_id: "lit-1", locator: "p.1", created_at: "t" },
      ],
      board_placements: [
        { board_id: "b-1", literature_id: "lit-1", x: 10, y: 20, w: 280, h: null, z: 0 },
        { board_id: "b-gone", literature_id: "lit-1", x: 10, y: 20, w: 280, h: null, z: 0 },
      ],
    };

    // incoming undefined -> 保留 items/collections/collection_items 並修剪引用與座標
    const preserved = resolveLiteratureBundleForOverwrite({
      incoming: undefined,
      kept,
      importedCardIds: new Set(["c-1"]),
      importedBoardIds: new Set(["b-1"]),
    });
    expect(preserved.items).toHaveLength(1);
    expect(preserved.citations.map((c) => c.id)).toEqual(["cit-ok"]);
    expect(preserved.board_placements.map((p) => p.board_id)).toEqual(["b-1"]);

    // board_placements: undefined -> 沿用並修剪 kept.board_placements
    const oldBackup = resolveLiteratureBundleForOverwrite({
      incoming: {
        items: kept.items,
        collections: [],
        collection_items: [],
        citations: [],
      },
      kept,
      importedCardIds: new Set(["c-1"]),
      importedBoardIds: new Set(["b-1"]),
    });
    expect(oldBackup.board_placements.map((p) => p.board_id)).toEqual(["b-1"]);

    // board_placements: [] -> 明確清空
    const cleared = resolveLiteratureBundleForOverwrite({
      incoming: {
        items: kept.items,
        collections: [],
        collection_items: [],
        citations: [],
        board_placements: [],
      },
      kept,
      importedCardIds: new Set(["c-1"]),
      importedBoardIds: new Set(["b-1"]),
    });
    expect(cleared.board_placements).toEqual([]);

    // 無效外鍵 -> 422
    expect(() =>
      resolveLiteratureBundleForOverwrite({
        incoming: {
          items: kept.items,
          collections: [],
          collection_items: [{ collection_id: "col-missing", literature_id: "lit-1" }],
          citations: [],
          board_placements: [],
        },
        kept,
        importedCardIds: new Set(["c-1"]),
        importedBoardIds: new Set(["b-1"]),
      }),
    ).toThrowError(ApiError);
  });
});

describe("IndexedDbDriver 19 個文獻方法、級聯刪除與整庫覆蓋", () => {
  let tables: ReturnType<typeof stubDexieTables>;
  let driver: IndexedDbDriver;

  beforeEach(() => {
    tables = stubDexieTables();
    driver = new IndexedDbDriver();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("核心 CRUD、收藏夾大小寫重名 422、引用衝突 422、STALE_VERSION 409、摘要 160 vs 300、篩選與 MISSING_MEDIA", async () => {
    await tables.boards.put({ id: "b-1", name: "Board 1", kind: "board", mindmap_title: "" });
    await tables.cards.put({
      id: "c-1",
      title: "Card 1",
      body: "",
      card_type: "untyped",
      curation_status: "inbox",
      created_at: "t",
      updated_at: "t",
    });

    // 收藏夾區分大小寫精確比對
    const colA = await driver.createLiteratureCollection("Paper");
    const colLower = await driver.createLiteratureCollection("paper");
    expect(colA.id).not.toBe(colLower.id);
    await expect(driver.createLiteratureCollection("  Paper  ")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });
    await expect(driver.renameLiteratureCollection(colLower.id, "Paper")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });

    const longBody = "X".repeat(350) + ` ![](media:${MEDIA_LIT})`;
    const lit1 = await driver.createLiterature({
      title: "Fascia Review",
      author: "Stecco",
      url: "https://example.com/fascia",
      captured_on: "2026-05-01",
      body: longBody,
      collection_id: colA.id,
    });
    expect(lit1.collections).toEqual([{ id: colA.id, name: "Paper" }]);
    expect(lit1.warnings).toEqual([{ code: "MISSING_MEDIA", ids: [MEDIA_LIT] }]);

    // 加入媒體後警告消失
    await tables.media.put({ id: MEDIA_LIT, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });
    expect((await driver.getLiterature(lit1.id)).warnings).toEqual([]);

    const lit2 = await driver.createLiterature({ title: "Uncited Note", body: "plain text" });

    // addLiteratureToCollection 冪等
    expect(await driver.addLiteratureToCollection(colA.id, lit1.id)).toEqual({ existed: true });
    expect(await driver.addLiteratureToCollection(colA.id, lit2.id)).toEqual({ existed: false });

    // 卡片引用冪等與衝突 422
    const cit1 = await driver.putCardLiterature("c-1", { literature_id: lit1.id, locator: "  p. 10  " });
    expect(cit1.existed).toBe(false);
    expect(cit1.locator).toBe("p. 10");
    const cit1Dup = await driver.putCardLiterature("c-1", { literature_id: lit1.id, locator: "p. 10" });
    expect(cit1Dup.existed).toBe(true);
    expect(cit1Dup.id).toBe(cit1.id);

    const cit2 = await driver.putCardLiterature("c-1", { literature_id: lit1.id, locator: "p. 20" });
    await expect(driver.patchLiteratureCitation(cit2.id, "p. 10")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });
    expect((await driver.patchLiteratureCitation(cit2.id, " p. 25 ")).locator).toBe("p. 25");

    // cited_card_count 應以不重複 card_id 計數（c-1 引用了 2 個 locator，仍為 1）
    const listAll = await driver.listLiterature({});
    const item1 = listAll.items.find((x) => x.id === lit1.id)!;
    expect(item1.cited_card_count).toBe(1);
    expect(item1.snippet.length).toBe(160);

    // uncited 與 q 篩選（比對 url/author）
    expect((await driver.listLiterature({ uncited: true })).items.map((x) => x.id)).toEqual([lit2.id]);
    expect((await driver.listLiterature({ q: "STECCO" })).items.map((x) => x.id)).toEqual([lit1.id]);
    expect((await driver.listLiterature({ q: "example.com/fascia" })).items.map((x) => x.id)).toEqual([lit1.id]);
    await expect(driver.listLiterature({ collection_id: "missing-col" })).rejects.toMatchObject({ status: 404 });

    // patchLiterature 版本衝突 409 且帶 details.current
    try {
      await driver.patchLiterature(lit1.id, { title: "Conflict" }, "1999-01-01T00:00:00.000Z");
      expect.unreachable("應拋 STALE_VERSION");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).code).toBe("STALE_VERSION");
      expect((e as ApiError).status).toBe(409);
      expect(((e as ApiError).details as any)?.current?.id).toBe(lit1.id);
    }

    // addLiteratureToBoard 重複 422、snippet 300 字、預設寬 280
    const placed = await driver.addLiteratureToBoard("b-1", { literature_id: lit1.id, x: 10, y: 20 });
    expect(placed.w).toBe(280);
    expect(placed.h).toBeNull();
    expect(placed.snippet.length).toBe(300);
    await expect(driver.addLiteratureToBoard("b-1", { literature_id: lit1.id, x: 0, y: 0 })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });

    const board = await driver.getBoard("b-1");
    expect(board.literatures).toHaveLength(1);
    expect(board.literatures![0].snippet.length).toBe(300);

    const moved = await driver.patchBoardLiterature("b-1", lit1.id, { x: 55, h: 190 });
    expect(moved.x).toBe(55);
    expect(moved.h).toBe(190);

    // 確認 removeLiteratureFromBoard 不刪文獻本體
    expect(await driver.removeLiteratureFromBoard("b-1", lit1.id)).toEqual({ removed: true });
    expect(await tables.literature.get(lit1.id)).toBeTruthy();

    // 引用與收藏夾移除
    expect(await driver.deleteLiteratureCitation(cit2.id)).toEqual({ removed: true });
    expect((await driver.listCardLiterature("c-1")).citations).toHaveLength(1);
    expect(await driver.removeLiteratureFromCollection(colA.id, lit2.id)).toEqual({ removed: true });
    expect(await driver.deleteLiteratureCollection(colA.id)).toEqual({ deleted: true, item_count: 1 });
    expect(await tables.literature.get(lit1.id)).toBeTruthy();
  });

  it("級聯刪除：deleteLiterature、deleteBoard、deleteCard", async () => {
    await tables.boards.put({ id: "b-1", name: "B1", kind: "board", mindmap_title: "" });
    await tables.boards.put({ id: "b-2", name: "B2", kind: "board", mindmap_title: "" });
    await tables.cards.put({ id: "c-1", title: "C1", body: "", card_type: "untyped", curation_status: "inbox", created_at: "t", updated_at: "t" });
    await tables.cards.put({ id: "c-2", title: "C2", body: "", card_type: "untyped", curation_status: "inbox", created_at: "t", updated_at: "t" });
    const col = await driver.createLiteratureCollection("Col");
    const lit1 = await driver.createLiterature({ title: "L1", collection_id: col.id });
    const lit2 = await driver.createLiterature({ title: "L2", collection_id: col.id });
    await driver.putCardLiterature("c-1", { literature_id: lit1.id, locator: "p.1" });
    await driver.putCardLiterature("c-1", { literature_id: lit2.id, locator: "p.2" });
    await driver.putCardLiterature("c-2", { literature_id: lit2.id, locator: "p.3" });
    await driver.addLiteratureToBoard("b-1", { literature_id: lit1.id, x: 0, y: 0 });
    await driver.addLiteratureToBoard("b-1", { literature_id: lit2.id, x: 0, y: 0 });
    await driver.addLiteratureToBoard("b-2", { literature_id: lit2.id, x: 0, y: 0 });

    const preview = await driver.literatureDeletePreview(lit1.id);
    expect(preview).toEqual({ card_count: 1, citation_count: 1, board_count: 1, board_names: ["B1"] });

    await driver.deleteLiterature(lit1.id);
    expect(await tables.literature.get(lit1.id)).toBeUndefined();
    expect(await tables.board_literatures.get(["b-1", lit1.id])).toBeUndefined();
    expect(await tables.literature_collection_items.get([col.id, lit1.id])).toBeUndefined();
    expect(await tables.cards.get("c-1")).toBeTruthy();

    await driver.deleteBoard("b-1");
    expect(await tables.board_literatures.get(["b-1", lit2.id])).toBeUndefined();
    expect(await tables.board_literatures.get(["b-2", lit2.id])).toBeTruthy();

    await driver.deleteCard("c-1");
    expect((await driver.getLiterature(lit2.id)).citations.map((c) => c.card_id)).toEqual(["c-2"]);
  });

  it("syncExport 輸出 5 鍵物件，importPackageOverwrite 支援保留修剪、無效外鍵 422 與步驟 9 保護本機文獻圖片", async () => {
    await tables.boards.put({ id: "b-1", name: "B1", kind: "board", mindmap_title: "" });
    await tables.cards.put({
      id: "c-1",
      title: "C1",
      body: `![](media:${MEDIA_CARD})`,
      card_type: "untyped",
      curation_status: "inbox",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
    });
    const col = await driver.createLiteratureCollection("SavedCol");
    const lit = await driver.createLiterature({
      title: "With Media",
      body: `原文插圖 ![](media:${MEDIA_LIT})`,
      collection_id: col.id,
    });
    await driver.putCardLiterature("c-1", { literature_id: lit.id, locator: "ch.2" });
    await driver.addLiteratureToBoard("b-1", { literature_id: lit.id, x: 12, y: 34, w: 300, h: 180 });
    await tables.media.put({ id: MEDIA_CARD, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });
    await tables.media.put({ id: MEDIA_LIT, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });
    await tables.media.put({ id: MEDIA_ORPHAN, kind: "image", mime: "image/png", byte_size: 1, data_blob: new Blob(), created_at: "t" });

    const exported = await driver.syncExport();
    expect(exported.literature).toBeDefined();
    expect(exported.literature!.items).toHaveLength(1);
    expect(exported.literature!.collections).toHaveLength(1);
    expect(exported.literature!.collection_items).toHaveLength(1);
    expect(exported.literature!.citations).toHaveLength(1);
    expect(exported.literature!.board_placements).toHaveLength(1);

    // 無效外鍵必須在清表前拋 422，原資料保留
    const badPkg: SyncPackage = {
      ...exported,
      literature: {
        ...exported.literature!,
        citations: [{ id: "bad", card_id: "c-missing", literature_id: lit.id, locator: "", created_at: "t" }],
      },
    };
    await expect(driver.importPackageOverwrite(badPkg)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });
    expect(await tables.literature.get(lit.id)).toBeTruthy();

    // pkg.literature === undefined：保留本機文獻，且步驟 9 不可刪除 MEDIA_LIT，但應清掉 MEDIA_ORPHAN
    const legacyNoLit: SyncPackage = {
      ...exported,
      literature: undefined,
    };
    await driver.importPackageOverwrite(legacyNoLit);
    expect(await tables.literature.get(lit.id)).toBeTruthy();
    expect(await tables.card_literature.toArray()).toHaveLength(1);
    expect(await tables.board_literatures.get(["b-1", lit.id])).toBeTruthy();
    expect(await tables.media.get(MEDIA_CARD)).toBeTruthy();
    expect(await tables.media.get(MEDIA_LIT)).toBeTruthy();
    expect(await tables.media.get(MEDIA_ORPHAN)).toBeUndefined();

    // board_placements: [] 明確清空擺放但保留文獻
    await driver.importPackageOverwrite({
      ...exported,
      literature: {
        ...exported.literature!,
        board_placements: [],
      },
    });
    expect(await tables.literature.get(lit.id)).toBeTruthy();
    expect(await tables.board_literatures.toArray()).toEqual([]);
  });
});
