// @depends-on ../../api.ts (ApiError)
// @depends-on ../../types.ts (BoardQuestion, QuestionKind, QuestionStatus, QuestionRelationType, QUESTION_RELATION_TYPES, QUESTION_DIRECTED_RELATIONS)
// @depends-on backend boards.py::_path_names, _ancestors, _descendants, _put_question_relation / schemas.py::SyncBoardQuestionItem, SyncQuestionRelationItem
import { ApiError } from "../../api";
import {
  QUESTION_DIRECTED_RELATIONS,
  QUESTION_RELATION_TYPES,
  type BoardQuestion,
  type QuestionKind,
  type QuestionRelationType,
  type QuestionStatus,
} from "../../types";

export const QUESTION_DEFAULT_W = 260;
export const QUESTION_DEFAULT_H = 120;
export const QUESTION_PROMOTE_GAP = 32;
export const QUESTION_NEW_GAP = 40;
export const QUESTION_FIRST_POS = 80;
export const QUESTION_REASON_MAX = 1000;

export interface BoardQuestionSyncItem extends BoardQuestion {
  board_id: string;
}

export interface QuestionRelationSyncItem {
  id: string;
  board_a: string;
  board_b: string;
  relation_type: QuestionRelationType;
  created_at: string;
}

const VALID_KINDS = new Set<string>(["question", "idea"]);
const VALID_STATUSES = new Set<string>(["open", "splitting", "concluded"]);
const VALID_REL_TYPES = new Set<string>(QUESTION_RELATION_TYPES);

export function isValidQuestionKind(raw: string): raw is QuestionKind {
  return VALID_KINDS.has(raw);
}

export function isValidQuestionStatus(raw: string): raw is QuestionStatus {
  return VALID_STATUSES.has(raw);
}

export function isValidQuestionRelationType(raw: string): raw is QuestionRelationType {
  return VALID_REL_TYPES.has(raw);
}

/**
 * 對稱類型（related／analogy／contradicts）強制 board_a < board_b；
 * 有方向類型（extends／supports）保留 source → target；
 * 自指一律拋 422 VALIDATION_ERROR。
 */
export function normalizeQuestionRelationEndpoints(
  sourceBoardId: string,
  targetBoardId: string,
  relationType: QuestionRelationType,
): [string, string] {
  if (!isValidQuestionRelationType(relationType)) {
    throw new ApiError("VALIDATION_ERROR", `不支援的問題關聯類型：${String(relationType)}`, 422);
  }
  if (sourceBoardId === targetBoardId) {
    throw new ApiError("VALIDATION_ERROR", "問題不能和自己建立關聯", 422, { board_id: sourceBoardId });
  }
  if (!QUESTION_DIRECTED_RELATIONS.has(relationType) && sourceBoardId > targetBoardId) {
    return [targetBoardId, sourceBoardId];
  }
  return [sourceBoardId, targetBoardId];
}

export function validateBoardQuestionFields(q: {
  board_id: string;
  parent_board_id: string | null;
  kind: string;
  status: string;
  reason?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  archived_at: string | null;
}): void {
  if (!isValidQuestionKind(q.kind)) {
    throw new ApiError("VALIDATION_ERROR", `不合法的問題類型：${q.kind}`, 422, { board_id: q.board_id });
  }
  if (!isValidQuestionStatus(q.status)) {
    throw new ApiError("VALIDATION_ERROR", `不合法的問題狀態：${q.status}`, 422, { board_id: q.board_id });
  }
  if (q.reason !== undefined && q.reason.length > QUESTION_REASON_MAX) {
    throw new ApiError("VALIDATION_ERROR", `拆分原因長度不可超過 ${QUESTION_REASON_MAX} 字`, 422);
  }
  if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) {
    throw new ApiError("VALIDATION_ERROR", "問題節點座標必須為有限數值", 422, { board_id: q.board_id });
  }
  if (!Number.isFinite(q.w) || !Number.isFinite(q.h) || q.w <= 0 || q.h <= 0) {
    throw new ApiError("VALIDATION_ERROR", "問題節點尺寸必須為大於 0 的有限數值", 422, { board_id: q.board_id });
  }
  if (q.parent_board_id !== null && q.parent_board_id === q.board_id) {
    throw new ApiError("VALIDATION_ERROR", "問題白板的 parent_board_id 不可指向自己", 422, { board_id: q.board_id });
  }
  if (q.parent_board_id === null && q.archived_at === null) {
    throw new ApiError("VALIDATION_ERROR", "非封存的問題白板必須指定 parent_board_id", 422, { board_id: q.board_id });
  }
}

export interface BoardHierarchyEntry {
  id: string;
  name: string;
  question?: BoardQuestion | null;
}

/** 計算由最上層到母白板的祖先清單（不含自己）；遇循環拋 409 CYCLE_DETECTED。 */
export function computeQuestionAncestors(
  boardsById: ReadonlyMap<string, BoardHierarchyEntry>,
  boardId: string,
): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>([boardId]);
  let curId = boardId;
  while (true) {
    const parentId = boardsById.get(curId)?.question?.parent_board_id ?? null;
    if (parentId === null) break;
    if (seen.has(parentId)) {
      throw new ApiError("CYCLE_DETECTED", "問題白板的上下層關係出現循環，資料異常", 409, { board_id: boardId });
    }
    const parent = boardsById.get(parentId);
    if (!parent) {
      throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: parentId });
    }
    seen.add(parentId);
    out.push({ id: parent.id, name: parent.name });
    curId = parentId;
  }
  out.reverse();
  return out;
}

/** 計算封存時儲存的完整名稱路徑（含自己，以 " / " 分隔）；遇循環拋 409 CYCLE_DETECTED。 */
export function computeQuestionPathNames(
  boardsById: ReadonlyMap<string, BoardHierarchyEntry>,
  boardId: string,
): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let curId: string | null = boardId;
  while (curId !== null) {
    if (seen.has(curId)) {
      throw new ApiError("CYCLE_DETECTED", "問題白板的上下層關係出現循環，資料異常", 409, { board_id: boardId });
    }
    const b = boardsById.get(curId);
    if (!b) {
      throw new ApiError("NOT_FOUND", "白板不存在", 404, { board_id: curId });
    }
    seen.add(curId);
    names.push(b.name);
    curId = b.question?.parent_board_id ?? null;
  }
  return names.reverse().join(" / ");
}

/** 收集自己以外的所有後代（含已封存者），依 (depth, name) 排序；以 visited 防止無窮迴圈。 */
export function computeQuestionDescendants(
  boards: ReadonlyArray<BoardHierarchyEntry>,
  rootId: string,
): { id: string; name: string; parent_board_id: string | null; depth: number; archived: boolean }[] {
  const childrenByParent = new Map<string, BoardHierarchyEntry[]>();
  for (const b of boards) {
    const pid = b.question?.parent_board_id ?? null;
    if (pid === null) continue;
    const list = childrenByParent.get(pid) ?? [];
    list.push(b);
    childrenByParent.set(pid, list);
  }
  const visited = new Set<string>([rootId]);
  const out: { id: string; name: string; parent_board_id: string | null; depth: number; archived: boolean }[] = [];
  const queue: { id: string; depth: number }[] = [{ id: rootId, depth: 0 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const kids = childrenByParent.get(cur.id) ?? [];
    for (const kid of kids) {
      if (visited.has(kid.id)) continue;
      visited.add(kid.id);
      out.push({
        id: kid.id,
        name: kid.name,
        parent_board_id: kid.question?.parent_board_id ?? null,
        depth: cur.depth + 1,
        archived: Boolean(kid.question?.archived_at),
      });
      queue.push({ id: kid.id, depth: cur.depth + 1 });
    }
  }
  out.sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name));
  return out;
}

export function assertNoQuestionCycleOnMove(
  boards: ReadonlyArray<BoardHierarchyEntry>,
  boardId: string,
  newParentBoardId: string,
): void {
  if (newParentBoardId === boardId) {
    throw new ApiError("CYCLE_DETECTED", "不能移到自己或自己的後代底下", 409, {
      board_id: boardId,
      new_parent_board_id: newParentBoardId,
    });
  }
  const desc = computeQuestionDescendants(boards, boardId);
  if (desc.some((d) => d.id === newParentBoardId)) {
    throw new ApiError("CYCLE_DETECTED", "不能移到自己或自己的後代底下", 409, {
      board_id: boardId,
      new_parent_board_id: newParentBoardId,
    });
  }
}

export function assertQuestionParentMapAcyclic(parentByBoard: ReadonlyMap<string, string | null>): void {
  const state = new Map<string, 1 | 2>(); // 1=visiting, 2=done
  for (const bid of parentByBoard.keys()) {
    if (state.get(bid) === 2) continue;
    const stack: string[] = [];
    let cur: string | null = bid;
    while (cur !== null) {
      const st = state.get(cur);
      if (st === 1) {
        throw new ApiError("CYCLE_DETECTED", "備份中的問題白板階層存在循環，無法還原", 409, { board_id: cur });
      }
      if (st === 2 || !parentByBoard.has(cur)) break;
      state.set(cur, 1);
      stack.push(cur);
      cur = parentByBoard.get(cur) ?? null;
    }
    for (const visitedId of stack) state.set(visitedId, 2);
  }
}

export function resolveQuestionsAndRelationsForOverwrite(opts: {
  incomingQuestions: ReadonlyArray<BoardQuestionSyncItem> | undefined;
  incomingRelations: ReadonlyArray<QuestionRelationSyncItem> | undefined;
  keptQuestions: ReadonlyArray<BoardQuestionSyncItem>;
  keptRelations: ReadonlyArray<QuestionRelationSyncItem>;
  importedBoardIds: ReadonlySet<string>;
  fallbackNow: () => string;
}): {
  questionByBoard: Map<string, BoardQuestion>;
  relations: QuestionRelationSyncItem[];
  questionsPruned: number;
  relationsPruned: number;
} {
  const questionByBoard = new Map<string, BoardQuestion>();
  let questionsPruned = 0;

  if (opts.incomingQuestions !== undefined) {
    if (!Array.isArray(opts.incomingQuestions)) {
      throw new ApiError("VALIDATION_ERROR", "備份中的 board_questions 必須為陣列", 422);
    }
    const parentByBoard = new Map<string, string | null>();
    for (const raw of opts.incomingQuestions) {
      const item: BoardQuestionSyncItem = {
        board_id: raw.board_id,
        parent_board_id: raw.parent_board_id ?? null,
        kind: raw.kind ?? "question",
        status: raw.status ?? "open",
        reason: raw.reason ?? "",
        x: raw.x,
        y: raw.y,
        w: raw.w,
        h: raw.h,
        archived_at: raw.archived_at ?? null,
        archive_reason: raw.archive_reason ?? "",
        archive_path: raw.archive_path ?? "",
        created_at: raw.created_at || opts.fallbackNow(),
      };
      validateBoardQuestionFields(item);
      if (!opts.importedBoardIds.has(item.board_id)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的問題白板參照不存在的白板，無法還原", 422, {
          board_id: item.board_id,
        });
      }
      if (item.parent_board_id !== null && !opts.importedBoardIds.has(item.parent_board_id)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的問題白板母白板不存在，無法還原", 422, {
          board_id: item.board_id,
          parent_board_id: item.parent_board_id,
        });
      }
      const { board_id, ...rest } = item;
      questionByBoard.set(board_id, rest);
      parentByBoard.set(board_id, item.parent_board_id);
    }
    assertQuestionParentMapAcyclic(parentByBoard);
  } else {
    const keptValid = opts.keptQuestions.filter(
      (q) =>
        opts.importedBoardIds.has(q.board_id) &&
        (q.parent_board_id === null || opts.importedBoardIds.has(q.parent_board_id)),
    );
    const parentByBoard = new Map<string, string | null>(keptValid.map((q) => [q.board_id, q.parent_board_id]));
    const cyclic = new Set<string>();
    for (const q of keptValid) {
      const seen = new Set<string>();
      let cur: string | null = q.board_id;
      while (cur !== null && parentByBoard.has(cur)) {
        if (seen.has(cur)) {
          seen.forEach((id) => cyclic.add(id));
          break;
        }
        seen.add(cur);
        cur = parentByBoard.get(cur) ?? null;
      }
    }
    for (const q of keptValid) {
      if (cyclic.has(q.board_id)) continue;
      const { board_id, ...rest } = q;
      questionByBoard.set(board_id, rest);
    }
    questionsPruned = opts.keptQuestions.length - questionByBoard.size;
  }

  const relations: QuestionRelationSyncItem[] = [];
  let relationsPruned = 0;

  if (opts.incomingRelations !== undefined) {
    if (!Array.isArray(opts.incomingRelations)) {
      throw new ApiError("VALIDATION_ERROR", "備份中的 question_relations 必須為陣列", 422);
    }
    const seenKeys = new Set<string>();
    const seenIds = new Set<string>();
    for (const raw of opts.incomingRelations) {
      const [board_a, board_b] = normalizeQuestionRelationEndpoints(raw.board_a, raw.board_b, raw.relation_type);
      if (!opts.importedBoardIds.has(board_a) || !opts.importedBoardIds.has(board_b)) {
        throw new ApiError("VALIDATION_ERROR", "備份中的問題關聯參照不存在的白板，無法還原", 422, {
          relation_id: raw.id,
          board_a,
          board_b,
        });
      }
      const key = `${board_a}:${board_b}:${raw.relation_type}`;
      if (seenIds.has(raw.id) || seenKeys.has(key)) continue;
      seenIds.add(raw.id);
      seenKeys.add(key);
      relations.push({
        id: raw.id,
        board_a,
        board_b,
        relation_type: raw.relation_type,
        created_at: raw.created_at || opts.fallbackNow(),
      });
    }
  } else {
    const seenKeys = new Set<string>();
    for (const raw of opts.keptRelations) {
      if (!opts.importedBoardIds.has(raw.board_a) || !opts.importedBoardIds.has(raw.board_b)) continue;
      if (raw.board_a === raw.board_b || !isValidQuestionRelationType(raw.relation_type)) continue;
      const [board_a, board_b] = normalizeQuestionRelationEndpoints(raw.board_a, raw.board_b, raw.relation_type);
      const key = `${board_a}:${board_b}:${raw.relation_type}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      relations.push({
        id: raw.id,
        board_a,
        board_b,
        relation_type: raw.relation_type,
        created_at: raw.created_at || opts.fallbackNow(),
      });
    }
    relationsPruned = opts.keptRelations.length - relations.length;
  }

  return { questionByBoard, relations, questionsPruned, relationsPruned };
}
