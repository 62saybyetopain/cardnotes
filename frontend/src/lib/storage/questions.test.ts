import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api";
import type { BoardQuestion, SyncPackage } from "../../types";
import { db } from "./dexieDb";
import { IndexedDbDriver } from "./indexedDbDriver";
import {
  QUESTION_DEFAULT_H,
  QUESTION_DEFAULT_W,
  QUESTION_FIRST_POS,
  QUESTION_NEW_GAP,
  QUESTION_PROMOTE_GAP,
  assertNoQuestionCycleOnMove,
  assertQuestionParentMapAcyclic,
  computeQuestionAncestors,
  computeQuestionPathNames,
  normalizeQuestionRelationEndpoints,
  resolveQuestionsAndRelationsForOverwrite,
  validateBoardQuestionFields,
} from "./questionHelpers";

function serializeKey(k: any): string {
  return Array.isArray(k) ? JSON.stringify(k) : String(k);
}

function createMemTable<T extends Record<string, any>>(keyFn: (row: T) => any) {
  const store = new Map<string, T>();

  const matches = (row: T, field: any, op: "equals" | "anyOf", val: any) => {
    if (typeof field === "object" && field !== null) {
      return Object.entries(field).every(([k, v]) => row[k] === v);
    }
    if (op === "anyOf") return Array.isArray(val) && val.includes(row[field]);
    return row[field] === val;
  };

  const makeCollection = (filterFn: (row: T) => boolean) => ({
    filter: (fn: (row: T) => boolean) => makeCollection((r) => filterFn(r) && fn(r)),
    toArray: async () => Array.from(store.values()).filter(filterFn),
    first: async () => Array.from(store.values()).find(filterFn),
    count: async () => Array.from(store.values()).filter(filterFn).length,
    modify: async (fnOrObj: ((row: T) => void) | Partial<T>) => {
      for (const [k, row] of Array.from(store.entries())) {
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
    bulkAdd: async (rows: T[]) => {
      for (const row of rows) {
        const k = keyFn(row);
        const sk = serializeKey(k);
        if (store.has(sk)) throw new Error(`Duplicate key: ${sk}`);
        store.set(sk, { ...row });
      }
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

function makeQ(overrides: Partial<BoardQuestion> = {}): BoardQuestion {
  return {
    parent_board_id: "root",
    kind: "question",
    status: "open",
    reason: "",
    x: 10,
    y: 20,
    w: 260,
    h: 120,
    archived_at: null,
    archive_reason: "",
    archive_path: "",
    created_at: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("questionHelpers 純函式", () => {
  it("對稱關聯強制 board_a < board_b；有向關聯保留方向；自指與非法類型拋 422", () => {
    expect(normalizeQuestionRelationEndpoints("z", "a", "related")).toEqual(["a", "z"]);
    expect(normalizeQuestionRelationEndpoints("z", "a", "analogy")).toEqual(["a", "z"]);
    expect(normalizeQuestionRelationEndpoints("z", "a", "contradicts")).toEqual(["a", "z"]);
    expect(normalizeQuestionRelationEndpoints("z", "a", "extends")).toEqual(["z", "a"]);
    expect(normalizeQuestionRelationEndpoints("z", "a", "supports")).toEqual(["z", "a"]);

    try {
      normalizeQuestionRelationEndpoints("a", "a", "related");
      expect.fail("expected 422");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(422);
    }

    expect(() => normalizeQuestionRelationEndpoints("a", "b", "unknown" as any)).toThrowError(ApiError);
  });

  it("單層與多層循環偵測拋 409 CYCLE_DETECTED", () => {
    const cyclicTwo = new Map<string, string | null>([
      ["a", "b"],
      ["b", "a"],
    ]);
    try {
      assertQuestionParentMapAcyclic(cyclicTwo);
      expect.fail("expected 409");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).code).toBe("CYCLE_DETECTED");
      expect((e as ApiError).status).toBe(409);
    }

    const cyclicThree = new Map<string, string | null>([
      ["a", "c"],
      ["b", "a"],
      ["c", "b"],
    ]);
    expect(() => assertQuestionParentMapAcyclic(cyclicThree)).toThrowError(ApiError);

    const boards = [
      { id: "a", name: "A", question: makeQ({ parent_board_id: "c" }) },
      { id: "b", name: "B", question: makeQ({ parent_board_id: "a" }) },
      { id: "c", name: "C", question: makeQ({ parent_board_id: "b" }) },
    ];
    const byId = new Map(boards.map((b) => [b.id, b]));
    expect(() => computeQuestionAncestors(byId, "a")).toThrowError(ApiError);
    expect(() => computeQuestionPathNames(byId, "a")).toThrowError(ApiError);

    const tree = [
      { id: "root", name: "Root", question: null },
      { id: "q1", name: "Q1", question: makeQ({ parent_board_id: "root" }) },
      { id: "q2", name: "Q2", question: makeQ({ parent_board_id: "q1" }) },
    ];
    expect(() => assertNoQuestionCycleOnMove(tree, "q1", "q1")).toThrowError(ApiError);
    expect(() => assertNoQuestionCycleOnMove(tree, "q1", "q2")).toThrowError(ApiError);
    expect(() => assertNoQuestionCycleOnMove(tree, "q2", "root")).not.toThrow();
  });

  it("board_questions 欄位不變量檢查", () => {
    expect(() =>
      validateBoardQuestionFields({ board_id: "q1", ...makeQ({ parent_board_id: "root" }) }),
    ).not.toThrow();
    expect(() =>
      validateBoardQuestionFields({ board_id: "q1", ...makeQ({ parent_board_id: "q1" }) }),
    ).toThrowError(ApiError);
    expect(() =>
      validateBoardQuestionFields({ board_id: "q1", ...makeQ({ parent_board_id: null, archived_at: null }) }),
    ).toThrowError(ApiError);
    expect(() =>
      validateBoardQuestionFields({
        board_id: "q1",
        ...makeQ({ parent_board_id: null, archived_at: "2027-01-01T00:00:00.000Z" }),
      }),
    ).not.toThrow();
    expect(() => validateBoardQuestionFields({ board_id: "q1", ...makeQ({ w: 0 }) })).toThrowError(ApiError);
    expect(() => validateBoardQuestionFields({ board_id: "q1", ...makeQ({ h: -10 }) })).toThrowError(ApiError);
    expect(() => validateBoardQuestionFields({ board_id: "q1", ...makeQ({ kind: "bad" as any }) })).toThrowError(ApiError);
    expect(() => validateBoardQuestionFields({ board_id: "q1", ...makeQ({ status: "bad" as any }) })).toThrowError(ApiError);
  });

  it("resolveQuestionsAndRelationsForOverwrite 缺席保留並修剪孤兒與環狀異常", () => {
    const res = resolveQuestionsAndRelationsForOverwrite({
      incomingQuestions: undefined,
      incomingRelations: undefined,
      keptQuestions: [
        { board_id: "q1", ...makeQ({ parent_board_id: "root" }) },
        { board_id: "q_orphan", ...makeQ({ parent_board_id: "gone" }) },
        { board_id: "c1", ...makeQ({ parent_board_id: "c2" }) },
        { board_id: "c2", ...makeQ({ parent_board_id: "c1" }) },
      ],
      keptRelations: [
        { id: "r1", board_a: "q1", board_b: "root", relation_type: "related", created_at: "2027-01-01T00:00:00.000Z" },
        { id: "r2", board_a: "q1", board_b: "gone", relation_type: "supports", created_at: "2027-01-01T00:00:00.000Z" },
      ],
      importedBoardIds: new Set(["root", "q1", "c1", "c2"]),
      fallbackNow: () => "2027-01-02T00:00:00.000Z",
    });
    expect(Array.from(res.questionByBoard.keys())).toEqual(["q1"]);
    expect(res.questionsPruned).toBe(3);
    expect(res.relations).toHaveLength(1);
    expect(res.relations[0].board_a).toBe("q1");
    expect(res.relations[0].board_b).toBe("root");
    expect(res.relationsPruned).toBe(1);
  });
});

describe("IndexedDbDriver 問題子板、導航器、關聯與封存守門", () => {
  let driver: IndexedDbDriver;
  let tables: Record<string, any>;

  beforeEach(() => {
    tables = stubDexieTables();
    driver = new IndexedDbDriver();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("建立、更新、導航頁、listBoards／getBoard 與 moveBoardQuestion 流程", async () => {
    const root = await driver.createBoard("Root");
    const other = await driver.createBoard("Other");
    const q1 = await driver.createBoardQuestion(root.id, { name: "Q1", x: 100, y: 120, w: 200, reason: "why" });
    const q1a = await driver.createBoardQuestion(q1.id, { name: "Q1A", x: 50, y: 60 });

    expect(q1.question?.w).toBe(200);
    expect(q1.question?.h).toBe(QUESTION_DEFAULT_H);
    const patched = await driver.patchBoardQuestion(q1.id, { status: "splitting", kind: "idea", h: 150 });
    expect(patched.status).toBe("splitting");
    expect(patched.kind).toBe("idea");
    expect(patched.h).toBe(150);

    const card = await driver.createCard();
    await driver.patchCard(card.id, { title: "Card 1", body: "body" }, card.updated_at);
    await driver.addToBoard(q1.id, card.id, 10, 10);
    const note = await driver.createBoardNote(q1.id, { text: "memo", x: 1, y: 2 });
    expect(note.board_id).toBe(q1.id);

    const pageRoot = await driver.boardQuestionPage(root.id);
    expect(pageRoot.self.kind).toBeNull();
    expect(pageRoot.children).toHaveLength(1);
    expect(pageRoot.children[0].board_id).toBe(q1.id);
    expect(pageRoot.children[0].child_count).toBe(1);
    expect(pageRoot.children[0].card_count).toBe(1);
    expect(pageRoot.children[0].note_count).toBe(1);
    expect(pageRoot.children[0].item_count).toBe(2);

    const pageSub = await driver.boardQuestionPage(q1a.id);
    expect(pageSub.path).toEqual([
      { id: root.id, name: "Root" },
      { id: q1.id, name: "Q1" },
    ]);

    const boardRoot = await driver.getBoard(root.id);
    expect(boardRoot.question).toBeNull();
    expect(boardRoot.questions?.map((n) => n.board_id)).toEqual([q1.id]);

    const boardQ1 = await driver.getBoard(q1.id);
    expect(boardQ1.question?.parent_board_id).toBe(root.id);
    expect(boardQ1.questions?.map((n) => n.board_id)).toEqual([q1a.id]);

    // 移動到自己或後代拋 409 CYCLE_DETECTED
    await expect(driver.moveBoardQuestion(q1.id, q1a.id)).rejects.toMatchObject({
      code: "CYCLE_DETECTED",
      status: 409,
    });
    // 移動到同母白板為 no-op
    const noop = await driver.moveBoardQuestion(q1.id, root.id);
    expect(noop.moved).toBe(false);

    // 一般白板移入母白板 -> 新建預設 260x120 question，落在 (80, 80)
    const promoted = await driver.moveBoardQuestion(other.id, q1.id);
    expect(promoted.moved).toBe(true);
    expect(promoted.x).toBe(50 + QUESTION_DEFAULT_W + QUESTION_NEW_GAP);
    expect(promoted.y).toBe(60);
    const otherBoard = await driver.getBoard(other.id);
    expect(otherBoard.question?.w).toBe(QUESTION_DEFAULT_W);
    expect(otherBoard.question?.h).toBe(QUESTION_DEFAULT_H);
    expect(otherBoard.question?.kind).toBe("question");
    expect(otherBoard.question?.status).toBe("open");

    // 退回一般白板
    const demoted = await driver.moveBoardQuestion(other.id, null);
    expect(demoted).toEqual({ moved: true, board_id: other.id, parent_board_id: null, x: null, y: null });
    expect((await driver.getBoard(other.id)).question).toBeNull();

    // 空目標的第一個子問題座標為 (80, 80)
    const firstUnderOther = await driver.moveBoardQuestion(q1a.id, other.id);
    expect(firstUnderOther.x).toBe(QUESTION_FIRST_POS);
    expect(firstUnderOther.y).toBe(QUESTION_FIRST_POS);
  });

  it("deleteBoard 四模式（block / promote / keep_record 封存 / subtree 永久刪除）與 boardDeletePreview", async () => {
    const root = await driver.createBoard("Root");
    const q1 = await driver.createBoardQuestion(root.id, { name: "Q1", x: 100, y: 150, w: 200 });
    const c1 = await driver.createBoardQuestion(q1.id, { name: "Child1", x: 0, y: 0, w: 180 });
    const c2 = await driver.createBoardQuestion(q1.id, { name: "Child2", x: 0, y: 0, w: 220 });
    // 固定建立時間，避免同一毫秒內隨機 UUID 決定排序
    await tables.boards.update(c1.id, { question: { ...c1.question!, created_at: "2027-01-01T00:00:01.000Z" } });
    await tables.boards.update(c2.id, { question: { ...c2.question!, created_at: "2027-01-01T00:00:02.000Z" } });
    const gc = await driver.createBoardQuestion(c1.id, { name: "GrandChild", x: 0, y: 0 });
    const unrelated = await driver.createBoard("Unrelated");

    await driver.createBoardNote(q1.id, { text: "n", x: 1, y: 1 });
    const card = await driver.createCard();
    await driver.patchCard(card.id, { title: "Card", body: "" }, card.updated_at);
    await driver.addToBoard(q1.id, card.id, 1, 1);
    const media = await driver.uploadMedia(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "a.png", { type: "image/png" }));
    const img = await driver.createBoardImage(q1.id, { media_id: media.id, x: 0, y: 0, w: 10, h: 10 });
    await driver.putBoardImageLink(q1.id, img.id, card.id);
    await driver.createQuestionRelation({ source_board_id: q1.id, target_board_id: unrelated.id, relation_type: "supports" });

    const preview = await driver.boardDeletePreview(q1.id);
    expect(preview.is_question).toBe(true);
    expect(preview.archived).toBe(false);
    expect(preview.contents.cards).toBe(1);
    expect(preview.contents.notes).toBe(1);
    expect(preview.contents.images).toBe(1);
    expect(preview.descendants.map((d) => [d.name, d.depth])).toEqual([
      ["Child1", 1],
      ["Child2", 1],
      ["GrandChild", 2],
    ]);

    // 1. block 擋下並帶 children / descendant_count
    await expect(driver.deleteBoard(q1.id)).rejects.toMatchObject({
      code: "IN_USE",
      status: 409,
      details: { descendant_count: 3 },
    });

    // 2. promote：直接子問題改掛祖父母 root，從 (100, 150) 起橫向排開間距 32
    const promRes = await driver.deleteBoard(q1.id, { children: "promote" });
    expect(promRes.promoted_count).toBe(2);
    expect(promRes.deleted_count).toBe(1);
    const bC1 = await driver.getBoard(c1.id);
    const bC2 = await driver.getBoard(c2.id);
    expect(bC1.question?.parent_board_id).toBe(root.id);
    expect(bC1.question?.x).toBe(100);
    expect(bC1.question?.y).toBe(150);
    expect(bC2.question?.parent_board_id).toBe(root.id);
    expect(bC2.question?.x).toBe(100 + 180 + QUESTION_PROMOTE_GAP);
    expect(bC2.question?.y).toBe(150);
    // q1 的關聯隨永久刪除一併清掉；卡片本體保留
    expect((await driver.listAllQuestionRelations()).relations).toHaveLength(0);
    expect((await driver.getCard(card.id)).id).toBe(card.id);
    expect(tables.board_image_links.store.size).toBe(0);

    // 3. keep_record 封存 c1（含後代 gc）：保留內部 parent_board_id、根節點清空並寫 archive_path，關聯保留
    const relC1 = await driver.createQuestionRelation({
      source_board_id: c1.id,
      target_board_id: unrelated.id,
      relation_type: "related",
    });
    const archRes = await driver.deleteBoard(c1.id, {
      children: "subtree",
      keep_record: true,
      reason: "先收起來",
    });
    expect(archRes.archived_count).toBe(2);
    expect(archRes.deleted_count).toBe(0);

    // listBoards 仍回傳已封存問題（與後端一致）
    const listed = (await driver.listBoards()).boards;
    expect(listed.some((b) => b.id === c1.id && Boolean(b.question?.archived_at))).toBe(true);
    expect(listed.some((b) => b.id === gc.id && Boolean(b.question?.archived_at))).toBe(true);

    const archivedRoot = await driver.getBoard(c1.id);
    expect(archivedRoot.question?.parent_board_id).toBeNull();
    expect(archivedRoot.question?.archive_reason).toBe("先收起來");
    expect(archivedRoot.question?.archive_path).toBe("Root / Child1");
    const archivedGc = await driver.getBoard(gc.id);
    expect(archivedGc.question?.parent_board_id).toBe(c1.id);
    expect(archivedGc.question?.archived_at).not.toBeNull();

    // listArchivedQuestions 只列封存根節點
    const archList = (await driver.listArchivedQuestions()).questions;
    expect(archList).toHaveLength(1);
    expect(archList[0].id).toBe(c1.id);
    expect(archList[0].descendant_count).toBe(1);
    expect((await driver.listAllQuestionRelations()).relations.map((r) => r.id)).toEqual([relC1.id]);

    // 4. subtree 永久刪除封存的 c1 與後代 gc，並清掉 question_relations
    const delSub = await driver.deleteBoard(c1.id, { children: "subtree" });
    expect(delSub.deleted_count).toBe(2);
    expect((await driver.listAllQuestionRelations()).relations).toHaveLength(0);
    expect(tables.boards.store.has(c1.id)).toBe(false);
    expect(tables.boards.store.has(gc.id)).toBe(false);
    expect(tables.boards.store.has(c2.id)).toBe(true);
  });

  it("assertWritableBoard：已封存白板拒絕所有寫入（409 INVALID_STATE），但允許 renameBoard、deleteBoard、deleteQuestionRelation", async () => {
    const root = await driver.createBoard("Root");
    const q = await driver.createBoardQuestion(root.id, { name: "Q", x: 10, y: 10 });
    const other = await driver.createBoard("Other");
    const card = await driver.createCard();
    await driver.patchCard(card.id, { title: "Card", body: "" }, card.updated_at);
    const lit = await driver.createLiterature({ title: "Lit" });
    const media = await driver.uploadMedia(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "a.png", { type: "image/png" }));

    await driver.addToBoard(q.id, card.id, 1, 1);
    const group = await driver.createBoardGroup(q.id, { label: "g", x: 0, y: 0 });
    const note = await driver.createBoardNote(q.id, { text: "n", x: 0, y: 0 });
    const sketch = await driver.createBoardSketchNode(q.id, { text: "s", x: 0, y: 0 });
    const img = await driver.createBoardImage(q.id, { media_id: media.id, x: 0, y: 0, w: 10, h: 10 });
    await driver.putBoardImageLink(q.id, img.id, card.id);
    await driver.addLiteratureToBoard(q.id, { literature_id: lit.id, x: 0, y: 0 });
    const rel = await driver.createQuestionRelation({ source_board_id: q.id, target_board_id: other.id, relation_type: "extends" });

    await driver.deleteBoard(q.id, { keep_record: true, reason: "done" });

    const expectLocked = async (p: Promise<any>) => {
      await expect(p).rejects.toMatchObject({ code: "INVALID_STATE", status: 409 });
    };

    await expectLocked(driver.addToBoard(q.id, card.id, 2, 2));
    await expectLocked(driver.patchBoardCards(q.id, [{ card_id: card.id, x: 5, y: 5 }]));
    await expectLocked(driver.removeFromBoard(q.id, card.id));
    await expectLocked(driver.createBoardGroup(q.id, { x: 0, y: 0 }));
    await expectLocked(driver.patchBoardGroup(q.id, group.id, { label: "x" }));
    await expectLocked(driver.deleteBoardGroup(q.id, group.id));
    await expectLocked(driver.createBoardNote(q.id, { x: 0, y: 0 }));
    await expectLocked(driver.patchBoardNote(q.id, note.id, { text: "x" }));
    await expectLocked(driver.deleteBoardNote(q.id, note.id));
    await expectLocked(driver.createBoardSketchNode(q.id, { x: 0, y: 0 }));
    await expectLocked(driver.patchBoardSketchNode(q.id, sketch.id, { text: "x" }));
    await expectLocked(driver.transferSketch(q.id, { mode: "promote" }));
    await expectLocked(driver.transferSketch(other.id, { mode: "transfer", target_board_id: q.id }));
    await expectLocked(driver.createBoardImage(q.id, { media_id: media.id, x: 0, y: 0, w: 10, h: 10 }));
    await expectLocked(driver.patchBoardImage(q.id, img.id, { x: 1 }));
    await expectLocked(driver.deleteBoardImage(q.id, img.id));
    await expectLocked(driver.putBoardImageLink(q.id, img.id, card.id));
    await expectLocked(driver.deleteBoardImageLink(q.id, img.id, card.id));
    await expectLocked(driver.addLiteratureToBoard(q.id, { literature_id: lit.id, x: 0, y: 0 }));
    await expectLocked(driver.patchBoardLiterature(q.id, lit.id, { x: 5 }));
    await expectLocked(driver.removeLiteratureFromBoard(q.id, lit.id));
    await expectLocked(driver.createBoardQuestion(q.id, { name: "sub", x: 0, y: 0 }));
    await expectLocked(driver.patchBoardQuestion(q.id, { status: "concluded" }));
    await expectLocked(driver.moveBoardQuestion(q.id, root.id));
    await expectLocked(driver.createQuestionRelation({ source_board_id: q.id, target_board_id: other.id, relation_type: "related" }));
    await expectLocked(driver.createQuestionRelationsBatch({ source_board_id: other.id, target_board_ids: [q.id], relation_type: "related" }));

    // 放行：renameBoard、deleteQuestionRelation、deleteBoard
    expect((await driver.renameBoard(q.id, "Q Renamed")).name).toBe("Q Renamed");
    expect((await driver.deleteQuestionRelation(rel.id)).deleted).toBe(true);
    expect((await driver.deleteBoard(q.id)).deleted).toBe(true);
  });

  it("createQuestionRelation 冪等與 createQuestionRelationsBatch 原子失敗不寫入", async () => {
    const a = await driver.createBoard("A");
    const b = await driver.createBoard("B");
    const c = await driver.createBoard("C");

    const r1 = await driver.createQuestionRelation({ source_board_id: b.id, target_board_id: a.id, relation_type: "related" });
    const r2 = await driver.createQuestionRelation({ source_board_id: a.id, target_board_id: b.id, relation_type: "related" });
    expect(r1.existed).toBe(false);
    expect(r2).toEqual({ id: r1.id, existed: true });

    const dir = await driver.createQuestionRelation({ source_board_id: b.id, target_board_id: a.id, relation_type: "supports" });
    const bList = (await driver.listQuestionRelations(b.id)).relations;
    const aList = (await driver.listQuestionRelations(a.id)).relations;
    expect(bList.find((x) => x.id === dir.id)?.direction).toBe("outgoing");
    expect(aList.find((x) => x.id === dir.id)?.direction).toBe("incoming");

    // 批次包含自指 -> 全批失敗，c 不應寫入
    await expect(
      driver.createQuestionRelationsBatch({
        source_board_id: a.id,
        target_board_ids: [c.id, a.id],
        relation_type: "analogy",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 422 });
    expect((await driver.listAllQuestionRelations()).relations).toHaveLength(2);
  });

  it("syncExport／importPackageOverwrite：完整往返、壞資料清表前攔截、缺席保留並修剪", async () => {
    const root = await driver.createBoard("Root");
    const q1 = await driver.createBoardQuestion(root.id, { name: "Q1", x: 10, y: 20, reason: "why" });
    const rel = await driver.createQuestionRelation({ source_board_id: q1.id, target_board_id: root.id, relation_type: "extends" });
    const exported = await driver.syncExport();

    expect(exported.board_questions).toHaveLength(1);
    expect(exported.board_questions![0]).toMatchObject({ board_id: q1.id, parent_board_id: root.id, reason: "why" });
    expect(exported.question_relations).toHaveLength(1);
    expect(exported.question_relations![0].id).toBe(rel.id);

    // 壞循環封包：清表前拋 409，既有資料不受影響
    const cyclicPkg: SyncPackage = {
      ...exported,
      board_questions: [
        { board_id: root.id, ...makeQ({ parent_board_id: q1.id }) },
        { board_id: q1.id, ...makeQ({ parent_board_id: root.id }) },
      ],
    };
    await expect(driver.importPackageOverwrite(cyclicPkg)).rejects.toMatchObject({
      code: "CYCLE_DETECTED",
      status: 409,
    });
    expect(tables.boards.store.has(root.id)).toBe(true);
    expect(tables.question_relations.store.has(rel.id)).toBe(true);

    // 無效外鍵關聯封包：清表前拋 422
    const badFkPkg: SyncPackage = {
      ...exported,
      question_relations: [
        { id: "bad", board_a: root.id, board_b: "missing", relation_type: "related", created_at: "2027-01-01T00:00:00.000Z" },
      ],
    };
    await expect(driver.importPackageOverwrite(badFkPkg)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 422,
    });
    expect(tables.question_relations.store.has(rel.id)).toBe(true);

    // 缺席保留並修剪：移除 q1 後，舊封包不含 board_questions/question_relations -> 相關關聯被修剪
    const absentPkg: SyncPackage = {
      ...exported,
      boards: exported.boards.filter((b) => b.id === root.id),
      board_questions: undefined,
      question_relations: undefined,
    };
    await driver.importPackageOverwrite(absentPkg);
    expect(tables.boards.store.size).toBe(1);
    expect(tables.question_relations.store.size).toBe(0);

    // 完整往返
    await driver.importPackageOverwrite(exported);
    expect(tables.boards.store.size).toBe(2);
    expect((await driver.getBoard(q1.id)).question?.parent_board_id).toBe(root.id);
    expect((await driver.listAllQuestionRelations()).relations).toHaveLength(1);
  });
});
