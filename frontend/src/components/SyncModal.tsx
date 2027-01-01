// @depends-on ../api.ts (api)
// @depends-on ../lib/media.ts (mediaUrl)
// @depends-on ../lib/p2p.ts (CloudAuthMode, DriveBackupFile, IPAD_SYNC_FILENAME, collectMediaIds, downloadDriveBackupById, downloadMediaFromCloud, getCloudAuthMode, getGoogleAuthState, getSavedCloudCredential, getSavedOAuthClientId, listDriveBackupFiles, listDriveMediaIndex, markIpadPackageMerged, pullIpadPackageFromCloud, pullP2PPackageFromPc, pullPcBackupFromCloud, runWithConcurrency, saveCloudCredential, saveOAuthClientId, sendP2PPackage, setCloudAuthMode, signInGoogleAccount, signOutGoogleAccount, uploadBackupSnapshotToCloud, uploadPcBackupToCloud)
// @depends-on ../lib/mediaSource.ts (cancelBackgroundMediaPrefetch, startBackgroundMediaPrefetch)
// @depends-on ../lib/storage/index.ts (getPreferredDriverType, storage)
// @depends-on ../lib/storage/index.ts (getPreferredDriverType, storage)
// @depends-on ../types.ts (CARD_TYPE_LABELS, CardDetail, CardType, SyncPackage, SyncDiffReport, SyncCardDiff)
// @depends-on ../styles.css (.sync-fold, .sync-fold-inner, .sync-danger)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { mediaUrl } from "../lib/media";
import { cancelBackgroundMediaPrefetch, startBackgroundMediaPrefetch } from "../lib/mediaSource";
import {
  IPAD_SYNC_FILENAME,
  collectMediaIds,
  downloadDriveBackupById,
  downloadMediaFromCloud,
  getCloudAuthMode,
  getGoogleAuthState,
  getSavedCloudCredential,
  getSavedOAuthClientId,
  listDriveBackupFiles,
  listDriveMediaIndex,
  markIpadPackageMerged,
  pullIpadPackageFromCloud,
  pullP2PPackageFromPc,
  pullPcBackupFromCloud,
  runWithConcurrency,
  saveCloudCredential,
  saveOAuthClientId,
  sendP2PPackage,
  setCloudAuthMode,
  signInGoogleAccount,
  signOutGoogleAccount,
  uploadBackupSnapshotToCloud,
  uploadPcBackupToCloud,
  type CloudAuthMode,
  type DriveBackupFile,
} from "../lib/p2p";
import { getPreferredDriverType, storage } from "../lib/storage";
import {
  CARD_TYPE_LABELS,
  type BoardGroup,
  type BoardNote,
  type BoardSketchEdge,
  type BoardSketchNode,
  type CardDetail,
  type CardType,
  type DailyStreamCardSyncItem,
  type DailyStreamSyncItem,
  type MindNodeSyncItem,
  type SyncCardDiff,
  type SyncDailyStreamDiff,
  type SyncDiffReport,
  type SyncMindmapTitleDiff,
  type SyncMindNodeDiff,
  type SyncPackage,
  type SyncSketchBoardDiff,
} from "../types";

type ExtendedCardDiff = SyncCardDiff & {
  old_card_type?: string;
  new_card_type?: string;
  old_curation_status?: string;
  new_curation_status?: string;
  old_tags?: string[];
  new_tags?: string[];
  old_links?: string[];
  new_links?: string[];
  diff_fields?: string[];
  is_newer?: boolean;
};

function isCardNewer(c: ExtendedCardDiff): boolean {
  if (typeof c.is_newer === "boolean") return c.is_newer;
  return (c.new_updated_at || "") > (c.old_updated_at || "");
}

function formatSyncTime(iso: string | undefined): string {
  if (!iso) return "未知時間";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function formatCardType(t: string | undefined): string {
  if (!t) return "未分類";
  return CARD_TYPE_LABELS[t as CardType] ?? t;
}

function formatCuration(s: string | undefined): string {
  return s === "curated" ? "✓ 已整理" : "📥 待整理（收件夾）";
}

interface Props {
  onClose(): void;
  onApplied(): void;
  report(e: unknown, prefix?: string): void;
  info(text: string): void;
}

export const AUTO_BACKUP_CONFIG_KEY = "cardboard:auto-backup-config";
export const LAST_BACKUP_TIME_KEY = "cardboard:last-auto-backup-time";

export interface AutoBackupConfig {
  enabled: boolean;
  targetPath: string;
  scheduleType: "daily" | "interval";
  dailyTime: string; // "HH:mm"
  intervalHours: number; // 例如 4 小時
}

export function loadAutoBackupConfig(): AutoBackupConfig {
  try {
    const raw = localStorage.getItem(AUTO_BACKUP_CONFIG_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* 忽略損毀設定 */
  }
  return {
    enabled: false,
    targetPath: "",
    scheduleType: "daily",
    dailyTime: "22:00",
    intervalHours: 4,
  };
}

const IPAD_BASELINE_KEY = "cardboard:ipad-sync-baseline";

interface IpadSyncBaseline {
  imported_at: string;
  backup_exported_at: string;
  card_signatures: Record<string, string>;
  stream_signatures?: Record<string, string>;
  mind_node_signatures?: Record<string, string>;
  board_mindmap_titles?: Record<string, string>;
  sketch_board_signatures?: Record<string, string>;
}

function sketchBoardSignature(
  boardKind: string,
  boardId: string,
  nodes: BoardSketchNode[] = [],
  edges: BoardSketchEdge[] = [],
  groups: BoardGroup[] = [],
  notes: BoardNote[] = [],
): string {
  const nStr = nodes
    .filter((n) => n.board_id === boardId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => `${n.id}:${n.updated_at}:${n.text}:${n.role}:${n.style}:${n.color}:${n.done ? 1 : 0}:${Math.round(n.x)},${Math.round(n.y)},${Math.round(n.w)},${Math.round(n.h)}`)
    .join(";");
  const eStr = edges
    .filter((e) => e.board_id === boardId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => `${e.id}:${e.updated_at}:${e.source_kind}:${e.source_id}->${e.target_kind}:${e.target_id}:${e.line_style}:${e.label}`)
    .join(";");
  const gStr = groups
    .filter((g) => g.board_id === boardId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((g) => `${g.id}:${g.label}:${g.color}:${Math.round(g.x)},${Math.round(g.y)},${Math.round(g.w)},${Math.round(g.h)}`)
    .join(";");
  const ntStr = notes
    .filter((nt) => nt.board_id === boardId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((nt) => `${nt.id}:${nt.text}:${nt.color}:${Math.round(nt.x)},${Math.round(nt.y)},${Math.round(nt.w)},${Math.round(nt.h ?? 420)}`)
    .join(";");
  return `${boardKind}|N[${nStr}]|E[${eStr}]|G[${gStr}]|T[${ntStr}]`;
}

function mindNodeSignature(n: MindNodeSyncItem): string {
  return `${n.updated_at}|${n.board_id}|${n.parent_id ?? ""}|${n.sort_order}|${n.type}|${n.text}|${n.edge_label}|${n.ref_id ?? ""}|${n.ref_title_snapshot}|${n.collapsed}`;
}

function streamSignature(s: DailyStreamSyncItem, streamCards: DailyStreamCardSyncItem[] = []): string {
  const boundIds = streamCards
    .filter((b) => b.stream_id === s.id)
    .map((b) => b.card_id)
    .sort()
    .join(",");
  return `${s.updated_at}|${s.day}|${s.kind}|${s.title}|${s.status}|${s.recall_text}|${s.review_text}|${s.peeked_at ?? ""}|${s.unlocked_at ?? ""}|${s.converted_card_id ?? ""}|${boundIds}`;
}

function cardSignature(
  c: CardDetail,
  cardTags: { card_id: string; tag_id: string }[],
  links: { source_id: string; target_id: string; relation_type: string; status?: string; reason?: string }[] = [],
  boardCards: { board_id: string; card_id: string; x?: number; y?: number }[] = [],
): string {
  // 納入 body、card_type、curation_status 與 sources，確保任何欄位修改都能被簽章偵測，不單純依賴 updated_at。
  const tids = cardTags
    .filter((ct) => ct.card_id === c.id)
    .map((ct) => ct.tag_id)
    .sort()
    .join(",");
  const lids = links
    .filter((l) => l.source_id === c.id || l.target_id === c.id)
    .map((l) => `${l.source_id}->${l.target_id}:${l.relation_type}:${l.status ?? ""}:${l.reason ?? ""}`)
    .sort()
    .join(";");
  const bids = boardCards
    .filter((bc) => bc.card_id === c.id)
    .map((bc) => `${bc.board_id}@${Math.round(bc.x ?? 0)},${Math.round(bc.y ?? 0)}`)
    .sort()
    .join(",");
  const srcs = (c.sources ?? []).join(",");
  return `${c.updated_at}|${c.title}|${c.body}|${c.card_type}|${c.curation_status}|${srcs}|${tids}|${lids}|${bids}`;
}

type BaselineStorageDriver = {
  // 原因:泛型預設值與聯集型別被打亂導致語法錯誤；還原為標準寫法。
  getSyncBaseline?: <T = unknown>() => Promise<T | null>;
  setSyncBaseline?: (baseline: unknown) => Promise<void>;
};

async function loadIpadBaseline(): Promise<IpadSyncBaseline | null> {
  const drv = storage as unknown as BaselineStorageDriver;
  if (typeof drv.getSyncBaseline === "function") {
    const parsed = await drv.getSyncBaseline<IpadSyncBaseline>();
    if (parsed && typeof parsed.imported_at === "string") return parsed;
    return null;
  }
  try {
    const raw = localStorage.getItem(IPAD_BASELINE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as IpadSyncBaseline;
    if (parsed && typeof parsed.imported_at === "string") return parsed;
  } catch {
    /* 忽略損毀資料 */
  }
  return null;
}

async function saveIpadBaseline(pkg: SyncPackage): Promise<IpadSyncBaseline> {
  const sigs: Record<string, string> = {};
  const cts = pkg.card_tags ?? [];
  const lks = pkg.links ?? [];
  const bcs = pkg.board_cards ?? [];
  for (const c of pkg.cards ?? []) {
    sigs[c.id] = cardSignature(c, cts, lks, bcs);
  }
  const streamSigs: Record<string, string> = {};
  const dscs = pkg.daily_stream_cards ?? [];
  for (const s of pkg.daily_streams ?? []) {
    streamSigs[s.id] = streamSignature(s, dscs);
  }
  const mindNodeSigs: Record<string, string> = {};
  for (const mn of pkg.mind_nodes ?? []) {
    mindNodeSigs[mn.id] = mindNodeSignature(mn);
  }
  const boardMindmapTitles: Record<string, string> = {};
  const sketchBoardSigs: Record<string, string> = {};
  const sns = pkg.board_sketch_nodes ?? [];
  const ses = pkg.board_sketch_edges ?? [];
  const bgs = pkg.board_groups ?? [];
  const bns = pkg.board_notes ?? [];
  for (const b of pkg.boards ?? []) {
    if (b.mindmap_title !== undefined) {
      boardMindmapTitles[b.id] = b.mindmap_title;
    }
    sketchBoardSigs[b.id] = sketchBoardSignature(b.kind ?? "board", b.id, sns, ses, bgs, bns);
  }
  const baseline: IpadSyncBaseline = {
    imported_at: new Date().toISOString(),
    backup_exported_at: pkg.exported_at || new Date().toISOString(),
    card_signatures: sigs,
    stream_signatures: streamSigs,
    mind_node_signatures: mindNodeSigs,
    board_mindmap_titles: boardMindmapTitles,
    sketch_board_signatures: sketchBoardSigs,
  };
  const drv = storage as unknown as BaselineStorageDriver;
  if (typeof drv.setSyncBaseline === "function") {
    await drv.setSyncBaseline(baseline);
  } else {
    try {
      localStorage.setItem(IPAD_BASELINE_KEY, JSON.stringify(baseline));
    } catch {
      /* 忽略 localStorage 寫入失敗 */
    }
  }
  return baseline;
}

function toDatetimeLocalValue(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 同步完成提示用：讓使用者一眼看出拉到的備份是否過期
function describeBackup(pkg: SyncPackage): string {
  const inbox = pkg.cards.filter((c) => (c.curation_status ?? "inbox") === "inbox").length;
  const t = pkg.exported_at ? new Date(pkg.exported_at).toLocaleString() : "未知";
  return `共 ${pkg.cards.length} 張卡片，其中 ${inbox} 張待整理；備份時間 ${t}`;
}

async function overwriteIpadLocal(pkg: SyncPackage): Promise<boolean> {
  if (pkg.is_partial) {
    throw new Error(
      "此檔案為「篩選變更差異封包」（僅含部分改動卡片），嚴禁執行整庫覆蓋還原！若要完整還原，請匯入「完整全庫備份」或電腦版備份檔。",
    );
  }
  if (typeof storage.importPackageOverwrite !== "function" || typeof storage.findLocalOnlyCards !== "function") {
    throw new Error("目前儲存驅動不是 IndexedDB（dexie），無法執行 iPad 覆蓋匯入。");
  }
  const localOnly = await storage.findLocalOnlyCards(pkg);
  if (localOnly.length > 0) {
    const shown = localOnly
      .slice(0, 5)
      .map((c) => "・" + (c.title || "（無標題）"))
      .join("\n");
    const rest = localOnly.length > 5 ? "\n…另有 " + String(localOnly.length - 5) + " 張" : "";
    const proceed = window.confirm(
      "此 iPad 上有 " +
        String(localOnly.length) +
        " 張卡片不在要覆蓋的電腦備份中：\n" +
        shown +
        rest +
        "\n\n繼續覆蓋會永久刪除它們。\n按「確定」繼續覆蓋，按「取消」中止（iPad 資料不會變動）。",
    );
    if (!proceed) return false;
  }
  // 原因：整庫覆蓋還會清掉 iPad 上封包沒有的白板、便利貼與分組框；它們不在上面的卡片比對內，合併流程也不會把它們同步回電腦端，不先列出就會靜默消失。
  // 比對規則對齊 importPackageOverwrite：分組框一律以封包為準；封包沒帶 board_notes 時，只保留所屬白板仍存在的便利貼。
  const local = await storage.syncExport();
  const incomingBoards = new Set((pkg.boards ?? []).map((b) => b.id));
  const incomingNotes = new Set((pkg.board_notes ?? []).map((n) => n.id));
  const incomingGroups = new Set((pkg.board_groups ?? []).map((g) => g.id));
  const incomingStreams = new Set((pkg.daily_streams ?? []).map((s) => s.id));
  const incomingMindNodes = new Set((pkg.mind_nodes ?? []).map((mn) => mn.id));
  const hasSketchPkg = Array.isArray(pkg.board_sketch_nodes) && Array.isArray(pkg.board_sketch_edges);
  const incomingSketchNodes = new Set((pkg.board_sketch_nodes ?? []).map((sn) => sn.id));
  const incomingSketchEdges = new Set((pkg.board_sketch_edges ?? []).map((se) => se.id));
  const hasImagesPkg = Array.isArray(pkg.board_images) && Array.isArray(pkg.board_image_links);
  const incomingImages = new Set((pkg.board_images ?? []).map((im) => im.id));
  const incomingImageLinks = new Set((pkg.board_image_links ?? []).map((l) => `${l.image_id}:${l.card_id}`));
  const incomingBoardCards = new Set((pkg.board_cards ?? []).map((bc) => `${bc.board_id}:${bc.card_id}`));
  const lostBoards = local.boards.filter((b) => !incomingBoards.has(b.id));
  const lostNotes = (local.board_notes ?? []).filter((n) =>
    pkg.board_notes ? !incomingNotes.has(n.id) : !incomingBoards.has(n.board_id),
  );
  const lostGroups = (local.board_groups ?? []).filter((g) => !incomingGroups.has(g.id));
  const lostStreams = Array.isArray(pkg.daily_streams)
    ? (local.daily_streams ?? []).filter((s) => !incomingStreams.has(s.id))
    : [];
  const lostMindNodes = (local.mind_nodes ?? []).filter((mn) =>
    Array.isArray(pkg.mind_nodes) ? !incomingMindNodes.has(mn.id) : !incomingBoards.has(mn.board_id),
  );
  const lostSketchNodes = (local.board_sketch_nodes ?? []).filter((sn) =>
    hasSketchPkg ? !incomingSketchNodes.has(sn.id) : !incomingBoards.has(sn.board_id),
  );
  const lostSketchEdges = (local.board_sketch_edges ?? []).filter((se) =>
    hasSketchPkg ? !incomingSketchEdges.has(se.id) : !incomingBoards.has(se.board_id),
  );
  const lostImages = (local.board_images ?? []).filter((im) =>
    hasImagesPkg ? !incomingImages.has(im.id) : !incomingBoards.has(im.board_id),
  );
  const incomingImageById = new Map((pkg.board_images ?? []).map((im) => [im.id, im]));
  const changedImages = hasImagesPkg
    ? (local.board_images ?? []).filter((im) => {
        const inc = incomingImageById.get(im.id);
        if (!inc) return false;
        return (
          inc.board_id !== im.board_id ||
          inc.media_id !== im.media_id ||
          inc.x !== im.x ||
          inc.y !== im.y ||
          inc.w !== im.w ||
          inc.h !== im.h ||
          inc.crop_x !== im.crop_x ||
          inc.crop_y !== im.crop_y ||
          inc.crop_w !== im.crop_w ||
          inc.crop_h !== im.crop_h
        );
      })
    : [];
  const keptLocalImgBoard = new Map(
    (local.board_images ?? [])
      .filter((im) => incomingBoards.has(im.board_id))
      .map((im) => [im.id, im.board_id] as [string, string]),
  );
  const lostImageLinks = (local.board_image_links ?? []).filter((l) => {
    if (hasImagesPkg) return !incomingImageLinks.has(`${l.image_id}:${l.card_id}`);
    const bid = keptLocalImgBoard.get(l.image_id);
    return !bid || !incomingBoardCards.has(`${bid}:${l.card_id}`);
  });
  const hasLitPkg = Boolean(pkg.literature);
  const localLit = local.literature;
  const incomingLit = pkg.literature;
  const incomingLitItems = new Set((incomingLit?.items ?? []).map((it) => it.id));
  const incomingLitById = new Map((incomingLit?.items ?? []).map((it) => [it.id, it]));
  const incomingLitCols = new Set((incomingLit?.collections ?? []).map((c) => c.id));
  const incomingLitCits = new Set((incomingLit?.citations ?? []).map((c) => c.id));
  const hasIncomingLitPlacements = Array.isArray(incomingLit?.board_placements);
  const incomingLitPlacements = new Set(
    (incomingLit?.board_placements ?? []).map((p) => `${p.board_id}:${p.literature_id}`),
  );
  const lostLitItems = hasLitPkg ? (localLit?.items ?? []).filter((it) => !incomingLitItems.has(it.id)) : [];
  const changedLitItems = hasLitPkg
    ? (localLit?.items ?? []).filter((it) => {
        const inc = incomingLitById.get(it.id);
        if (!inc) return false;
        return (
          inc.title !== it.title ||
          inc.body !== it.body ||
          inc.author !== it.author ||
          inc.url !== it.url ||
          inc.captured_on !== it.captured_on
        );
      })
    : [];
  const lostLitCols = hasLitPkg ? (localLit?.collections ?? []).filter((c) => !incomingLitCols.has(c.id)) : [];
  const incomingCardIds = new Set((pkg.cards ?? []).map((c) => c.id));
  const lostLitCits = (localLit?.citations ?? []).filter((c) =>
    hasLitPkg ? !incomingLitCits.has(c.id) : !incomingCardIds.has(c.card_id),
  );
  const keptLocalLitIds = hasLitPkg ? incomingLitItems : new Set((localLit?.items ?? []).map((it) => it.id));
  const lostLitPlacements = (localLit?.board_placements ?? []).filter((p) =>
    hasIncomingLitPlacements
      ? !incomingLitPlacements.has(`${p.board_id}:${p.literature_id}`)
      : !incomingBoards.has(p.board_id) || !keptLocalLitIds.has(p.literature_id),
  );
  const hasQuestionsPkg = Array.isArray(pkg.board_questions);
  const hasRelationsPkg = Array.isArray(pkg.question_relations);
  const incomingQByBoard = new Map((pkg.board_questions ?? []).map((q) => [q.board_id, q]));
  const lostQuestions = (local.board_questions ?? []).filter((q) =>
    hasQuestionsPkg
      ? !incomingQByBoard.has(q.board_id)
      : !incomingBoards.has(q.board_id) || (q.parent_board_id !== null && !incomingBoards.has(q.parent_board_id)),
  );
  const changedQuestions = hasQuestionsPkg
    ? (local.board_questions ?? []).filter((q) => {
        const inc = incomingQByBoard.get(q.board_id);
        if (!inc) return false;
        return (
          inc.parent_board_id !== q.parent_board_id ||
          inc.kind !== q.kind ||
          inc.status !== q.status ||
          inc.reason !== q.reason ||
          inc.x !== q.x ||
          inc.y !== q.y ||
          inc.w !== q.w ||
          inc.h !== q.h ||
          inc.archived_at !== q.archived_at ||
          inc.archive_reason !== q.archive_reason ||
          inc.archive_path !== q.archive_path
        );
      })
    : [];
  const incomingRelKeys = new Set(
    (pkg.question_relations ?? []).map((r) => `${r.board_a}:${r.board_b}:${r.relation_type}`),
  );
  const lostRelations = (local.question_relations ?? []).filter((r) =>
    hasRelationsPkg
      ? !incomingRelKeys.has(`${r.board_a}:${r.board_b}:${r.relation_type}`)
      : !incomingBoards.has(r.board_a) || !incomingBoards.has(r.board_b),
  );
  if (
    lostBoards.length +
      lostNotes.length +
      lostGroups.length +
      lostStreams.length +
      lostMindNodes.length +
      lostSketchNodes.length +
      lostSketchEdges.length +
      lostImages.length +
      changedImages.length +
      lostImageLinks.length +
      lostLitItems.length +
      changedLitItems.length +
      lostLitCols.length +
      lostLitCits.length +
      lostLitPlacements.length +
      lostQuestions.length +
      changedQuestions.length +
      lostRelations.length >
    0
  ) {
    const shownBoards = lostBoards
      .slice(0, 5)
      .map((b) => `・${b.kind === "sketch" ? "想法草稿" : "白板"}：` + (b.name || "（未命名）"))
      .join("\n");
    const shownStreams = lostStreams
      .slice(0, 5)
      .map((s) => `・日誌（${s.day}）：` + (s.title || "（無標題）"))
      .join("\n");
    const shownLits = [...lostLitItems, ...changedLitItems]
      .slice(0, 5)
      .map((it) => "・文獻：" + (it.title || "（無標題）"))
      .join("\n");
    const changedImgNote = changedImages.length > 0 ? `、白板圖片變更 ${changedImages.length} 張` : "";
    const litNote =
      lostLitItems.length + changedLitItems.length + lostLitCols.length + lostLitCits.length + lostLitPlacements.length > 0
        ? `、文獻遺失 ${lostLitItems.length} 份、文獻變更 ${changedLitItems.length} 份、收藏夾 ${lostLitCols.length} 個、文獻引用 ${lostLitCits.length} 筆、白板文獻節點 ${lostLitPlacements.length} 個`
        : "";
    const qNote =
      lostQuestions.length + changedQuestions.length + lostRelations.length > 0
        ? `、問題白板結構遺失 ${lostQuestions.length} 個、問題白板變更 ${changedQuestions.length} 個、問題關聯 ${lostRelations.length} 條`
        : "";
    const proceedStructures = window.confirm(
      "此 iPad 上有電腦備份沒有或與備份不同的項目，繼續覆蓋會永久刪除或覆寫它們：\n" +
        `白板／草稿 ${lostBoards.length} 個、便利貼 ${lostNotes.length} 張、分組框 ${lostGroups.length} 個、日誌 ${lostStreams.length} 則、心智圖節點 ${lostMindNodes.length} 個、自由分支格 ${lostSketchNodes.length} 個、自由連線 ${lostSketchEdges.length} 條、白板圖片 ${lostImages.length} 張、圖片連線 ${lostImageLinks.length} 條${changedImgNote}${litNote}${qNote}\n` +
        (shownBoards ? shownBoards + "\n" : "") +
        (shownStreams ? shownStreams + "\n" : "") +
        (shownLits ? shownLits + "\n" : "") +
        "\n按「確定」繼續覆蓋，按「取消」中止（iPad 資料不會變動）。",
    );
    if (!proceedStructures) return false;
  }
  const baseline = await loadIpadBaseline();
  // 原因：拉到比上次同步更舊的備份（例如 Drive 上的備份尚未更新）會讓 iPad 靜默回滾；用 Date.parse 比較，因為兩端時間戳格式不同。
  if (baseline) {
    const incomingMs = Date.parse(pkg.exported_at);
    const baselineMs = Date.parse(baseline.backup_exported_at);
    if (Number.isFinite(incomingMs) && Number.isFinite(baselineMs) && incomingMs < baselineMs) {
      const proceedOld = window.confirm(
        "⚠️ 這份備份（" +
          formatSyncTime(pkg.exported_at) +
          "）比 iPad 上次同步的備份（" +
          formatSyncTime(baseline.backup_exported_at) +
          "）更舊，覆蓋會讓 iPad 回到較舊的狀態。\n\n按「確定」繼續覆蓋，按「取消」中止（iPad 資料不會變動）。",
      );
      if (!proceedOld) return false;
    }
  }
  // 已修改的既有卡片：findLocalOnlyCards 看不到它們，覆蓋後 iPad 上的改動會靜默消失。
  // 以上次同步時記下的簽章為準（存於 IndexedDB sync_meta，與卡片資料同生命週期）
  if (baseline) {
    const localTags = local.card_tags ?? [];
    const localLinks = local.links ?? [];
    const localBcs = local.board_cards ?? [];
    const modified = local.cards.filter((c) => {
      const prev = baseline.card_signatures[c.id];
      // 只要 iPad 本機簽章與上次同步快照不同即代表有未同步變更；移除 incoming.get(c.id) !== c.updated_at，避免僅改連結或白板位置時因 updated_at 未變而漏判並靜默覆蓋。
      return prev !== undefined && cardSignature(c, localTags, localLinks, localBcs) !== prev;
    });
    const localDscs = local.daily_stream_cards ?? [];
    const modifiedStreams = (local.daily_streams ?? []).filter((s) => {
      const prev = baseline.stream_signatures?.[s.id];
      return prev !== undefined && streamSignature(s, localDscs) !== prev;
    });
    const modifiedMindNodes = (local.mind_nodes ?? []).filter((mn) => {
      const prev = baseline.mind_node_signatures?.[mn.id];
      return prev !== undefined && mindNodeSignature(mn) !== prev;
    });
    const modifiedMindmapTitles = local.boards.filter((b) => {
      const prev = baseline.board_mindmap_titles?.[b.id];
      return prev !== undefined && (b.mindmap_title ?? "") !== prev;
    });
    const localSns = local.board_sketch_nodes ?? [];
    const localSes = local.board_sketch_edges ?? [];
    const localBgs = local.board_groups ?? [];
    const localBns = local.board_notes ?? [];
    const modifiedSketchBoards = local.boards.filter((b) => {
      const prev = baseline.sketch_board_signatures?.[b.id];
      if (prev === undefined) return false;
      return sketchBoardSignature(b.kind ?? "board", b.id, localSns, localSes, localBgs, localBns) !== prev;
    });
    if (
      modified.length > 0 ||
      modifiedStreams.length > 0 ||
      modifiedMindNodes.length > 0 ||
      modifiedMindmapTitles.length > 0 ||
      modifiedSketchBoards.length > 0
    ) {
      const shown = [
        ...modified.slice(0, 5).map((c) => "・卡片：" + (c.title || "（無標題）")),
        ...modifiedStreams.slice(0, 5).map((s) => `・日誌（${s.day}）：` + (s.title || "（無標題）")),
        ...modifiedMindNodes.slice(0, 5).map((mn) => "・心智圖節點：" + (mn.text || mn.ref_title_snapshot || "（未命名節點）")),
        ...modifiedMindmapTitles.slice(0, 5).map((b) => "・心智圖名稱：" + (b.mindmap_title || b.name)),
        ...modifiedSketchBoards.slice(0, 5).map((b) => `・${b.kind === "sketch" ? "想法草稿" : "白板想法草稿"}：` + (b.name || "（未命名）")),
      ].join("\n");
      const totalMod =
        modified.length +
        modifiedStreams.length +
        modifiedMindNodes.length +
        modifiedMindmapTitles.length +
        modifiedSketchBoards.length;
      const shownCount =
        Math.min(modified.length, 5) +
        Math.min(modifiedStreams.length, 5) +
        Math.min(modifiedMindNodes.length, 5) +
        Math.min(modifiedMindmapTitles.length, 5) +
        Math.min(modifiedSketchBoards.length, 5);
      const rest = totalMod > shownCount ? "\n…另有 " + String(totalMod - shownCount) + " 筆" : "";
      const proceedModified = window.confirm(
        "此 iPad 上有 " +
          String(modified.length) +
          " 張卡片、" +
          String(modifiedStreams.length) +
          " 則日誌、" +
          String(modifiedMindNodes.length) +
          " 個心智圖節點、" +
          String(modifiedSketchBoards.length) +
          " 個想法草稿／白板草稿自上次同步後被修改過，覆蓋會讓這些修改永久消失：\n" +
          shown +
          rest +
          "\n\n按「確定」繼續覆蓋，按「取消」中止（iPad 資料不會變動）。",
      );
      if (!proceedModified) return false;
    }
  }
  cancelBackgroundMediaPrefetch();
  await storage.importPackageOverwrite(pkg);
  return true;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// @depends-on lib/p2p.ts::collectMediaIds / downloadMediaFromCloud / listDriveMediaIndex（Drive 檔名＝前綴＋圖片編號，等同圖片清單）
// @depends-on backend media.py::upload_media（以 sha256 去重，回傳的編號可能與原編號不同）/ GET /media/{id}/info（NOT_FOUND 須為 HTTP 404）
// @depends-on 封包內三處圖片引用：cards[].body、literature.items[].body、board_images[].media_id；新增引用位置時必須同步改這裡
// 原因：換電腦或重灌後只剩 .json 時，備份引用的圖檔在本機媒體庫不存在，直接覆蓋還原會讓所有圖片 404。
// 做法：還原前逐一確認本機有無，缺的從 Drive 下載再上傳（本機會配發新編號），並同步改寫封包內三處引用；同機還原時全部都在，不會發出任何雲端請求。
export async function restoreMissingMedia(
  pkg: SyncPackage,
  onProgress?: (done: number, total: number) => void,
): Promise<{ pkg: SyncPackage; missing: string[]; restored: number }> {
  const absent: string[] = [];
  for (const id of collectMediaIds(pkg)) {
    try {
      await api.mediaInfo(id);
    } catch (e) {
      // 只有 404 才代表本機確實沒有；連不上後端等其他錯誤不可當成「缺圖」，直接往上拋
      if (e instanceof ApiError && e.status === 404) absent.push(id);
      else throw e;
    }
  }
  if (absent.length === 0) return { pkg, missing: [], restored: 0 };

  const mediaMap = await listDriveMediaIndex();
  const remap = new Map<string, string>();
  const missing: string[] = [];
  let done = 0;
  onProgress?.(0, absent.length);
  await runWithConcurrency(absent, 4, async (id) => {
    const file = mediaMap.get(id.toLowerCase()) ?? null;
    const blob = await downloadMediaFromCloud(id, file); // null＝雲端確實沒有；其餘失敗（沒金鑰、離線、內容被截斷）一律丟錯
    if (!blob) {
      missing.push(id);
    } else {
      const uploaded = await api.uploadMedia(new File([blob], id, { type: blob.type }));
      if (uploaded.id.toLowerCase() !== id.toLowerCase()) remap.set(id.toLowerCase(), uploaded.id);
    }
    done += 1;
    onProgress?.(done, absent.length);
  });
  const restored = absent.length - missing.length;
  if (remap.size === 0) return { pkg, missing, restored };

  const re = /(!\[[^\]]*\]\(media:)([0-9a-fA-F-]{36})(\))/g;
  const fix = (s: string) =>
    s.replace(re, (full, pre, oldId, post) => {
      const mapped = remap.get(String(oldId).toLowerCase());
      return mapped ? `${pre}${mapped}${post}` : full;
    });
  return {
    pkg: {
      ...pkg,
      cards: pkg.cards.map((c) => ({ ...c, body: fix(c.body) })),
      board_images: pkg.board_images?.map((im) => ({ ...im, media_id: remap.get(im.media_id.toLowerCase()) ?? im.media_id })),
      literature: pkg.literature
        ? { ...pkg.literature, items: pkg.literature.items.map((it) => ({ ...it, body: fix(it.body) })) }
        : pkg.literature,
    },
    missing,
    restored,
  };
}

export function SyncModal({ onClose, onApplied, report, info }: Props) {
  const isDexie = getPreferredDriverType() === "dexie";

  // 共用金鑰與雲端忙碌狀態
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudCredential, setCloudCredential] = useState(() => getSavedCloudCredential());
  const [connOpen, setConnOpen] = useState(() =>
    getCloudAuthMode() === "key" ? !getSavedCloudCredential() : !getGoogleAuthState().signedIn,
  );
  const [authMode, setAuthMode] = useState<CloudAuthMode>(() => getCloudAuthMode());
  const [googleAuth, setGoogleAuth] = useState(() => getGoogleAuthState());
  const [oauthClientId, setOauthClientId] = useState(() => getSavedOAuthClientId());
  const [showOAuthClientInput, setShowOAuthClientInput] = useState(() => !getSavedOAuthClientId());
  const [driveFiles, setDriveFiles] = useState<DriveBackupFile[] | null>(null);
  const [driveListLoading, setDriveListLoading] = useState(false);
  const [mediaProgress, setMediaProgress] = useState<{ done: number; total: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const overwriteInputRef = useRef<HTMLInputElement>(null);

  const switchAuthMode = (nextMode: CloudAuthMode) => {
    setCloudAuthMode(nextMode);
    setAuthMode(nextMode);
    setGoogleAuth(getGoogleAuthState());
    setDriveFiles(null);
  };

  const activeCloudCredential = (): string | undefined =>
    authMode === "oauth" ? undefined : cloudCredential.trim();

  const cloudConfigured = authMode === "oauth" ? googleAuth.signedIn : cloudCredential.trim() !== "";

  const ensureCloudReady = (actionLabel: string): boolean => {
    setCloudAuthMode(authMode);
    if (authMode === "oauth") {
      const state = getGoogleAuthState();
      setGoogleAuth(state);
      if (!state.signedIn) {
        setConnOpen(true);
        report(new Error("請先點擊「使用 Google 帳號登入」完成授權"), actionLabel);
        return false;
      }
      return true;
    }
    const cred = cloudCredential.trim();
    if (!cred) {
      setConnOpen(true);
      report(new Error("請先填入 Google Drive 雲端金鑰"), actionLabel);
      return false;
    }
    saveCloudCredential(cred);
    return true;
  };

  const refreshDriveFiles = async () => {
    if (!ensureCloudReady("載入 Drive 備份清單")) return;
    setDriveListLoading(true);
    try {
      const files = await listDriveBackupFiles(activeCloudCredential());
      setDriveFiles(files);
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, "載入 Google Drive 備份清單失敗");
    } finally {
      setDriveListLoading(false);
    }
  };

  const handleGoogleSignIn = () => {
    setCloudAuthMode("oauth");
    setAuthMode("oauth");
    setCloudBusy(true);
    signInGoogleAccount(oauthClientId)
      .then((state) => {
        setGoogleAuth(state);
        setShowOAuthClientInput(false);
        info("已登入 Google 帳號，正在載入 Drive 備份清單…");
        setCloudBusy(false);
        void refreshDriveFiles();
      })
      .catch((err) => {
        setGoogleAuth(getGoogleAuthState());
        setCloudBusy(false);
        report(err, "Google 帳號登入失敗");
      });
  };

  const handleGoogleSignOut = () => {
    signOutGoogleAccount();
    setGoogleAuth(getGoogleAuthState());
    setAuthMode(getCloudAuthMode());
    setDriveFiles(null);
    info("已登出 Google 帳號");
  };

  // 定時自動備份設定
  const [autoBackupCfg, setAutoBackupCfg] = useState<AutoBackupConfig>(loadAutoBackupConfig);
  const [lastBackupTime, setLastBackupTime] = useState<string>(() => localStorage.getItem(LAST_BACKUP_TIME_KEY) || "");
  const [savingBackupNow, setSavingBackupNow] = useState(false);
  const [pickingBackupPath, setPickingBackupPath] = useState(false);

  const saveBackupSettings = (patch: Partial<AutoBackupConfig>) => {
    setAutoBackupCfg((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem(AUTO_BACKUP_CONFIG_KEY, JSON.stringify(next));
      return next;
    });
  };

  const handlePickBackupPath = async () => {
    if (pickingBackupPath) return;
    setPickingBackupPath(true);
    try {
      const res = await api.pickSystemFile({
        mode: "save",
        title: "選擇定時自動備份儲存檔案 (.json)",
        initial_path: autoBackupCfg.targetPath || null,
        default_name: "cardboard_auto_backup.json",
      });
      if (!res.cancelled && res.path) {
        saveBackupSettings({ targetPath: res.path });
        info(`📁 已設定定時備份檔案位置：${res.path}`);
      }
    } catch (err) {
      report(err, "選取備份檔案位置失敗");
    } finally {
      setPickingBackupPath(false);
    }
  };

  const handleManualBackupNow = async () => {
    if (!autoBackupCfg.targetPath.trim()) {
      report(new Error("請先填寫本機固定備份檔案的完整路徑"), "固定路徑備份");
      return;
    }
    setSavingBackupNow(true);
    try {
      const res = await api.syncSaveToFile(autoBackupCfg.targetPath.trim());
      localStorage.setItem(LAST_BACKUP_TIME_KEY, res.exported_at);
      setLastBackupTime(res.exported_at);
      const hist = res.history_count > 0 ? `；已保留 ${res.history_count} 份歷史版本（${res.history_dir}）` : "";
      info(`💾 已成功備份至本機固定檔案：${res.path}${hist}`);
    } catch (err) {
      report(err, "手動覆寫備份失敗");
    } finally {
      setSavingBackupNow(false);
    }
  };

  const executePcOverwriteRestore = async (parsed: SyncPackage, errorPrefix: string) => {
    try {
      // 先解析並驗證備份檔來源與時間，在清空電腦端資料庫「之前」讓使用者確認，避免誤用 iPad 備份檔覆蓋導致電腦端專屬資料永久遺失。
      if (!parsed || !Array.isArray(parsed.cards)) {
        throw new Error("無效的備份檔案格式（缺少 cards 陣列）");
      }
      if (parsed.is_partial) {
        throw new Error(
          "此檔案為「篩選變更差異封包」（僅含部分卡片），不可用於完整覆蓋還原！請改用「📂 合併匯入…」或選取完整備份檔。",
        );
      }
      const srcLabel = parsed.source_device === "ipad" ? "iPad / 網頁版（不含電腦端日誌；差異合併不含白板圖片、文獻庫與問題白板）" : (parsed.source_device || "電腦版");
      const timeLabel = formatSyncTime(parsed.exported_at);
      if (
        !window.confirm(
          "⚠️ 【警告：完整覆蓋還原】\n" +
            `備份來源：${srcLabel}\n` +
            `備份時間：${timeLabel}（共 ${parsed.cards.length} 張卡片）\n\n` +
            "此動作將會以選取的備份檔案覆蓋電腦端的卡片、標籤、連結與白板配置！\n" +
            "（若備份檔未包含日誌、問題白板、文獻庫、關係句型或白板圖片，本機既有資料會盡量保留，但依附於已刪除卡片／白板的項目將會一併清除。）\n\n" +
            "確定要繼續覆蓋還原嗎？",
        )
      ) {
        return;
      }
      // 原因：覆蓋前先把備份引用但本機缺少的圖檔從 Drive 補回；補回失敗或雲端也缺檔時由使用者決定是否仍覆蓋，不靜默繼續。
      // 圖片補回發生在清空資料庫之前，中途失敗只會多出無人引用的媒體，資料庫不受影響。
      let toRestore = parsed;
      try {
        const r = await restoreMissingMedia(parsed, (done, total) => setMediaProgress({ done, total }));
        toRestore = r.pkg;
        if (r.restored > 0) {
          info(`☁️ 已從 Drive 補回 ${r.restored} 張圖片；還原後請重新「上傳雲端備份」，雲端圖片清單才會更新為新編號。`);
        }
        if (
          r.missing.length > 0 &&
          !window.confirm(`⚠️ 有 ${r.missing.length} 張圖片在本機與 Drive 都找不到，還原後會顯示為遺失。\n仍要繼續覆蓋還原嗎？`)
        ) {
          return;
        }
      } catch (mediaErr) {
        setGoogleAuth(getGoogleAuthState());
        const reason = mediaErr instanceof Error ? mediaErr.message : String(mediaErr);
        if (!window.confirm(`⚠️ 無法確認或補回備份引用的圖片（${reason}）。\n仍要繼續覆蓋還原嗎？（缺少的圖片將顯示為遺失）`)) {
          return;
        }
      } finally {
        setMediaProgress(null);
      }
      const res = await api.syncOverwrite(toRestore);
      // 原因：後端已在覆蓋前自動留整庫快照；把路徑顯示出來，還原結果不如預期時使用者才知道有救援點。
      info(`完整還原成功！已由備份檔重組 ${res.cards_count} 張卡片與資料庫結構。還原前的資料庫快照：${res.snapshot_path}`);
      // 後端回報「補不回而被捨棄」的筆數；不顯示就等於把資料遺失報成成功
      const lost: string[] = [];
      if (res.daily_pruned.bindings) lost.push(`${res.daily_pruned.bindings} 筆日誌卡片綁定`);
      if (res.daily_pruned.converted_refs) lost.push(`${res.daily_pruned.converted_refs} 筆日誌已轉卡片標記`);
      if (res.questions_pruned) lost.push(`${res.questions_pruned} 塊問題白板`);
      if (res.relations_pruned) lost.push(`${res.relations_pruned} 條問題關聯`);
      // 原因:後端覆蓋還原會一併修剪靈感筆記，前端沒回報就等於把資料遺失報成成功；比照其他欄位補上提示。
      if (res.notes_pruned) lost.push(`${res.notes_pruned} 張靈感筆記`);
      if (res.patterns_pruned) lost.push(`${res.patterns_pruned} 個關係句型`);

      // 對齊後端 cards.py::sync_overwrite 實際回傳的 images_pruned 與 image_links_pruned 整數欄位，避免讀取 number 的 .images 屬性永遠得到 undefined 而靜默吞掉遺失警告。
      if (res.images_pruned) lost.push(`${res.images_pruned} 張白板圖片`);
      if (res.image_links_pruned) lost.push(`${res.image_links_pruned} 條白板圖片連線`);
      // 原因：後端保留本機關係句型時會濾掉橋樑標籤已不在備份內的句型與其關係句；不回報就是把資料遺失報成成功。
      if (res.relation_patterns_pruned) lost.push(`${res.relation_patterns_pruned} 個關係句型（其橋樑標籤已不在備份中）`);
      if (res.card_relations_pruned) lost.push(`${res.card_relations_pruned} 筆卡片關係句`);
      if (res.mind_nodes_pruned) lost.push(`${res.mind_nodes_pruned} 個心智圖節點`);
      if (res.anatomy_pin_cards_pruned) lost.push(`${res.anatomy_pin_cards_pruned} 筆 3D 解剖點位卡片綁定`);
      if (res.sketch_nodes_pruned) lost.push(`${res.sketch_nodes_pruned} 個自由分支格`);
      if (res.sketch_edges_pruned) lost.push(`${res.sketch_edges_pruned} 條自由連線`);
      if (lost.length > 0) {
        report(new Error(`備份檔沒有這些資料的對應內容，本機原有的已無法保留：${lost.join("、")}`), "還原完成但有資料被捨棄");
      }
      onApplied();
      onClose();
    } catch (err) {
      report(err, errorPrefix);
    }
  };

  const handlePcOverwriteImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setApplying(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as SyncPackage;
      await executePcOverwriteRestore(parsed, "本機完整覆蓋還原失敗");
    } catch (err) {
      report(err, "本機完整覆蓋還原失敗");
    } finally {
      setApplying(false);
      if (overwriteInputRef.current) overwriteInputRef.current.value = "";
    }
  };

  // ---- 電腦版專用狀態 ----
  const [pkg, setPkg] = useState<SyncPackage | null>(null);
  // 原因：只有從 Drive 拉取的封包才有對應的雲端同步檔可標記；從本機檔案合併匯入時不可寫標記。
  const [pkgFromCloud, setPkgFromCloud] = useState(false);
  const [diff, setDiff] = useState<SyncDiffReport | null>(null);
  const [activeTab, setActiveTab] = useState<"new" | "updated">("new");
  const [comparing, setComparing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [selectedNewCardIds, setSelectedNewCardIds] = useState<Set<string>>(new Set());
  const [selectedUpdateCardIds, setSelectedUpdateCardIds] = useState<Set<string>>(new Set());
  const [selectedNewStreamIds, setSelectedNewStreamIds] = useState<Set<string>>(new Set());
  const [selectedUpdateStreamIds, setSelectedUpdateStreamIds] = useState<Set<string>>(new Set());
  const [selectedNewMindNodeIds, setSelectedNewMindNodeIds] = useState<Set<string>>(new Set());
  const [selectedUpdateMindNodeIds, setSelectedUpdateMindNodeIds] = useState<Set<string>>(new Set());
  const [selectedUpdateMindmapBoardIds, setSelectedUpdateMindmapBoardIds] = useState<Set<string>>(new Set());
  const [selectedSketchBoardIds, setSelectedSketchBoardIds] = useState<Set<string>>(new Set());
  const [expandedDiffIds, setExpandedDiffIds] = useState<Set<string>>(new Set());

  const initDiffSelection = (res: SyncDiffReport) => {
    setDiff(res);
    setSelectedNewCardIds(new Set(res.cards_new.map((c: { id: string }) => c.id)));
    // 自動勾選匯入檔較新的卡片
    const newerIds = (res.cards_updated as ExtendedCardDiff[])
      .filter((c) => isCardNewer(c))
      .map((c) => c.id);
    setSelectedUpdateCardIds(new Set(newerIds));
    const newStreams = res.daily_streams_new ?? [];
    const updStreams = res.daily_streams_updated ?? [];
    setSelectedNewStreamIds(new Set(newStreams.map((s) => s.id)));
    setSelectedUpdateStreamIds(
      new Set(updStreams.filter((s) => (s.new_updated_at || "") >= (s.old_updated_at || "")).map((s) => s.id)),
    );
    const newMindNodes = res.mind_nodes_new ?? [];
    const updMindNodes = res.mind_nodes_updated ?? [];
    const updMindmapTitles = res.mindmap_titles_updated ?? [];
    const sketchDiffs = res.sketch_boards_updated ?? [];
    setSelectedNewMindNodeIds(new Set(newMindNodes.map((mn) => mn.id)));
    setSelectedUpdateMindNodeIds(
      new Set(updMindNodes.filter((mn) => (mn.new_updated_at || "") >= (mn.old_updated_at || "")).map((mn) => mn.id)),
    );
    setSelectedUpdateMindmapBoardIds(new Set(updMindmapTitles.map((t) => t.board_id)));
    setSelectedSketchBoardIds(new Set(sketchDiffs.filter((sb) => sb.is_new_board || sb.is_newer).map((sb) => sb.board_id)));
    setExpandedDiffIds(new Set());
    const hasNewSketch = sketchDiffs.some((sb) => sb.is_new_board);
    const hasUpdSketch = sketchDiffs.some((sb) => !sb.is_new_board);
    if (
      res.cards_new.length === 0 &&
      newStreams.length === 0 &&
      newMindNodes.length === 0 &&
      !hasNewSketch &&
      (res.cards_updated.length > 0 || updStreams.length > 0 || updMindNodes.length > 0 || updMindmapTitles.length > 0 || hasUpdSketch)
    ) {
      setActiveTab("updated");
    } else {
      setActiveTab("new");
    }
  };

  // ---- iPad 版專用狀態（時間戳過濾與匯出預覽） ----
  const [ipadFullPkg, setIpadFullPkg] = useState<SyncPackage | null>(null);
  // 原因:loadIpadBaseline 已改為 async，不能當同步初始值（會把 Promise 存進 state）；改由 loadIpadCurrentPackage 載入後設定。
  const [ipadBaseline, setIpadBaseline] = useState<IpadSyncBaseline | null>(null);
  const [onlyChangedAfterBaseline, setOnlyChangedAfterBaseline] = useState<boolean>(true);
  // 原因:基準時間戳同樣來自 async 載入，初始先給空字串，載入完成後再帶入。
  const [customCutoffLocal, setCustomCutoffLocal] = useState<string>("");

  const loadIpadCurrentPackage = useCallback(async () => {
    if (!isDexie) return;
    try {
      // 原因:卡片資料與基準一起載入並同批設定，避免基準尚未就緒時短暫把全部卡片判為「符合條件」。
      const [data, base] = await Promise.all([storage.syncExport(), loadIpadBaseline()]);
      setIpadFullPkg(data);
      setIpadBaseline(base);
      setCustomCutoffLocal((cur) => cur || (base ? toDatetimeLocalValue(base.imported_at) : ""));
    } catch (e) {
      report(e, "讀取 iPad 本機資料失敗");
    }
  }, [isDexie, report]);

  useEffect(() => {
    void loadIpadCurrentPackage();
  }, [loadIpadCurrentPackage]);

  // 計算 iPad 篩選後要匯出的卡片、日誌與封包
  const ipadFilteredExport = useMemo((): {
    pkg: SyncPackage | null;
    matchedCards: CardDetail[];
    totalCount: number;
    matchedStreams: DailyStreamSyncItem[];
    totalStreamCount: number;
    matchedMindNodes: MindNodeSyncItem[];
    totalMindNodeCount: number;
    matchedSketchBoardIds: string[];
    totalSketchBoardCount: number;
  } => {
    if (!ipadFullPkg) {
      return {
        pkg: null,
        matchedCards: [],
        totalCount: 0,
        matchedStreams: [],
        totalStreamCount: 0,
        matchedMindNodes: [],
        totalMindNodeCount: 0,
        matchedSketchBoardIds: [],
        totalSketchBoardCount: 0,
      };
    }
    const allCards = ipadFullPkg.cards ?? [];
    const allCts = ipadFullPkg.card_tags ?? [];
    const allLinks = ipadFullPkg.links ?? [];
    const allBcs = ipadFullPkg.board_cards ?? [];
    const allStreams = ipadFullPkg.daily_streams ?? [];
    const allDscs = ipadFullPkg.daily_stream_cards ?? [];
    const allMindNodes = ipadFullPkg.mind_nodes ?? [];
    const allBoards = ipadFullPkg.boards ?? [];
    const allSketchNodes = ipadFullPkg.board_sketch_nodes ?? [];
    const allSketchEdges = ipadFullPkg.board_sketch_edges ?? [];
    const allGroups = ipadFullPkg.board_groups ?? [];
    const allNotes = ipadFullPkg.board_notes ?? [];
    const activeSketchBoardCount = allBoards.filter(
      (b) =>
        b.kind === "sketch" ||
        allSketchNodes.some((sn) => sn.board_id === b.id) ||
        allSketchEdges.some((se) => se.board_id === b.id),
    ).length;
    if (!onlyChangedAfterBaseline) {
      return {
        pkg: ipadFullPkg,
        matchedCards: allCards,
        totalCount: allCards.length,
        matchedStreams: allStreams,
        totalStreamCount: allStreams.length,
        matchedMindNodes: allMindNodes,
        totalMindNodeCount: allMindNodes.length,
        matchedSketchBoardIds: allBoards
          .filter(
            (b) =>
              b.kind === "sketch" ||
              allSketchNodes.some((sn) => sn.board_id === b.id) ||
              allSketchEdges.some((se) => se.board_id === b.id),
          )
          .map((b) => b.id),
        totalSketchBoardCount: activeSketchBoardCount,
      };
    }

    const cutoffMs = customCutoffLocal ? new Date(customCutoffLocal).getTime() : NaN;
    const baselineLocalStr = ipadBaseline ? toDatetimeLocalValue(ipadBaseline.imported_at) : "";
    const isUsingExactBaseline = Boolean(ipadBaseline && customCutoffLocal === baselineLocalStr);

    const matchedCards = allCards.filter((c) => {
      // 1. 若有上次匯入備份的卡片簽章快照，且時間戳維持為上次匯入時間：直接比對是否為新增卡片或內容／標籤／連結／白板有異動
      if (isUsingExactBaseline && ipadBaseline) {
        const prevSig = ipadBaseline.card_signatures[c.id];
        if (!prevSig) return true; // 匯入備份後在 iPad 新建的卡片
        const curSig = cardSignature(c, allCts, allLinks, allBcs);
        if (curSig !== prevSig) return true; // 匯入備份後在 iPad 修改過內容、標籤、連結或白板歸屬的卡片
        return false;
      }
      // 2. 若使用者手動調整了時間戳（或無快照僅有時間戳）：比對 created_at 或 updated_at 是否晚於該時間戳
      if (Number.isFinite(cutoffMs)) {
        const uMs = new Date(c.updated_at).getTime();
        const cMs = new Date(c.created_at).getTime();
        return uMs > cutoffMs || cMs > cutoffMs;
      }
      return true;
    });

    const matchedStreams = allStreams.filter((s) => {
      if (isUsingExactBaseline && ipadBaseline && ipadBaseline.stream_signatures) {
        const prevSig = ipadBaseline.stream_signatures[s.id];
        if (!prevSig) return true;
        return streamSignature(s, allDscs) !== prevSig;
      }
      if (Number.isFinite(cutoffMs)) {
        const uMs = new Date(s.updated_at).getTime();
        const cMs = new Date(s.created_at).getTime();
        return uMs > cutoffMs || cMs > cutoffMs;
      }
      return true;
    });

    const matchedMindNodes = allMindNodes.filter((mn) => {
      if (isUsingExactBaseline && ipadBaseline && ipadBaseline.mind_node_signatures) {
        const prevSig = ipadBaseline.mind_node_signatures[mn.id];
        if (!prevSig) return true;
        return mindNodeSignature(mn) !== prevSig;
      }
      if (Number.isFinite(cutoffMs)) {
        const uMs = new Date(mn.updated_at).getTime();
        const cMs = new Date(mn.created_at).getTime();
        return uMs > cutoffMs || cMs > cutoffMs;
      }
      return true;
    });

    const matchedSketchBoardIds = allBoards
      .filter((b) => {
        const curSig = sketchBoardSignature(b.kind ?? "board", b.id, allSketchNodes, allSketchEdges, allGroups, allNotes);
        if (isUsingExactBaseline && ipadBaseline && ipadBaseline.sketch_board_signatures) {
          const prevSig = ipadBaseline.sketch_board_signatures[b.id];
          if (prevSig === undefined) {
            return (
              b.kind === "sketch" ||
              allSketchNodes.some((sn) => sn.board_id === b.id) ||
              allSketchEdges.some((se) => se.board_id === b.id)
            );
          }
          return curSig !== prevSig;
        }
        if (Number.isFinite(cutoffMs)) {
          return (
            allSketchNodes.some((sn) => sn.board_id === b.id && new Date(sn.updated_at).getTime() > cutoffMs) ||
            allSketchEdges.some((se) => se.board_id === b.id && new Date(se.updated_at).getTime() > cutoffMs) ||
            allGroups.some((g) => g.board_id === b.id && Boolean(g.created_at) && new Date(g.created_at!).getTime() > cutoffMs) ||
            allNotes.some((n) => n.board_id === b.id && Boolean(n.created_at) && new Date(n.created_at!).getTime() > cutoffMs)
          );
        }
        return (
          b.kind === "sketch" ||
          allSketchNodes.some((sn) => sn.board_id === b.id) ||
          allSketchEdges.some((se) => se.board_id === b.id)
        );
      })
      .map((b) => b.id);
    const matchedSketchBoardSet = new Set(matchedSketchBoardIds);

    const matchedIds = new Set(matchedCards.map((c) => c.id));
    const matchedStreamIds = new Set(matchedStreams.map((s) => s.id));
    const filteredPkg: SyncPackage = {
      ...ipadFullPkg,
      is_partial: true,
      exported_at: new Date().toISOString(),
      cards: matchedCards,
      // 僅附帶與這些新增／修改卡片相關的標籤、連結與白板歸屬，避免未變更舊資料覆寫回電腦端
      card_tags: allCts.filter((ct) => matchedIds.has(ct.card_id)),
      links: allLinks.filter((l) => matchedIds.has(l.source_id) || matchedIds.has(l.target_id)),
      board_cards: allBcs.filter((bc) => matchedIds.has(bc.card_id)),
      daily_streams: matchedStreams,
      daily_stream_cards: allDscs.filter((b) => matchedStreamIds.has(b.stream_id)),
      mind_nodes: matchedMindNodes,
      sketch_board_ids: matchedSketchBoardIds,
      board_sketch_nodes: allSketchNodes.filter((sn) => matchedSketchBoardSet.has(sn.board_id)),
      board_sketch_edges: allSketchEdges.filter((se) => matchedSketchBoardSet.has(se.board_id)),
      board_groups: allGroups.filter((g) => matchedSketchBoardSet.has(g.board_id)),
      board_notes: allNotes.filter((n) => matchedSketchBoardSet.has(n.board_id)),
    };
    return {
      pkg: filteredPkg,
      matchedCards,
      totalCount: allCards.length,
      matchedStreams,
      totalStreamCount: allStreams.length,
      matchedMindNodes,
      totalMindNodeCount: allMindNodes.length,
      matchedSketchBoardIds,
      totalSketchBoardCount: activeSketchBoardCount,
    };
  }, [customCutoffLocal, ipadBaseline, ipadFullPkg, onlyChangedAfterBaseline]);

  const loadLocalBlobForCurrentDevice = async (id: string): Promise<Blob | null> => {
    if (isDexie) {
      const drv = storage as unknown as { getMediaBlob?: (mid: string) => Promise<Blob | null> };
      return typeof drv.getMediaBlob === "function" ? await drv.getMediaBlob(id) : null;
    }
    const res = await fetch(mediaUrl(id));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`讀取電腦端圖片 ${id} 失敗 (${res.status})`);
    return await res.blob();
  };

  const applyIpadCloudPackage = async (pcPkg: SyncPackage, label: string) => {
    if (!(await overwriteIpadLocal(pcPkg))) {
      info("已取消同步，iPad 資料沒有任何變動。");
      return;
    }
    const newBase = await saveIpadBaseline(pcPkg);
    setIpadBaseline(newBase);
    setCustomCutoffLocal(toDatetimeLocalValue(newBase.imported_at));
    await loadIpadCurrentPackage();
    const mediaIds = collectMediaIds(pcPkg);
    if (mediaIds.length > 0) {
      startBackgroundMediaPrefetch(mediaIds);
    }
    const mediaNote = mediaIds.length > 0 ? `；${mediaIds.length} 張引用圖片將於背景自動下載` : "";
    info(`☁️ 已從 Drive 同步${label}（${describeBackup(pcPkg)}${mediaNote}）。`);
    onApplied();
    onClose();
  };

  const handleIpadPullFileFromDrive = async (file: DriveBackupFile) => {
    if (!ensureCloudReady("從 Drive 清單同步")) return;
    if (!window.confirm(`確定要下載「${file.name}」並覆蓋此裝置的本機資料嗎？`)) {
      return;
    }
    setCloudBusy(true);
    try {
      const pcPkg = await downloadDriveBackupById(file.id, file.name, activeCloudCredential());
      await applyIpadCloudPackage(pcPkg, `「${file.name}」`);
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, `從 Drive 下載「${file.name}」失敗`);
    } finally {
      setCloudBusy(false);
    }
  };

  // ============================================================
  // iPad 專用操作：1. 從 Drive（或檔案）拉取電腦備份同步  2. 匯出／上傳 iPad 變更
  // ============================================================
  const handleIpadPullFromDrive = () => {
    if (!ensureCloudReady("雲端同步")) return;
    if (!window.confirm("確定要從 Google Drive 拉取電腦版備份進行同步嗎？\n這將會覆蓋此 iPad 上的本機資料，並記錄本次同步時間戳。")) {
      return;
    }
    setCloudBusy(true);
    pullP2PPackageFromPc(
      activeCloudCredential(),
      async (pcPkg) => {
        try {
          await applyIpadCloudPackage(pcPkg, "電腦版備份");
        } catch (e) {
          report(e, "寫入 iPad 本機資料庫失敗");
        } finally {
          setCloudBusy(false);
        }
      },
      (err) => {
        setGoogleAuth(getGoogleAuthState());
        setCloudBusy(false);
        report(err, "從 Google Drive 拉取電腦備份失敗");
      },
    );
  };

  const handleIpadImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!window.confirm("確定要匯入此電腦備份檔嗎？\n這將會覆蓋此 iPad 上的本機資料，並記錄本次匯入時間戳。")) {
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    setCloudBusy(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as SyncPackage;
      if (!parsed || !Array.isArray(parsed.cards)) {
        throw new Error("無效的備份檔案格式（缺少 cards 陣列）");
      }
      if (!(await overwriteIpadLocal(parsed))) {
        info("已取消匯入，iPad 資料沒有任何變動。");
        return;
      }
      const newBase = await saveIpadBaseline(parsed);
      setIpadBaseline(newBase);
      setCustomCutoffLocal(toDatetimeLocalValue(newBase.imported_at));
      await loadIpadCurrentPackage();
      info(`📥 已匯入電腦備份（${describeBackup(parsed)}）。若與電腦端不符，請先在電腦版重新匯出備份。`);
      onApplied();
      onClose();
    } catch (err) {
      report(err, "匯入電腦備份檔失敗");
    } finally {
      setCloudBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleIpadUploadToDrive = () => {
    if (!ensureCloudReady("上傳 iPad 資料")) return;
    if (!ipadFilteredExport.pkg) return;
    setCloudBusy(true);
    // 修正 TypeScript 聯集型別語法為 Blob | null，確保建置編譯通過
    const loadLocalBlob = async (id: string): Promise<Blob | null> => {
      const drv = storage as unknown as { getMediaBlob?: (mid: string) => Promise<Blob | null> };
      return typeof drv.getMediaBlob === "function" ? await drv.getMediaBlob(id) : null;
    };
    sendP2PPackage(
      activeCloudCredential(),
      ipadFilteredExport.pkg,
      (mediaRep) => {
        setCloudBusy(false);
        const mediaNote = mediaRep && mediaRep.uploaded > 0 ? `、並新上傳 ${mediaRep.uploaded} 張圖片` : "";
        const streamNote =
          ipadFilteredExport.matchedStreams.length > 0
            ? `、${ipadFilteredExport.matchedStreams.length} 則新增／修改日誌`
            : "";
        info(
          `☁️ 已將 iPad 資料（${ipadFilteredExport.matchedCards.length} 張新增／修改卡片${streamNote}${mediaNote}）上傳至 Google Drive！請在電腦版點選「拉取 iPad 資料」合併。`,
        );
        if (mediaRep && mediaRep.missing.length > 0) {
          report(
            new Error(`有 ${mediaRep.missing.length} 張圖片在 iPad 本機找不到檔案，未上傳`),
            "部分圖片未上傳",
          );
        }
        onClose();
      },
      (err) => {
        setGoogleAuth(getGoogleAuthState());
        setCloudBusy(false);
        report(err, "上傳 iPad 資料至 Google Drive 失敗");
      },
      loadLocalBlob,
    );
  };

  const handleIpadExportJson = (fullBackup = false) => {
    const targetPkg = fullBackup ? ipadFullPkg : ipadFilteredExport.pkg;
    if (!targetPkg) return;
    try {
      const blob = new Blob([JSON.stringify(targetPkg, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dateStr = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      a.href = url;
      a.download = fullBackup
        ? `cardboard-full-backup-${dateStr}.json`
        : `cardboard-ipad-sync-${dateStr}.json`;
      a.click();
      URL.revokeObjectURL(url);
      info(
        fullBackup
          ? `📥 已匯出完整全庫備份 JSON（含全部 ${targetPkg.cards.length} 張卡片）。`
          : `📤 已匯出篩選變更 JSON（含 ${targetPkg.cards.length} 張卡片）。`,
      );
    } catch (e) {
      report(e, "匯出 JSON 失敗");
    }
  };

  // ============================================================
  // 電腦版專用操作：1. 匯出 JSON 備份  2. 上傳雲端備份  3. 拉取 iPad 資料
  // ============================================================
  const handleUploadPcBackupToCloud = async () => {
    if (!ensureCloudReady("雲端備份")) return;
    setCloudBusy(true);
    try {
      const pcData = await api.syncExport();
      const loadBlob = async (id: string): Promise<Blob | null> => {
        const res = await fetch(mediaUrl(id));
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`讀取電腦端圖片 ${id} 失敗 (${res.status})`);
        return await res.blob();
      };
      const rep = await uploadPcBackupToCloud(pcData, activeCloudCredential(), loadBlob, (done, total) =>
        setMediaProgress({ done, total }),
      );
      const imgNote = rep.total > 0 ? `、${rep.total} 張圖片（本次新上傳 ${rep.uploaded} 張）` : "";
      info(`☁️ 已成功將電腦端完整備份（${pcData.cards.length} 張卡片${imgNote}）上傳至 Google Drive！iPad 現在可隨時拉取同步。`);
      if (rep.missing.length > 0) {
        report(
          new Error(
            `有 ${rep.missing.length} 張圖片在電腦端找不到檔案，未上傳（編號開頭：${rep.missing
              .slice(0, 3)
              .map((m) => m.slice(0, 8))
              .join("、")}）`,
          ),
          "圖片備份不完整",
        );
      }
      if (driveFiles !== null) {
        void refreshDriveFiles();
      }
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, "上傳電腦備份至 Google Drive 失敗");
    } finally {
      setMediaProgress(null);
      setCloudBusy(false);
    }
  };

  const handlePullIpadFromCloud = async (target?: DriveBackupFile) => {
    if (!ensureCloudReady("雲端同步")) return;
    setCloudBusy(true);
    setComparing(true);
    setDiff(null);
    try {
      const receivedPkg = target
        ? await downloadDriveBackupById(target.id, target.name, activeCloudCredential())
        : await pullIpadPackageFromCloud(activeCloudCredential());

      // 若 iPad 封包附帶媒體清單，從 Drive 下載圖檔寫入 PC 媒體庫（SHA256 自動去重）並將卡片內文舊 ID 映射為 PC 端正式 ID
      let downloadedMediaCount = 0;
      // 原因：雲端確實沒有的圖原本直接 continue，卡片會帶著破圖進電腦端且沒有任何提示；改為收集並在比對完成後明確報錯。
      const missingCloudMedia: string[] = [];
      if (Array.isArray(receivedPkg.media) && receivedPkg.media.length > 0) {
        const mediaMap = await listDriveMediaIndex(activeCloudCredential());
        const idRemap = new Map<string, string>();
        const total = receivedPkg.media.length;
        let done = 0;
        setMediaProgress({ done, total });
        try {
          await runWithConcurrency(receivedPkg.media, 4, async (m) => {
            const driveFile = mediaMap.get(m.id.toLowerCase()) ?? null;
            const blob = await downloadMediaFromCloud(m.id, driveFile);
            if (!blob) {
              missingCloudMedia.push(m.id);
            } else {
              const ext = m.mime.split("/")[1]?.replace("jpeg", "jpg") || "bin";
              const file = new File([blob], `${m.id}.${ext}`, { type: m.mime || blob.type });
              const uploaded = await api.uploadMedia(file);
              if (uploaded.id !== m.id) {
                idRemap.set(m.id.toLowerCase(), uploaded.id);
              }
              downloadedMediaCount += 1;
            }
            done += 1;
            setMediaProgress({ done, total });
          });
        } finally {
          setMediaProgress(null);
        }
        if (idRemap.size > 0) {
          receivedPkg.cards = receivedPkg.cards.map((c) => ({
            ...c,
            body: c.body.replace(/(!\[[^\]]*\]\(media:)([0-9a-fA-F-]{36})(\))/g, (_full, pre, oldId, post) => {
              const mapped = idRemap.get(String(oldId).toLowerCase());
              return mapped ? `${pre}${mapped}${post}` : _full;
            }),
          }));
        }
      }

      setPkg(receivedPkg);
      setPkgFromCloud(!target || target.name === IPAD_SYNC_FILENAME);
      const res: SyncDiffReport = await api.syncDiff(receivedPkg);
      initDiffSelection(res);
      const mediaMsg = downloadedMediaCount > 0 ? `、同步 ${downloadedMediaCount} 張圖片至電腦媒體庫` : "";
      info(`☁️ 已從 Google Drive 載入 ${target ? `「${target.name}」` : "iPad 資料"}：${res.cards_new.length} 張新卡片、${res.cards_updated.length} 張兩邊不一致${mediaMsg}`);
      if (missingCloudMedia.length > 0) {
        report(
          new Error(
            `有 ${missingCloudMedia.length} 張圖片在 Drive 找不到（編號開頭：${missingCloudMedia
              .slice(0, 3)
              .map((m) => m.slice(0, 8))
              .join("、")}），套用後相關卡片會顯示圖片遺失；請先在 iPad 重新上傳`,
          ),
          "部分圖片未同步",
        );
      }
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, target ? `從 Drive 載入「${target.name}」失敗` : "從 Google Drive 拉取 iPad 資料失敗");
    } finally {
      setCloudBusy(false);
      setComparing(false);
    }
  };

  const handleUploadSnapshotToDrive = async () => {
    if (!ensureCloudReady("上傳備份快照至 Drive")) return;
    setCloudBusy(true);
    try {
      const data = isDexie ? await storage.syncExport() : await api.syncExport();
      const dateStr = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const fileName = `cardboard-snapshot-${isDexie ? "ipad" : "pc"}-${dateStr}.json`;
      const rep = await uploadBackupSnapshotToCloud(
        data,
        fileName,
        activeCloudCredential(),
        loadLocalBlobForCurrentDevice,
        (done, total) => setMediaProgress({ done, total }),
      );
      const imgNote = rep.total > 0 ? `、${rep.total} 張圖片（新上傳 ${rep.uploaded} 張）` : "";
      info(`☁️ 已另存備份快照「${fileName}」（${data.cards.length} 張卡片${imgNote}）至 Google Drive`);
      if (rep.missing.length > 0) {
        report(new Error(`有 ${rep.missing.length} 張圖片在本機找不到檔案，未上傳`), "部分圖片未上傳");
      }
      if (driveFiles !== null) {
        void refreshDriveFiles();
      }
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, "上傳備份快照至 Drive 失敗");
    } finally {
      setMediaProgress(null);
      setCloudBusy(false);
    }
  };

  const handlePullPcBackupFromDrive = async () => {
    if (!ensureCloudReady("從 Drive 還原電腦備份")) return;
    setCloudBusy(true);
    setApplying(true);
    try {
      const pcPkg = await pullPcBackupFromCloud(activeCloudCredential());
      await executePcOverwriteRestore(pcPkg, "從 Google Drive 完整覆蓋還原失敗");
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, "從 Google Drive 還原電腦備份失敗");
    } finally {
      setCloudBusy(false);
      setApplying(false);
    }
  };

  const handlePcDriveFileOverwrite = async (file: DriveBackupFile) => {
    if (!ensureCloudReady("從 Drive 清單還原")) return;
    setCloudBusy(true);
    setApplying(true);
    try {
      const receivedPkg = await downloadDriveBackupById(file.id, file.name, activeCloudCredential());
      await executePcOverwriteRestore(receivedPkg, `以「${file.name}」覆蓋還原失敗`);
    } catch (err) {
      setGoogleAuth(getGoogleAuthState());
      report(err, `從 Drive 還原「${file.name}」失敗`);
    } finally {
      setCloudBusy(false);
      setApplying(false);
    }
  };

  const exportBackup = async () => {
    try {
      const data = await api.syncExport();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dateStr = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      a.href = url;
      a.download = `cardboard-backup-${dateStr}.json`;
      a.click();
      URL.revokeObjectURL(url);
      info("已成功匯出電腦端完整備份 JSON");
    } catch (e) {
      report(e, "匯出備份失敗");
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setComparing(true);
    setDiff(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as SyncPackage;
      if (!parsed || !Array.isArray(parsed.cards)) {
        throw new Error("無效的同步封包格式（缺少 cards 陣列）");
      }
      setPkg(parsed);
      setPkgFromCloud(false);
      const res: SyncDiffReport = await api.syncDiff(parsed);
      initDiffSelection(res);
      info(`已解析差異：${res.cards_new.length} 張新卡片、${res.cards_updated.length} 張兩邊不一致`);
    } catch (err) {
      report(err, "讀取或比對同步檔案失敗");
      setPkg(null);
    } finally {
      setComparing(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const toggleNewCard = (id: string) => {
    setSelectedNewCardIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleUpdateCard = (id: string) => {
    setSelectedUpdateCardIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleExpandDiff = (id: string) => {
    setExpandedDiffIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleNewStream = (id: string) => {
    setSelectedNewStreamIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleUpdateStream = (id: string) => {
    setSelectedUpdateStreamIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleNewMindNode = (id: string) => {
    setSelectedNewMindNodeIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleUpdateMindNode = (id: string) => {
    setSelectedUpdateMindNodeIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleUpdateMindmapBoard = (boardId: string) => {
    setSelectedUpdateMindmapBoardIds((prev) => {
      const next = new Set(prev);
      next.has(boardId) ? next.delete(boardId) : next.add(boardId);
      return next;
    });
  };

  const toggleSketchBoard = (boardId: string) => {
    setSelectedSketchBoardIds((prev) => {
      const next = new Set(prev);
      next.has(boardId) ? next.delete(boardId) : next.add(boardId);
      return next;
    });
  };

  const applyChanges = async () => {
    if (!pkg || !diff) return;
    const totalSelected =
      selectedNewCardIds.size +
      selectedUpdateCardIds.size +
      selectedNewStreamIds.size +
      selectedUpdateStreamIds.size +
      selectedNewMindNodeIds.size +
      selectedUpdateMindNodeIds.size +
      selectedUpdateMindmapBoardIds.size +
      selectedSketchBoardIds.size;
    if (
      totalSelected === 0 &&
      diff.tags_new.length === 0 &&
      diff.links_new.length === 0 &&
      diff.card_tags_new.length === 0 &&
      diff.board_cards_new.length === 0 &&
      (diff.daily_stream_cards_new?.length ?? 0) === 0
    ) {
      info("未選取任何欲套用的變更項目");
      return;
    }

    setApplying(true);
    try {
      const res = await api.syncApply({
        card_ids_to_add: Array.from(selectedNewCardIds),
        card_ids_to_update: Array.from(selectedUpdateCardIds),
        tag_ids_to_add: diff.tags_new.map((t) => t.id),
        tag_ids_to_update: [], // 標籤沒有修改時間，無法判斷誰較新；套用會讓 iPad 的舊值回退電腦端的新改動
        card_tags_to_add: diff.card_tags_new,
        links_to_add: diff.links_new,
        board_cards_to_add: diff.board_cards_new,
        // 原因：後端改為與「比對當下的電腦端時間戳」相等比對；只送被勾選更新的卡片，缺值時後端會大聲報錯而不是略過檢查。
        card_expected_updated_at: Object.fromEntries(
          diff.cards_updated
            .filter((c) => selectedUpdateCardIds.has(c.id) && c.old_updated_at !== undefined)
            .map((c) => [c.id, c.old_updated_at as string] as [string, string]),
        ),
        daily_stream_ids_to_add: Array.from(selectedNewStreamIds),
        daily_stream_ids_to_update: Array.from(selectedUpdateStreamIds),
        daily_stream_expected_updated_at: Object.fromEntries(
          (diff.daily_streams_updated ?? [])
            .filter((s) => selectedUpdateStreamIds.has(s.id))
            .map((s) => [s.id, s.old_updated_at] as [string, string]),
        ),
        daily_stream_cards_to_add: diff.daily_stream_cards_new ?? [],
        mind_node_ids_to_add: Array.from(selectedNewMindNodeIds),
        mind_node_ids_to_update: Array.from(selectedUpdateMindNodeIds),
        mind_node_expected_updated_at: Object.fromEntries(
          (diff.mind_nodes_updated ?? [])
            .filter((mn) => selectedUpdateMindNodeIds.has(mn.id))
            .map((mn) => [mn.id, mn.old_updated_at] as [string, string]),
        ),
        mindmap_title_board_ids_to_update: Array.from(selectedUpdateMindmapBoardIds),
        sketch_board_ids_to_apply: Array.from(selectedSketchBoardIds),
        sketch_expected_versions: Object.fromEntries(
          (diff.sketch_boards_updated ?? [])
            .filter((sb) => selectedSketchBoardIds.has(sb.board_id))
            .map((sb) => [sb.board_id, sb.old_version] as [string, string]),
        ),
        package: pkg,
      });
      // 原因：合併完成後在雲端記下「這一包已合併」，iPad 之後上傳才不會對已合併的卡片或日誌誤報；只在所有差異項目都已勾選時標記，
      // 否則未勾選的項目仍只存在雲端舊檔與 iPad，標成已合併會讓覆蓋警告失效。標記失敗不影響已完成的合併，但必須大聲報錯。
      const allSelected =
        selectedNewCardIds.size === diff.cards_new.length &&
        selectedUpdateCardIds.size === diff.cards_updated.length &&
        selectedNewStreamIds.size === (diff.daily_streams_new?.length ?? 0) &&
        selectedUpdateStreamIds.size === (diff.daily_streams_updated?.length ?? 0) &&
        selectedNewMindNodeIds.size === (diff.mind_nodes_new?.length ?? 0) &&
        selectedUpdateMindNodeIds.size === (diff.mind_nodes_updated?.length ?? 0) &&
        selectedUpdateMindmapBoardIds.size === (diff.mindmap_titles_updated?.length ?? 0) &&
        selectedSketchBoardIds.size === (diff.sketch_boards_updated?.length ?? 0);
      if (pkgFromCloud && allSelected) {
        try {
          await markIpadPackageMerged(activeCloudCredential(), pkg.exported_at);
        } catch (markErr) {
          setGoogleAuth(getGoogleAuthState());
          report(markErr, "合併已完成，但雲端「已合併」標記寫入失敗（iPad 下次上傳可能會多跳一次覆蓋確認）");
        }
      }
      const notes: string[] = [];
      if (res.applied.tags_merged) notes.push(`${res.applied.tags_merged} 個同名標籤已併入電腦端既有標籤`);
      if (res.applied.boards_created) notes.push(`已建立 ${res.applied.boards_created} 塊新白板／草稿`);
      if (res.applied.board_cards_skipped) {
        notes.push(`⚠️ ${res.applied.board_cards_skipped} 筆白板歸屬因電腦端沒有對應白板而未套用`);
      }
      if (res.applied.sketch_edges_skipped) {
        notes.push(`⚠️ ${res.applied.sketch_edges_skipped} 條自由連線因端點卡片不在電腦端白板中而略過`);
      }
      const streamSummary =
        (res.applied.daily_streams_added ?? 0) + (res.applied.daily_streams_updated ?? 0) > 0
          ? `、新增 ${res.applied.daily_streams_added ?? 0} 則／更新 ${res.applied.daily_streams_updated ?? 0} 則日誌`
          : "";
      const mindSummary =
        (res.applied.mind_nodes_added ?? 0) + (res.applied.mind_nodes_updated ?? 0) + (res.applied.mindmap_titles_updated ?? 0) > 0
          ? `、新增 ${res.applied.mind_nodes_added ?? 0} 個／更新 ${res.applied.mind_nodes_updated ?? 0} 個心智圖節點`
          : "";
      const sketchSummary =
        (res.applied.sketch_boards_applied ?? 0) > 0
          ? `、合併 ${res.applied.sketch_boards_applied} 個想法草稿／白板草稿`
          : "";
      info(
        `同步成功！新增 ${res.applied.cards_added} 張、更新 ${res.applied.cards_updated} 張、建立 ${res.applied.links_added} 條連結${streamSummary}${mindSummary}${sketchSummary}${notes.length > 0 ? "；" + notes.join("；") : ""}`,
      );
      onApplied();
      onClose();
    } catch (e) {
      report(e, "套用同步變更失敗");
    } finally {
      setApplying(false);
    }
  };

  const hasChanges =
    diff &&
    (diff.cards_new.length > 0 ||
      diff.cards_updated.length > 0 ||
      diff.tags_new.length > 0 ||
      diff.links_new.length > 0 ||
      diff.card_tags_new.length > 0 ||
      diff.board_cards_new.length > 0 ||
      (diff.daily_streams_new?.length ?? 0) > 0 ||
      (diff.daily_streams_updated?.length ?? 0) > 0 ||
      (diff.daily_stream_cards_new?.length ?? 0) > 0 ||
      (diff.mind_nodes_new?.length ?? 0) > 0 ||
      (diff.mind_nodes_updated?.length ?? 0) > 0 ||
      (diff.mindmap_titles_updated?.length ?? 0) > 0 ||
      (diff.sketch_boards_updated?.length ?? 0) > 0);

  return (
    <div className="modal" role="dialog" aria-label="資料同步與備份">
      <div className="modal-card sync-modal-card">
        <div className="sync-head">
          <div className="sync-head-title">
            <h4>資料同步與備份</h4>
            <span className="facet-badge">{isDexie ? "網頁／iPad" : "電腦版"}</span>
          </div>
          <div className="sync-head-actions">
            <button type="button" className="icon-btn" onClick={onClose} aria-label="關閉視窗">
              ✕
            </button>
          </div>
        </div>

        {!isDexie && (
          <>
            <div className="sync-section">
              <div className="sync-section-title">與 iPad 同步</div>
              <div className="sync-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => void handleUploadPcBackupToCloud()}
                  disabled={cloudBusy}
                  title="將電腦端完整資料與用到的圖檔上傳至 Google Drive，供 iPad 下載覆蓋，也可在換電腦還原時補回圖片"
                >
                  {cloudBusy ? "雲端處理中…" : "☁️ 上傳雲端備份 (含圖檔，供 iPad)"}
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => void handlePullIpadFromCloud()}
                  disabled={cloudBusy}
                  title="從 Google Drive 讀取 iPad 上傳的變更，比對後勾選要併入的卡片（與「合併卡片」相同的流程，只是檔案來自 Drive）"
                >
                  {cloudBusy ? "雲端處理中…" : "☁️ 拉取 iPad 資料 (Drive)"}
                </button>
              </div>
              <p className="sync-section-desc">
                上傳：電腦端完整資料加圖檔，更新 Drive 上的主備份，供 iPad 拉取；也是換電腦後還原圖片的來源。
                <br />
                拉取：讀取 iPad 上傳的變更，比對後勾選要併入的卡片、標籤、連結與白板位置。
              </p>
            </div>

            {/* 定時自動備份設定面板（選項 2-A） */}
            <div className="sync-section">
              <div className="sync-section-title">備份</div>
              <label
                style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}
              >
                <input
                  type="checkbox"
                  checked={autoBackupCfg.enabled}
                  onChange={(e) => saveBackupSettings({ enabled: e.target.checked })}
                />
                <span>⏱️ 啟用本機固定檔案定時自動備份（支援開機錯時補償）</span>
              </label>
              {autoBackupCfg.enabled && (
                <div
                  className="muted"
                  style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}
                >
                  <span>
                    {autoBackupCfg.scheduleType === "daily"
                      ? `每天 ${autoBackupCfg.dailyTime}`
                      : `每隔 ${autoBackupCfg.intervalHours} 小時`}
                    ｜上次自動備份：{lastBackupTime ? new Date(lastBackupTime).toLocaleString() : "尚無紀錄"}
                  </span>
                  {!autoBackupCfg.targetPath.trim() && (
                    <span
                      style={{ color: "var(--warn)" }}
                    >
                      ⚠️ 尚未選擇備份檔案位置
                    </span>
                  )}
                </div>
              )}
              <div className="sync-actions">
                <button
                  type="button"
                  onClick={() => void exportBackup()}
                  title="下載電腦端完整資料的 JSON 檔。不含圖檔本身；圖檔請用「上傳雲端備份」"
                >
                  📥 匯出完整備份 (.json)
                </button>
                {autoBackupCfg.enabled && (
                  <button
                    type="button"
                    onClick={() => void handleManualBackupNow()}
                    disabled={savingBackupNow || !autoBackupCfg.targetPath.trim()}
                    title="立即備份到固定檔案；內容有變動時，舊版會先留進歷史資料夾"
                  >
                    {savingBackupNow ? "備份中…" : "立即備份一次"}
                  </button>
                )}
              </div>
              <p className="sync-section-desc">
                匯出完整備份：電腦端的全部資料（卡片、白板、日誌、文獻等）；圖檔本身不在內，圖檔請用「上傳雲端備份」。
              </p>
              {autoBackupCfg.enabled && (
                <details className="sync-fold-inner">
                  <summary>排程與備份檔案位置設定</summary>
                  <div
                    style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}
                  >
                    <div
                      className="muted"
                      style={{ fontSize: 11 }}
                    >
                      內容與「匯出完整備份」相同（不含圖檔）。同一個檔案每次更新；內容有變動時，舊版會先存進該檔案旁的
                      cardboard_backups 資料夾（保留最新 3 份＋近 14 天每天最新一份）。
                    </div>
                    <div className="muted">本機固定備份檔案：</div>
                    <div
                      className="field-row"
                      style={{ margin: 0, display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <input
                        readOnly
                        value={autoBackupCfg.targetPath}
                        onClick={() => void handlePickBackupPath()}
                        placeholder="點擊右側「瀏覽選取…」指定備份 .json 檔案位置"
                        title={autoBackupCfg.targetPath || "點擊瀏覽選取備份檔案位置"}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontFamily: "monospace",
                          fontSize: 12,
                          padding: "4px 8px",
                          cursor: "pointer",
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickBackupPath()}
                        disabled={pickingBackupPath || savingBackupNow}
                        style={{ fontSize: 12, padding: "4px 10px", flexShrink: 0 }}
                      >
                        {pickingBackupPath ? "選取中…" : "📂 瀏覽選取…"}
                      </button>
                      {autoBackupCfg.targetPath && (
                        <button
                          type="button"
                          onClick={() => saveBackupSettings({ targetPath: "" })}
                          disabled={pickingBackupPath || savingBackupNow}
                          title="清除備份路徑"
                          style={{ fontSize: 12, padding: "4px 8px", flexShrink: 0 }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                    <div
                      style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}
                    >
                      <label
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        <input
                          type="radio"
                          name="scheduleType"
                          checked={autoBackupCfg.scheduleType === "daily"}
                          onChange={() => saveBackupSettings({ scheduleType: "daily" })}
                        />
                        <span>每天固定時間：</span>
                        <input
                          type="time"
                          value={autoBackupCfg.dailyTime}
                          onChange={(e) => saveBackupSettings({ dailyTime: e.target.value })}
                          disabled={autoBackupCfg.scheduleType !== "daily"}
                          style={{ padding: "2px 4px", fontSize: 12 }}
                        />
                      </label>
                      <label
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        <input
                          type="radio"
                          name="scheduleType"
                          checked={autoBackupCfg.scheduleType === "interval"}
                          onChange={() => saveBackupSettings({ scheduleType: "interval" })}
                        />
                        <span>每隔：</span>
                        <input
                          type="number"
                          min={0.5}
                          max={48}
                          step={0.5}
                          value={autoBackupCfg.intervalHours}
                          onChange={(e) => saveBackupSettings({ intervalHours: Number(e.target.value) || 1 })}
                          disabled={autoBackupCfg.scheduleType !== "interval"}
                          style={{ width: 52, padding: "2px 4px", fontSize: 12 }}
                        />
                        <span>小時</span>
                      </label>
                    </div>
                  </div>
                </details>
              )}
            </div>
          </>
        )}

        <details
          className="sync-fold"
          open={connOpen}
          onToggle={(e) => setConnOpen(e.currentTarget.open)}
        >
          <summary>
            ☁️ 雲端連線設定
            <span
              className={`facet-badge sync-badge ${cloudConfigured ? "green" : "amber"}`}
              style={{ marginLeft: 8 }}
            >
              {cloudConfigured
                ? authMode === "oauth" ? "已登入" : "金鑰已設定"
                : authMode === "oauth" ? "尚未登入" : "尚未設定金鑰"}
            </span>
          </summary>
        <div
          className="resolve-box"
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
        >
          <div
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}
          >
            <div
              className="tabs"
              role="tablist"
              aria-label="Google Drive 認證方式"
              style={{ margin: 0 }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={authMode === "key"}
                className={authMode === "key" ? "on" : ""}
                onClick={() => switchAuthMode("key")}
                disabled={cloudBusy}
              >
                🔑 金鑰模式（日常免登）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={authMode === "oauth"}
                className={authMode === "oauth" ? "on" : ""}
                onClick={() => switchAuthMode("oauth")}
                disabled={cloudBusy}
              >
                👤 Google 帳號登入（換裝置／免金鑰）
              </button>
            </div>
            {authMode === "oauth" && (
              <span className={`facet-badge sync-badge ${googleAuth.signedIn ? "green" : "amber"}`}>
                {googleAuth.signedIn
                  ? `已登入（有效至 ${new Date(googleAuth.expiresAt).toLocaleTimeString()}）`
                  : "尚未登入"}
              </span>
            )}
          </div>

          {authMode === "oauth" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="primary"
                  onClick={handleGoogleSignIn}
                  disabled={cloudBusy}
                >
                  {googleAuth.signedIn ? "🔄 切換 Google 帳號" : "👤 使用 Google 帳號登入"}
                </button>
                {googleAuth.signedIn && (
                  <button
                    type="button"
                    onClick={handleGoogleSignOut}
                    disabled={cloudBusy}
                  >
                    登出
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowOAuthClientInput((v) => !v)}
                  aria-expanded={showOAuthClientInput}
                  style={{ fontSize: 12, marginLeft: "auto" }}
                >
                  ⚙️ Client ID 設定
                </button>
              </div>
              {showOAuthClientInput && (
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                  <span className="muted">
                    Google OAuth Client ID（與金鑰同專案即可互通備份；若已於 .env 設定 VITE_GDRIVE_OAUTH_CLIENT_ID 則免填）
                  </span>
                  <input
                    type="text"
                    value={oauthClientId}
                    onChange={(e) => {
                      setOauthClientId(e.target.value);
                      saveOAuthClientId(e.target.value);
                    }}
                    placeholder="xxxxxxxx.apps.googleusercontent.com"
                    style={{ width: "100%", fontFamily: "monospace", fontSize: 12 }}
                  />
                </label>
              )}
            </div>
          )}

          {mediaProgress && (
            <div
              className="muted"
              style={{ fontSize: 12 }}
            >
              ☁️ 正在處理雲端圖片：{mediaProgress.done} / {mediaProgress.total}…
            </div>
          )}
        </div>

        {authMode === "key" && (
          <label className="sync-section">
            <span className="sync-section-title">
              Google Drive 金鑰（<code>CLIENT_ID|CLIENT_SECRET|REFRESH_TOKEN</code>）
            </span>
            <input
              type="password"
              value={cloudCredential}
              onChange={(e) => {
                setCloudCredential(e.target.value);
                saveCloudCredential(e.target.value);
              }}
              placeholder="貼上金鑰（輸入一次即自動記憶於本機）"
              style={{ width: "100%" }}
            />
          </label>
        )}
        </details>

        <details className="sync-fold">
          <summary>📂 Google Drive 備份檔案（瀏覽、另存快照、指定版本）</summary>
        <div
          className="resolve-box"
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
        >
          <p className="sync-section-desc">
            列出 Drive 上所有 cardboard-*.json（主備份、iPad 變更檔、快照），可針對特定版本比對合併或還原。
          </p>
          <div className="sync-actions">
            <button
              type="button"
              onClick={() => void refreshDriveFiles()}
              disabled={cloudBusy || driveListLoading}
              style={{ fontSize: 12 }}
            >
              {driveListLoading ? "載入中…" : driveFiles ? "🔄 重新整理清單" : "📂 瀏覽 Drive 備份檔"}
            </button>
            <button
              type="button"
              onClick={() => void handleUploadSnapshotToDrive()}
              disabled={cloudBusy || applying}
              style={{ fontSize: 12 }}
              title="以帶時間戳的新檔名上傳目前完整備份與圖檔，不覆蓋主備份檔"
            >
              ☁️ 另存時間戳快照至 Drive (含圖檔)
            </button>
          </div>
          <p className="sync-section-desc">
            另存快照：把目前完整資料與圖檔另存成帶時間戳的新檔（cardboard-snapshot-…），不會覆蓋「上傳雲端備份」的主備份檔，iPad 的一鍵拉取也不會用到它。適合在大量整理或還原前留一個可指定還原的時間點。
            <br />
            目前沒有自動清除快照的機制，需自行到 Drive 刪除；清單只顯示最新 100 個檔案。
          </p>

          {driveFiles !== null &&
            (driveFiles.length === 0 ? (
              <div
                className="muted"
                style={{ fontSize: 12 }}
              >
                目前 Google Drive 上找不到任何 Cardboard 備份檔（cardboard-*.json）。
              </div>
            ) : (
              <div
                className="sync-diff-list"
                style={{ maxHeight: 170, overflow: "auto" }}
              >
                {driveFiles.map((f) => (
                  <div
                    key={f.id}
                    className="sync-diff-item"
                    style={{ gap: 8, flexWrap: "wrap" }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 180, flex: 1 }}>
                      <strong style={{ fontSize: 12, wordBreak: "break-all" }}>{f.name}</strong>
                      <span
                        className="muted"
                        style={{ fontSize: 11 }}
                      >
                        {formatSyncTime(f.modifiedTime)} · {formatByteSize(f.size)}
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {isDexie ? (
                        <button
                          type="button"
                          className="primary"
                          style={{ fontSize: 11, padding: "2px 8px" }}
                          disabled={cloudBusy}
                          onClick={() => void handleIpadPullFileFromDrive(f)}
                        >
                          ☁️ 覆蓋同步
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            style={{ fontSize: 11, padding: "2px 8px" }}
                            disabled={cloudBusy || applying}
                            onClick={() => void handlePullIpadFromCloud(f)}
                          >
                            📂 比對合併
                          </button>
                          <button
                            type="button"
                            className="danger"
                            style={{ fontSize: 11, padding: "2px 8px" }}
                            disabled={cloudBusy || applying}
                            onClick={() => void handlePcDriveFileOverwrite(f)}
                          >
                            ⚠️ 覆蓋還原
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ))}
        </div>
        </details>

        {isDexie ? (
          /* ==================== iPad 專屬介面 ==================== */
          <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 6 }}>
            <div className="resolve-box" style={{ padding: 12 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                1. 從電腦版備份同步至 iPad（整庫覆蓋，圖片於背景自動補齊）
              </div>
              <p className="muted" style={{ margin: "0 0 10px 0", fontSize: 12 }}>
                從 Google Drive 拉取電腦版匯出的最新備份並同步至 iPad。文字資料會立即匯入，引用圖片將於背景自動補齊；同步完成後會自動記錄時間戳，作為後續匯出 iPad 新增／修改卡片的基準。
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="primary"
                  onClick={handleIpadPullFromDrive}
                  disabled={cloudBusy}
                >
                  {cloudBusy ? "雲端傳輸中…" : "☁️ 從 Drive 拉取電腦版備份同步"}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={cloudBusy}
                >
                  📥 選取電腦備份檔 (.json) 同步…
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: "none" }}
                  onChange={(e) => void handleIpadImportBackupFile(e)}
                />
              </div>
            </div>

            <div className="resolve-box" style={{ padding: 12 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                2. 匯出 iPad 資料（依時間戳篩選新增或修改的卡片）
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                <label className="sync-check-row" style={{ fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={onlyChangedAfterBaseline}
                    onChange={(e) => setOnlyChangedAfterBaseline(e.target.checked)}
                  />
                  <span>僅匯出匯入備份時間戳之後建立或修改的卡片</span>
                </label>

                {onlyChangedAfterBaseline && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                    <span className="muted">基準時間戳：</span>
                    <input
                      type="datetime-local"
                      step={1}
                      value={customCutoffLocal}
                      onChange={(e) => setCustomCutoffLocal(e.target.value)}
                      style={{ padding: "4px 6px", fontSize: 12 }}
                    />
                    {ipadBaseline && (
                      <button
                        type="button"
                        style={{ fontSize: 11, padding: "2px 6px" }}
                        onClick={() => setCustomCutoffLocal(toDatetimeLocalValue(ipadBaseline.imported_at))}
                        title="重設為上次匯入電腦備份的時間"
                      >
                        重設為上次匯入備份時間
                      </button>
                    )}
                    {!ipadBaseline && !customCutoffLocal && (
                      <span className="muted">（尚無匯入備份紀錄，可手動指定時間戳或直接匯出全部）</span>
                    )}
                  </div>
                )}

                <div
                  className="sync-summary-bar"
                  style={{ marginTop: 2 }}
                >
                  <span>
                    符合條件：<strong>{ipadFilteredExport.matchedCards.length}</strong> 張卡片、
                    <strong>{ipadFilteredExport.matchedStreams.length}</strong> 則日誌、
                    <strong>{ipadFilteredExport.matchedMindNodes.length}</strong> 個心智圖節點、
                    <strong>{ipadFilteredExport.matchedSketchBoardIds.length}</strong> 個想法草稿／白板草稿
                    <span className="muted">
                      （iPad 全庫共 {ipadFilteredExport.totalCount} 張卡片、{ipadFilteredExport.totalStreamCount} 則日誌、{ipadFilteredExport.totalMindNodeCount} 個心智圖節點、{ipadFilteredExport.totalSketchBoardCount} 個想法草稿／白板草稿）
                    </span>
                  </span>
                </div>

                {onlyChangedAfterBaseline &&
                  (ipadFilteredExport.matchedCards.length > 0 || ipadFilteredExport.matchedStreams.length > 0) && (
                    <div
                      className="sync-diff-list"
                      style={{ maxHeight: 150, overflow: "auto" }}
                    >
                      {ipadFilteredExport.matchedCards.map((c) => {
                        const isNewAfterBaseline = ipadBaseline && !ipadBaseline.card_signatures[c.id];
                        return (
                          <div
                            key={c.id}
                            className="sync-diff-item"
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span className={`facet-badge sync-badge ${isNewAfterBaseline ? "green" : "blue"}`}>
                                {isNewAfterBaseline ? "新增卡片" : "修改卡片"}
                              </span>
                              <strong>{c.title || "（無標題）"}</strong>
                            </div>
                            <span
                              className="muted"
                              style={{ fontSize: 11 }}
                            >
                              {new Date(c.updated_at).toLocaleString()}
                            </span>
                          </div>
                        );
                      })}
                      {ipadFilteredExport.matchedStreams.map((s) => {
                        const isNewAfterBaseline =
                          ipadBaseline?.stream_signatures && !ipadBaseline.stream_signatures[s.id];
                        return (
                          <div
                            key={`stream:${s.id}`}
                            className="sync-diff-item"
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span className={`facet-badge sync-badge ${isNewAfterBaseline ? "green" : "blue"}`}>
                                {isNewAfterBaseline ? "新增日誌" : "修改日誌"}
                              </span>
                              <strong>
                                {s.day} · {s.title || (s.kind === "journal" ? "（無標題靈感）" : "（未命名主題串）")}
                              </strong>
                            </div>
                            <span
                              className="muted"
                              style={{ fontSize: 11 }}
                            >
                              {new Date(s.updated_at).toLocaleString()}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                  <button
                    type="button"
                    className="primary"
                    onClick={handleIpadUploadToDrive}
                    disabled={cloudBusy || !ipadFilteredExport.pkg}
                    title="將篩選後的變更上傳至 Google Drive，供電腦版拉取合併"
                  >
                    {cloudBusy
                      ? "雲端傳輸中…"
                      : `☁️ 上傳變更至 Drive（${ipadFilteredExport.matchedCards.length} 卡 / ${ipadFilteredExport.matchedStreams.length} 日誌）`}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleIpadExportJson(false)}
                    disabled={cloudBusy || !ipadFilteredExport.pkg}
                    title="匯出上方篩選條件的變更封包（供電腦端合併匯入）"
                  >
                    📤 匯出篩選變更 (.json, {ipadFilteredExport.matchedCards.length} 卡 / {ipadFilteredExport.matchedStreams.length} 日誌)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleIpadExportJson(true)}
                    disabled={cloudBusy || !ipadFullPkg || ipadFilteredExport.totalCount === 0}
                    title="匯出瀏覽器內的完整資料庫備份（含全部卡片、白板與分組框）"
                  >
                    📥 匯出完整全庫備份 (.json, {ipadFilteredExport.totalCount} 張)
                  </button>
                </div>
              </div>
            </div>

            <div className="modal-actions">
              <button type="button" onClick={onClose} disabled={cloudBusy}>
                關閉
              </button>
            </div>
          </div>
        ) : (
          /* ==================== 電腦版專屬介面 ==================== */
          <>
            <details className="sync-fold">
              <summary>匯入與還原</summary>
              <div className="sync-section">
                <div className="sync-section-title">合併匯入（不會刪除任何東西）</div>
                <p className="sync-section-desc">
                  從 JSON 挑選要併入的卡片（iPad 變更檔、舊備份、其他電腦的備份皆可），只處理卡片、標籤、連結與白板位置。
                </p>
                <div className="sync-actions">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={cloudBusy}
                    title="從 JSON 檔（iPad 變更檔、舊備份、其他電腦的備份皆可）比對差異，勾選要併入的卡片。只處理卡片、標籤、連結與白板位置；不會刪除任何東西，也不會動日誌、文獻、問題白板等資料"
                  >
                    📂 合併卡片…
                  </button>
                </div>
              </div>
              <div className="sync-section sync-danger">
                <div className="sync-section-title">⚠️ 完整覆蓋還原（危險）</div>
                <p className="sync-section-desc">
                  把整個資料庫換成備份的內容。還原前會先補回缺少的圖檔，並自動留一份目前資料庫的快照。
                  <br />
                  「還原最新主備份」讀取 Drive 上固定檔名 cardboard-pc-backup.json（「上傳雲端備份」更新的那個檔）；要還原快照或其他版本，請到上方「Google Drive 備份檔案」清單，在該檔那一列按「覆蓋還原」。
                </p>
                <div className="sync-actions">
                  <button
                    type="button"
                    className="danger"
                    onClick={() => overwriteInputRef.current?.click()}
                    disabled={cloudBusy}
                    title="【危險】把整個資料庫換成所選 JSON 備份的內容（還原前會自動留一份目前資料庫的快照）"
                  >
                    ⚠️ 以檔案完整覆蓋還原…
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void handlePullPcBackupFromDrive()}
                    disabled={cloudBusy || applying}
                    title="從 Google Drive 下載最新的電腦端完整備份並補回缺失圖檔後覆蓋還原（還原前會自動留整庫快照）"
                  >
                    {cloudBusy ? "雲端處理中…" : "⚠️ 還原最新主備份 (Drive，含補圖)"}
                  </button>
                </div>
              </div>
            </details>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => void handleFileSelect(e)}
            />
            <input
              ref={overwriteInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => void handlePcOverwriteImport(e)}
            />



            {comparing && <div className="muted pad">正在比對資料庫差異…</div>}

            {diff && (
              <div className="sync-diff-container">
                <div className="sync-summary-bar">
                  <span>來源裝置：<strong>{diff.source_device === "ipad" ? "iPad / 網頁版" : diff.source_device === "pc" ? "電腦版備份" : diff.source_device || "未知"}</strong></span>
                  <span>封包時間：{new Date(diff.exported_at).toLocaleString()}</span>
                  <span className="count">略過未變更／較舊卡片：{diff.cards_unchanged_count} 張</span>
                </div>

                {diff.tags_updated.length > 0 && (
                  <div className="muted" style={{ fontSize: 12, padding: "6px 0" }}>
                    ⚠️ {diff.tags_updated.length} 個標籤在匯入檔與電腦端內容不同，本次<strong>不會套用</strong>
                    （標籤沒有修改時間，無法判斷哪邊較新）：{diff.tags_updated.map((t) => t.name).join("、")}
                  </div>
                )}
                {!hasChanges ? (
                  <div className="empty">沒有可套用的變更。</div>
                ) : (
                  <>
                    <div className="tabs" role="tablist" style={{ marginBottom: 4 }}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === "new"}
                        className={activeTab === "new" ? "on" : ""}
                        onClick={() => setActiveTab("new")}
                      >
                        🆕 新卡片（{diff.cards_new.length}） — 已選 {selectedNewCardIds.size}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === "updated"}
                        className={activeTab === "updated" ? "on" : ""}
                        onClick={() => setActiveTab("updated")}
                      >
                        🔄 既有卡片兩邊不一致（{diff.cards_updated.length}） — 已選 {selectedUpdateCardIds.size}
                      </button>
                    </div>

                    {activeTab === "new" ? (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <label className="sync-check-row" style={{ fontWeight: 600 }}>
                            <input
                              type="checkbox"
                              checked={
                                diff.cards_new.length > 0 &&
                                selectedNewCardIds.size === diff.cards_new.length
                              }
                              disabled={diff.cards_new.length === 0}
                              onChange={(e) =>
                                setSelectedNewCardIds(
                                  e.target.checked ? new Set(diff.cards_new.map((c) => c.id)) : new Set(),
                                )
                              }
                            />
                            全選所有新卡片（{diff.cards_new.length} 張）
                          </label>
                          <span className="muted" style={{ fontSize: 12 }}>
                            附帶追加：{diff.tags_new.length} 標籤 · {diff.board_cards_new.length} 白板歸屬
                          </span>
                        </div>

                        <div className="sync-diff-list">
                          {diff.cards_new.length === 0 &&
                            (diff.daily_streams_new?.length ?? 0) === 0 &&
                            (diff.mind_nodes_new?.length ?? 0) === 0 &&
                            !(diff.sketch_boards_updated ?? []).some((sb) => sb.is_new_board) && (
                              <div className="empty">本次匯入沒有新卡片、新日誌、新心智圖節點或新想法草稿。請切換至「既有項目兩邊不一致」分頁檢視修改。</div>
                            )}
                          {(diff.sketch_boards_updated ?? [])
                            .filter((sb) => sb.is_new_board)
                            .map((sb: SyncSketchBoardDiff) => (
                              <div key={`sketch-new:${sb.board_id}`} className="sync-diff-item">
                                <label className="sync-check-row">
                                  <input
                                    type="checkbox"
                                    checked={selectedSketchBoardIds.has(sb.board_id)}
                                    onChange={() => toggleSketchBoard(sb.board_id)}
                                  />
                                  <span className="facet-badge sync-badge green">
                                    {sb.board_kind === "sketch" ? "新增想法草稿" : "新增白板想法草稿"}
                                  </span>
                                  <strong>{sb.board_name || "（未命名）"}</strong>
                                </label>
                                <span className="snippet" style={{ maxWidth: 280 }}>
                                  節點 +{sb.nodes_added} · 連線 +{sb.edges_added}
                                  {sb.groups_changed ? ` · 分組框 ${sb.groups_changed}` : ""}
                                  {sb.notes_changed ? ` · 便利貼 ${sb.notes_changed}` : ""}
                                </span>
                              </div>
                            ))}
                          {(diff.mind_nodes_new ?? []).map((mn) => (
                            <div
                              key={`mind-new:${mn.id}`}
                              className="sync-diff-item"
                            >
                              <label className="sync-check-row">
                                <input
                                  type="checkbox"
                                  checked={selectedNewMindNodeIds.has(mn.id)}
                                  onChange={() => toggleNewMindNode(mn.id)}
                                />
                                <span className="facet-badge sync-badge green">
                                  新增心智圖節點
                                </span>
                                <strong>{mn.text || mn.ref_title_snapshot || "（未命名節點）"}</strong>
                              </label>
                              <span
                                className="snippet"
                                style={{ maxWidth: 260 }}
                              >
                                {mn.edge_label ? `連線：${mn.edge_label}` : mn.type}
                              </span>
                            </div>
                          ))}
                          {diff.cards_new.map((c) => (
                            <div
                              key={c.id}
                              className="sync-diff-item"
                            >
                              <label className="sync-check-row">
                                <input
                                  type="checkbox"
                                  checked={selectedNewCardIds.has(c.id)}
                                  onChange={() => toggleNewCard(c.id)}
                                />
                                <span className="facet-badge sync-badge green">
                                  新增
                                </span>
                                <strong>{c.title || "（無標題）"}</strong>
                              </label>
                              <span
                                className="snippet"
                                style={{ maxWidth: 260 }}
                              >
                                {c.body.slice(0, 50) || "（空內文）"}
                              </span>
                            </div>
                          ))}
                          {(diff.daily_streams_new ?? []).map((s) => (
                            <div
                              key={`stream:${s.id}`}
                              className="sync-diff-item"
                            >
                              <label className="sync-check-row">
                                <input
                                  type="checkbox"
                                  checked={selectedNewStreamIds.has(s.id)}
                                  onChange={() => toggleNewStream(s.id)}
                                />
                                <span className="facet-badge sync-badge green">
                                  新增{s.kind === "journal" ? "靈感" : "總結"}
                                </span>
                                <strong>
                                  {s.day} · {s.title || "（無標題）"}
                                </strong>
                              </label>
                              <span
                                className="snippet"
                                style={{ maxWidth: 260 }}
                              >
                                {(s.review_text || s.recall_text).slice(0, 50) || "（空內容）"}
                              </span>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                          <label className="sync-check-row" style={{ fontWeight: 600 }}>
                            <input
                              type="checkbox"
                              checked={
                                diff.cards_updated.length > 0 &&
                                selectedUpdateCardIds.size === diff.cards_updated.length
                              }
                              disabled={diff.cards_updated.length === 0}
                              onChange={(e) =>
                                setSelectedUpdateCardIds(
                                  e.target.checked ? new Set(diff.cards_updated.map((c) => c.id)) : new Set(),
                                )
                              }
                            />
                            全選不一致卡片（{diff.cards_updated.length} 張）
                          </label>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <button
                              type="button"
                              style={{ fontSize: 11, padding: "2px 8px" }}
                              onClick={() => {
                                const newer = (diff.cards_updated as ExtendedCardDiff[])
                                  .filter((c) => isCardNewer(c))
                                  .map((c) => c.id);
                                setSelectedUpdateCardIds(new Set(newer));
                              }}
                              title="只勾選匯入檔最後修改時間較電腦端更新的卡片"
                            >
                              ⚡ 只勾選匯入檔較新
                            </button>
                          </div>
                        </div>

                        <div className="sync-diff-list">
                          {diff.cards_updated.length === 0 &&
                            (diff.daily_streams_updated?.length ?? 0) === 0 &&
                            (diff.mind_nodes_updated?.length ?? 0) === 0 &&
                            (diff.mindmap_titles_updated?.length ?? 0) === 0 &&
                            !(diff.sketch_boards_updated ?? []).some((sb) => !sb.is_new_board) && (
                              <div className="empty">所有既有卡片、日誌、心智圖與想法草稿在兩邊皆完全一致。</div>
                            )}
                          {(diff.sketch_boards_updated ?? [])
                            .filter((sb) => !sb.is_new_board)
                            .map((sb: SyncSketchBoardDiff) => (
                              <div key={`sketch-upd:${sb.board_id}`} className="sync-diff-item">
                                <label className="sync-check-row">
                                  <input
                                    type="checkbox"
                                    checked={selectedSketchBoardIds.has(sb.board_id)}
                                    onChange={() => toggleSketchBoard(sb.board_id)}
                                  />
                                  <span className={`facet-badge sync-badge ${sb.is_newer ? "green" : "amber"}`}>
                                    {sb.board_kind === "sketch" ? "草稿" : "白板"} · {sb.is_newer ? "匯入較新" : "電腦較新"}
                                  </span>
                                  <strong>{sb.board_name || "（未命名）"}</strong>
                                </label>
                                <span className="snippet" style={{ maxWidth: 320 }}>
                                  節點 +{sb.nodes_added}/~{sb.nodes_updated}/-{sb.nodes_removed} · 連線 +{sb.edges_added}/~{sb.edges_updated}/-{sb.edges_removed}
                                  {sb.groups_changed ? ` · 分組框 ${sb.groups_changed}` : ""}
                                  {sb.notes_changed ? ` · 便利貼 ${sb.notes_changed}` : ""}
                                </span>
                              </div>
                            ))}
                          {(diff.mindmap_titles_updated ?? []).map((mt: SyncMindmapTitleDiff) => (
                            <div
                              key={`mindmap-title:${mt.board_id}`}
                              className="sync-diff-item"
                            >
                              <label className="sync-check-row">
                                <input
                                  type="checkbox"
                                  checked={selectedUpdateMindmapBoardIds.has(mt.board_id)}
                                  onChange={() => toggleUpdateMindmapBoard(mt.board_id)}
                                />
                                <span className="facet-badge sync-badge blue">
                                  心智圖名稱
                                </span>
                                <strong>
                                  {mt.board_name}：{mt.old_mindmap_title || "（未命名）"} → {mt.new_mindmap_title || "（回退白板名）"}
                                </strong>
                              </label>
                            </div>
                          ))}
                          {(diff.mind_nodes_updated ?? []).map((mn: SyncMindNodeDiff) => {
                            const mnNewer = (mn.new_updated_at || "") > (mn.old_updated_at || "");
                            return (
                              <div
                                key={`mind-upd:${mn.id}`}
                                className="sync-diff-item"
                              >
                                <label className="sync-check-row">
                                  <input
                                    type="checkbox"
                                    checked={selectedUpdateMindNodeIds.has(mn.id)}
                                    onChange={() => toggleUpdateMindNode(mn.id)}
                                  />
                                  <span className={`facet-badge sync-badge ${mnNewer ? "green" : "amber"}`}>
                                    {mnNewer ? "匯入節點較新" : "電腦端節點較新"}
                                  </span>
                                  <strong>
                                    [{mn.board_name}] {mn.new_text || mn.old_text || "（未命名節點）"}
                                  </strong>
                                  {mn.diff_fields.map((f) => (
                                    <span
                                      key={f}
                                      className="facet-badge"
                                    >
                                      {f}
                                    </span>
                                  ))}
                                </label>
                                <span
                                  className="muted"
                                  style={{ fontSize: 11 }}
                                >
                                  匯入：{formatSyncTime(mn.new_updated_at)}
                                </span>
                              </div>
                            );
                          })}
                          {(diff.daily_streams_updated ?? []).map((s: SyncDailyStreamDiff) => {
                            const streamNewer = (s.new_updated_at || "") > (s.old_updated_at || "");
                            return (
                              <div
                                key={`stream:${s.id}`}
                                className="sync-diff-item"
                              >
                                <label className="sync-check-row">
                                  <input
                                    type="checkbox"
                                    checked={selectedUpdateStreamIds.has(s.id)}
                                    onChange={() => toggleUpdateStream(s.id)}
                                  />
                                  <span className={`facet-badge sync-badge ${streamNewer ? "green" : "amber"}`}>
                                    {streamNewer ? "匯入日誌較新" : "電腦端日誌較新"}
                                  </span>
                                  <strong>
                                    {s.day} · {s.new_title || s.old_title || "（無標題）"}
                                  </strong>
                                  {s.diff_fields.map((f) => (
                                    <span
                                      key={f}
                                      className="facet-badge"
                                    >
                                      {f}
                                    </span>
                                  ))}
                                </label>
                                <span
                                  className="muted"
                                  style={{ fontSize: 11 }}
                                >
                                  匯入：{formatSyncTime(s.new_updated_at)}
                                </span>
                              </div>
                            );
                          })}
                          {(diff.cards_updated as ExtendedCardDiff[]).map((c) => {
                            const newer = isCardNewer(c);
                            const isExpanded = expandedDiffIds.has(c.id);
                            const fields =
                              c.diff_fields && c.diff_fields.length > 0
                                ? c.diff_fields
                                : [
                                    ...(c.old_title !== c.new_title ? ["標題"] : []),
                                    ...(c.old_body !== c.new_body ? ["內容"] : []),
                                  ];
                            const titleDiff = c.old_title !== c.new_title;
                            const bodyDiff = c.old_body !== c.new_body;
                            const typeDiff =
                              c.old_card_type !== undefined &&
                              c.new_card_type !== undefined &&
                              c.old_card_type !== c.new_card_type;
                            const statusDiff =
                              c.old_curation_status !== undefined &&
                              c.new_curation_status !== undefined &&
                              c.old_curation_status !== c.new_curation_status;
                            const tagsDiff =
                              JSON.stringify(c.old_tags ?? []) !== JSON.stringify(c.new_tags ?? []);
                            const linksDiff =
                              JSON.stringify(c.old_links ?? []) !== JSON.stringify(c.new_links ?? []);

                            return (
                              <div
                                key={c.id}
                                className="sync-diff-item"
                                style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}
                              >
                                <div
                                  style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                    gap: 8,
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <label className="sync-check-row" style={{ flex: 1, minWidth: 200 }}>
                                    <input
                                      type="checkbox"
                                      checked={selectedUpdateCardIds.has(c.id)}
                                      onChange={() => toggleUpdateCard(c.id)}
                                    />
                                    <span className={`facet-badge sync-badge ${newer ? "green" : "amber"}`}>
                                      {newer ? "匯入檔較新" : "電腦端較新"}
                                    </span>
                                    <strong>{c.new_title || c.old_title || c.title || "（無標題）"}</strong>
                                    {fields.map((f) => (
                                      <span key={f} className="facet-badge">
                                        {f}
                                      </span>
                                    ))}
                                  </label>

                                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <span className="muted" style={{ fontSize: 11, textAlign: "right" }}>
                                      匯入：{formatSyncTime(c.new_updated_at)}
                                      <br />
                                      電腦：{formatSyncTime(c.old_updated_at)}
                                    </span>
                                    <button
                                      type="button"
                                      style={{ fontSize: 12, padding: "2px 8px" }}
                                      onClick={() => toggleExpandDiff(c.id)}
                                    >
                                      {isExpanded ? "▴ 收合差異" : "▾ 展開差異"}
                                    </button>
                                  </div>
                                </div>

                                {isExpanded && (
                                  <div
                                    style={{
                                      display: "flex",
                                      flexDirection: "column",
                                      gap: 8,
                                      marginTop: 4,
                                      paddingTop: 8,
                                      borderTop: "1px dashed var(--line)",
                                      fontSize: 12,
                                    }}
                                  >
                                    {titleDiff && (
                                      <div className="diff-view-box" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
                                        <div className="diff-pane">
                                          <div className="diff-pane-head">標題（電腦端）</div>
                                          <div>{c.old_title || "（無標題）"}</div>
                                        </div>
                                        <div className="diff-pane new">
                                          <div className="diff-pane-head">標題（匯入檔）</div>
                                          <div>{c.new_title || "（無標題）"}</div>
                                        </div>
                                      </div>
                                    )}

                                    {(typeDiff || statusDiff) && (
                                      <div className="diff-view-box" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
                                        <div className="diff-pane">
                                          <div className="diff-pane-head">型態與整理狀態（電腦端）</div>
                                          <div>
                                            型態：{formatCardType(c.old_card_type)} ／ 狀態：{formatCuration(c.old_curation_status)}
                                          </div>
                                        </div>
                                        <div className="diff-pane new">
                                          <div className="diff-pane-head">型態與整理狀態（匯入檔）</div>
                                          <div>
                                            型態：{formatCardType(c.new_card_type)} ／ 狀態：{formatCuration(c.new_curation_status)}
                                          </div>
                                        </div>
                                      </div>
                                    )}

                                    {tagsDiff && (
                                      <div className="diff-view-box" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
                                        <div className="diff-pane">
                                          <div className="diff-pane-head">標籤（電腦端）</div>
                                          <div className="chips">
                                            {(c.old_tags ?? []).length === 0 ? (
                                              <span className="muted">無標籤</span>
                                            ) : (
                                              (c.old_tags ?? []).map((t) => (
                                                <span key={t} className="chip">
                                                  {t}
                                                </span>
                                              ))
                                            )}
                                          </div>
                                        </div>
                                        <div className="diff-pane new">
                                          <div className="diff-pane-head">標籤（匯入檔）</div>
                                          <div className="chips">
                                            {(c.new_tags ?? []).length === 0 ? (
                                              <span className="muted">無標籤</span>
                                            ) : (
                                              (c.new_tags ?? []).map((t) => (
                                                <span key={t} className="chip">
                                                  {t}
                                                </span>
                                              ))
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    )}

                                    {linksDiff && (
                                      <div className="diff-view-box" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
                                        <div className="diff-pane">
                                          <div className="diff-pane-head">語意連結（電腦端）</div>
                                          {(c.old_links ?? []).length === 0 ? (
                                            <span className="muted">無連結</span>
                                          ) : (
                                            <ul className="plain" style={{ fontSize: 11 }}>
                                              {(c.old_links ?? []).map((l, idx) => (
                                                <li key={idx}>{l}</li>
                                              ))}
                                            </ul>
                                          )}
                                        </div>
                                        <div className="diff-pane new">
                                          <div className="diff-pane-head">語意連結（匯入檔）</div>
                                          {(c.new_links ?? []).length === 0 ? (
                                            <span className="muted">無連結</span>
                                          ) : (
                                            <ul className="plain" style={{ fontSize: 11 }}>
                                              {(c.new_links ?? []).map((l, idx) => (
                                                <li key={idx}>{l}</li>
                                              ))}
                                            </ul>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                    {bodyDiff && (
                                      <div className="diff-view-box" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
                                        <div className="diff-pane">
                                          <div className="diff-pane-head">內文（電腦端目前內容）</div>
                                          <pre className="diff-pane-body">{c.old_body || "（空）"}</pre>
                                        </div>
                                        <div className="diff-pane new">
                                          <div className="diff-pane-head">內文（匯入檔案新內容）</div>
                                          <pre className="diff-pane-body">{c.new_body || "（空）"}</pre>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            {diff && (
              <div
                className="modal-actions"
                style={{ marginTop: 8 }}
              >
                <button
                  type="button"
                  onClick={onClose}
                  disabled={applying}
                >
                  取消
                </button>
                {hasChanges && (
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      applying ||
                      (selectedNewCardIds.size === 0 &&
                        selectedUpdateCardIds.size === 0 &&
                        selectedNewStreamIds.size === 0 &&
                        selectedUpdateStreamIds.size === 0 &&
                        selectedNewMindNodeIds.size === 0 &&
                        selectedUpdateMindNodeIds.size === 0 &&
                        selectedUpdateMindmapBoardIds.size === 0 &&
                        selectedSketchBoardIds.size === 0 &&
                        diff.tags_new.length === 0 &&
                        diff.links_new.length === 0 &&
                        diff.card_tags_new.length === 0 &&
                        diff.board_cards_new.length === 0 &&
                        (diff.daily_stream_cards_new?.length ?? 0) === 0)
                    }
                    onClick={() => void applyChanges()}
                  >
                    {applying
                      ? "套用中…"
                      : `確認套用所選變更（新卡 ${selectedNewCardIds.size}＋更新 ${selectedUpdateCardIds.size}＋日誌 ${selectedNewStreamIds.size + selectedUpdateStreamIds.size}＋心智圖 ${selectedNewMindNodeIds.size + selectedUpdateMindNodeIds.size + selectedUpdateMindmapBoardIds.size}＋想法草稿 ${selectedSketchBoardIds.size}）`}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}