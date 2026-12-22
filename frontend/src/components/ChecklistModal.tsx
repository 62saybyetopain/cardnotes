// @depends-on ../api.ts (api)
// @depends-on ../lib/media.ts (mediaUrl)
// @depends-on ../lib/p2p.ts (getCloudAuthMode, getGoogleAuthState, getSavedCloudCredential, uploadPcBackupToCloud)
// @depends-on ../types.ts (BoardCard, BoardSummary, CardDetail, Tag)
// @depends-on GAS 程式碼.gs::parseChecklistCard_（@days / @dates / @off / @time / @pause 與 - [ ] 語法契約須雙端一致）
// @depends-on ./Editor.tsx (匯出 hasChecklistTag、validateChecklistCard 供具 tg-checklist 標籤的卡片在一般編輯器顯示低調排程格式提示)
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { mediaUrl } from "../lib/media";
import {
  getCloudAuthMode,
  getGoogleAuthState,
  getSavedCloudCredential,
  uploadPcBackupToCloud,
} from "../lib/p2p";
import type { BoardCard, BoardSummary, CardDetail, Tag } from "../types";

const CHECKLIST_TAG_NAME = "tg-checklist";
const CHECKLIST_TAG_FACET = "方法／工具";
const CHECKLIST_BOARD_NAME = "檢核清單";
const MAX_ITEMS_PER_CARD = 50;

interface Props {
  boards: BoardSummary[];
  tags: Tag[];
  onClose(): void;
  onSelectBoard(id: string): void;
  onBoardsChanged(): void;
  onTagsChanged(): void;
  onOpenSync(): void;
  report(e: unknown, prefix?: string): void;
  info(text: string): void;
}

interface ChecklistFormState {
  title: string;
  days: string;
  dates: string;
  off: string;
  times: string;
  paused: boolean;
  itemsText: string;
  notes: string;
}

const EMPTY_FORM: ChecklistFormState = {
  title: "",
  days: "1-5",
  dates: "",
  off: "",
  times: "12:50",
  paused: false,
  itemsText: "",
  notes: "",
};

// ============================================================================
// 語法解析、驗證與序列化（純函式，與 GAS 程式碼.gs 保持一致契約）
// ============================================================================

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function normalizeExactDate(raw: string): string | null {
  const m = raw.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

function validateNumberExpression(expr: string, minVal: number, maxVal: number, allowAll: boolean): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return "內容為空";
  if (allowAll && trimmed.toLowerCase() === "all") return null;

  const tokens = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return "無法解析任何數字";

  for (const token of tokens) {
    if (/^\d+-\d+$/.test(token)) {
      const [start, end] = token.split("-").map(Number);
      if (start < minVal || end > maxVal || start > end) {
        return `區間 ${token} 超出有效範圍 ${minVal}-${maxVal}`;
      }
    } else if (/^\d+$/.test(token)) {
      const n = Number(token);
      if (n < minVal || n > maxVal) return `數值 ${n} 超出有效範圍 ${minVal}-${maxVal}`;
    } else {
      return `不合法的標記 "${token}"（請使用半形逗號與減號）`;
    }
  }
  return null;
}

function validateOffExpression(expr: string): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return "無法解析任何休假日";

  for (const token of tokens) {
    if (token.includes("~")) {
      const parts = token.split("~").map((s) => s.trim());
      if (parts.length !== 2) return `日期區間 "${token}" 須為 YYYY-MM-DD~YYYY-MM-DD`;
      const start = normalizeExactDate(parts[0]);
      const end = normalizeExactDate(parts[1]);
      if (!start || !end) return `日期區間 "${token}" 包含無效日曆日期`;
      if (start > end) return `日期區間 "${token}" 起始日不可晚於結束日`;
      continue;
    }
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(token)) {
      if (!normalizeExactDate(token)) return `日期 "${token}" 不是有效的日曆日期`;
      continue;
    }
    if (/^\d+-\d+$/.test(token)) {
      const [start, end] = token.split("-").map(Number);
      if (start < 1 || end > 31 || start > end) return `區間 "${token}" 超出有效範圍 1-31`;
      continue;
    }
    if (/^\d+$/.test(token)) {
      const n = Number(token);
      if (n < 1 || n > 31) return `數值 ${n} 超出有效範圍 1-31`;
      continue;
    }
    return `不合法的標記 "${token}"（支援 5、20-22、2026-12-25、2026-12-25~2026-12-28）`;
  }
  return null;
}

export interface ChecklistValidationResult {
  errors: string[];
  warnings: string[];
}

const SUSPECT_DIRECTIVE_RE = /^[@＠]\s*(days?|dates?|offs?|times?|paused?)(?:\b|\d)/i;
const VALID_DIRECTIVE_RE = /^@(days|dates|off|time|pause)\b/i;
const MALFORMED_CHECKBOX_RE = /^\s*(?:-\s*\[\s*[xX ]?\s*\]\s*\S|\*\s*\[\s*[xX ]?\s*\]\s*\S)/;

export function hasChecklistTag(tags: readonly Pick<Tag, "name">[] | undefined): boolean {
  return Boolean(tags?.some((t) => t.name.trim().toLowerCase() === CHECKLIST_TAG_NAME));
}

function hasEmptyComma(expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  return trimmed.split(",").some((part) => part.trim() === "");
}

function parseTimesExpression(expr: string): { times: string[]; error: string | null } {
  const trimmed = expr.trim();
  if (!trimmed) return { times: [], error: "請至少設定一個推播時間（例如 12:50 或 12:50, 22:00）" };
  const tokens = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return { times: [], error: "無法解析任何時間" };
  const times: string[] = [];
  for (const token of tokens) {
    const m = token.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return { times: [], error: `時間 "${token}" 須為半形 HH:mm 格式` };
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return { times: [], error: `時間 "${token}" 超出 00:00-23:59` };
    times.push(`${pad2(hh)}:${pad2(mm)}`);
  }
  return { times, error: null };
}

function scanNoteWarnings(rawLines: string[]): string[] {
  const warnings: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (VALID_DIRECTIVE_RE.test(trimmed)) {
      warnings.push(`備註第 ${i + 1} 行含排程指令，請移至上方對應欄位：「${trimmed.slice(0, 30)}」`);
      continue;
    }
    if (SUSPECT_DIRECTIVE_RE.test(trimmed)) {
      warnings.push(`備註第 ${i + 1} 行疑似排程指令拼錯或全形＠：「${trimmed.slice(0, 30)}」`);
      continue;
    }
    if (MALFORMED_CHECKBOX_RE.test(rawLine)) {
      warnings.push(`備註第 ${i + 1} 行疑似核取方塊漏空白（須為「- [ ] 項目」）：「${trimmed.slice(0, 30)}」`);
    }
  }
  return warnings;
}

export function validateChecklistCard(title: string, body: string): ChecklistValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!title.trim()) errors.push("請填入清單標題");

  const lines = String(body || "").split(/\r?\n/);
  let hasValidDays = false;
  let hasValidDates = false;
  let daysLineCount = 0;
  let datesLineCount = 0;
  let paused = false;
  let validTimeCount = 0;
  let itemCount = 0;
  const seenTimes = new Set<string>();
  const dupTimes = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^@days\b/i.test(trimmed)) {
      daysLineCount += 1;
      const value = trimmed.replace(/^@days\s*/i, "").trim();
      const err = validateNumberExpression(value, 1, 7, true);
      if (err) {
        errors.push(`@days 格式錯誤：${err}`);
      } else {
        hasValidDays = true;
        if (hasEmptyComma(value)) warnings.push("@days 含有多餘逗號");
      }
      continue;
    }

    if (/^@dates\b/i.test(trimmed)) {
      datesLineCount += 1;
      const value = trimmed.replace(/^@dates\s*/i, "").trim();
      const err = validateNumberExpression(value, 1, 31, false);
      if (err) {
        errors.push(`@dates 格式錯誤：${err}`);
      } else {
        hasValidDates = true;
        if (hasEmptyComma(value)) warnings.push("@dates 含有多餘逗號");
      }
      continue;
    }

    if (/^@off\b/i.test(trimmed)) {
      const value = trimmed.replace(/^@off\s*/i, "").trim();
      if (!value) {
        errors.push("@off 休假日格式錯誤：內容為空");
      } else {
        const err = validateOffExpression(value);
        if (err) errors.push(`@off 休假日格式錯誤：${err}`);
        else if (hasEmptyComma(value)) warnings.push("@off 含有多餘逗號");
      }
      continue;
    }

    if (/^@time\b/i.test(trimmed)) {
      const value = trimmed.replace(/^@time\s*/i, "").trim();
      const parsed = parseTimesExpression(value);
      if (parsed.error) {
        errors.push(`@time 格式錯誤：${parsed.error}`);
      } else {
        validTimeCount += parsed.times.length;
        if (hasEmptyComma(value)) warnings.push("@time 含有多餘逗號");
        for (const t of parsed.times) {
          if (seenTimes.has(t)) dupTimes.add(t);
          else seenTimes.add(t);
        }
      }
      continue;
    }

    if (/^@pause\b/i.test(trimmed)) {
      const value = trimmed.replace(/^@pause\s*/i, "").trim().toLowerCase();
      if (value === "true" || value === "1" || value === "yes") {
        paused = true;
      } else if (value === "false" || value === "0" || value === "no") {
        paused = false;
      } else {
        errors.push(`@pause 格式錯誤（"${value}"）：僅接受 true 或 false`);
      }
      continue;
    }

    const itemMatch = rawLine.match(/^\s*-\s+\[\s*[xX ]?\s*\]\s+(.+)$/);
    if (itemMatch) {
      if (itemMatch[1].trim()) itemCount += 1;
      continue;
    }

    if (SUSPECT_DIRECTIVE_RE.test(trimmed)) {
      warnings.push(`第 ${i + 1} 行疑似排程指令拼錯或全形＠：「${trimmed.slice(0, 30)}」`);
      continue;
    }
    if (MALFORMED_CHECKBOX_RE.test(rawLine)) {
      warnings.push(`第 ${i + 1} 行疑似核取方塊漏空白（須為「- [ ] 項目」）：「${trimmed.slice(0, 30)}」`);
    }
  }

  if (daysLineCount > 1) warnings.push("重複出現多行 @days，GAS 只會套用最後一行");
  if (datesLineCount > 1) warnings.push("重複出現多行 @dates，GAS 只會套用最後一行");
  if (dupTimes.size > 0) warnings.push(`@time 重複設定時間：${Array.from(dupTimes).join(", ")}`);

  if (!paused) {
    if (!hasValidDays && !hasValidDates) {
      errors.push("請至少填寫「每週推播日（@days）」或「每月固定日（@dates）」其中一項");
    }
    if (validTimeCount === 0) {
      errors.push("請填寫「推播時間（@time）」");
    }
    if (itemCount === 0) {
      errors.push("請至少填寫 1 個檢查項目（- [ ] 事項）");
    }
  }
  if (itemCount > MAX_ITEMS_PER_CARD) {
    errors.push(`檢查項目不可超過 ${MAX_ITEMS_PER_CARD} 項（目前 ${itemCount} 項）`);
  }

  return { errors, warnings };
}

function extractItemsFromText(itemsText: string): string[] {
  return itemsText
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^-\s+\[\s*[xX ]?\s*\]\s+/, "").trim())
    .filter(Boolean);
}

function validateForm(form: ChecklistFormState): ChecklistValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!form.title.trim()) errors.push("請填入清單標題");

  if (form.days.trim()) {
    const e = validateNumberExpression(form.days, 1, 7, true);
    if (e) errors.push(`@days 格式錯誤：${e}`);
    else if (hasEmptyComma(form.days)) warnings.push("@days 含有多餘逗號");
  }
  if (form.dates.trim()) {
    const e = validateNumberExpression(form.dates, 1, 31, false);
    if (e) errors.push(`@dates 格式錯誤：${e}`);
    else if (hasEmptyComma(form.dates)) warnings.push("@dates 含有多餘逗號");
  }
  if (form.off.trim()) {
    const e = validateOffExpression(form.off);
    if (e) errors.push(`@off 休假日格式錯誤：${e}`);
    else if (hasEmptyComma(form.off)) warnings.push("@off 含有多餘逗號");
  }
  if (form.times.trim()) {
    const parsed = parseTimesExpression(form.times);
    if (parsed.error) {
      errors.push(`@time 格式錯誤：${parsed.error}`);
    } else {
      if (hasEmptyComma(form.times)) warnings.push("@time 含有多餘逗號");
      const seen = new Set<string>();
      const dups = new Set<string>();
      for (const t of parsed.times) {
        if (seen.has(t)) dups.add(t);
        else seen.add(t);
      }
      if (dups.size > 0) warnings.push(`@time 重複設定時間：${Array.from(dups).join(", ")}`);
    }
  }

  if (form.notes.trim()) {
    warnings.push(...scanNoteWarnings(form.notes.split(/\r?\n/)));
  }

  const items = extractItemsFromText(form.itemsText);
  if (!form.paused) {
    if (!form.days.trim() && !form.dates.trim()) {
      errors.push("請至少填寫「每週推播日（@days）」或「每月固定日（@dates）」其中一項");
    }
    if (!form.times.trim()) {
      errors.push("請填寫「推播時間（@time）」");
    }
    if (items.length === 0) {
      errors.push("請至少填寫 1 個檢查項目");
    }
  }
  if (items.length > MAX_ITEMS_PER_CARD) {
    errors.push(`檢查項目不可超過 ${MAX_ITEMS_PER_CARD} 項（目前 ${items.length} 項）`);
  }
  return { errors, warnings };
}

function parseCardToForm(card: CardDetail): ChecklistFormState {
  const lines = (card.body || "").split(/\r?\n/);
  let days = "";
  let dates = "";
  const offParts: string[] = [];
  const timeParts: string[] = [];
  let paused = false;
  const items: string[] = [];
  const notes: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^@days\b/i.test(trimmed)) {
      days = trimmed.replace(/^@days\s*/i, "").trim();
      continue;
    }
    if (/^@dates\b/i.test(trimmed)) {
      dates = trimmed.replace(/^@dates\s*/i, "").trim();
      continue;
    }
    if (/^@off\b/i.test(trimmed)) {
      const val = trimmed.replace(/^@off\s*/i, "").trim();
      if (val) offParts.push(val);
      continue;
    }
    if (/^@time\b/i.test(trimmed)) {
      const val = trimmed.replace(/^@time\s*/i, "").trim();
      if (val) timeParts.push(val);
      continue;
    }
    if (/^@pause\b/i.test(trimmed)) {
      const val = trimmed.replace(/^@pause\s*/i, "").trim().toLowerCase();
      paused = val === "true" || val === "1" || val === "yes";
      continue;
    }
    const itemMatch = rawLine.match(/^\s*-\s+\[\s*[xX ]?\s*\]\s+(.+)$/);
    if (itemMatch) {
      const text = itemMatch[1].trim();
      if (text) items.push(text);
      continue;
    }
    // 保留非指令且非勾選框的文字行，避免編輯時靜默遺失原有備註
    notes.push(rawLine);
  }

  return {
    title: card.title || "",
    days,
    dates,
    off: offParts.join(", "),
    times: timeParts.join(", "),
    paused,
    itemsText: items.join("\n"),
    notes: notes.join("\n"),
  };
}

function serializeFormToBody(form: ChecklistFormState): string {
  const headerLines: string[] = [];
  if (form.paused) headerLines.push("@pause true");
  if (form.days.trim()) headerLines.push(`@days ${form.days.trim()}`);
  if (form.dates.trim()) headerLines.push(`@dates ${form.dates.trim()}`);
  if (form.off.trim()) headerLines.push(`@off ${form.off.trim()}`);
  if (form.times.trim()) headerLines.push(`@time ${form.times.trim()}`);

  const blocks: string[] = [];
  if (headerLines.length > 0) blocks.push(headerLines.join("\n"));

  const notesTrimmed = form.notes
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l, idx, arr) => l.trim() !== "" || (idx > 0 && idx < arr.length - 1))
    .join("\n")
    .trim();
  if (notesTrimmed) blocks.push(notesTrimmed);

  const items = extractItemsFromText(form.itemsText);
  if (items.length > 0) {
    blocks.push(items.map((it) => `- [ ] ${it}`).join("\n"));
  }

  return blocks.join("\n\n") + "\n";
}

function isSameForm(a: ChecklistFormState, b: ChecklistFormState): boolean {
  return (
    a.title === b.title &&
    a.days === b.days &&
    a.dates === b.dates &&
    a.off === b.off &&
    a.times === b.times &&
    a.paused === b.paused &&
    a.itemsText === b.itemsText &&
    a.notes === b.notes
  );
}

// 在白板上以 3 欄網格尋找第一個不與既有卡片重疊的擺放位置
function computeNextBoardPosition(existingCards: BoardCard[]): { x: number; y: number } {
  const START_X = 80;
  const START_Y = 80;
  const STEP_X = 340;
  const STEP_Y = 280;
  const COLS = 3;
  const NEW_W = 280;
  const NEW_H = 220;

  for (let slot = 0; slot < existingCards.length + 12; slot++) {
    const cx = START_X + (slot % COLS) * STEP_X;
    const cy = START_Y + Math.floor(slot / COLS) * STEP_Y;
    const collides = existingCards.some((c) => {
      const cw = c.w ?? 280;
      const ch = c.h ?? 220;
      return cx < c.x + cw + 20 && cx + NEW_W + 20 > c.x && cy < c.y + ch + 20 && cy + NEW_H + 20 > c.y;
    });
    if (!collides) return { x: cx, y: cy };
  }

  const maxY = existingCards.reduce((m, c) => Math.max(m, c.y + (c.h ?? 220)), START_Y);
  return { x: START_X, y: Math.round(maxY + 60) };
}

// ============================================================================
// 主視窗元件
// ============================================================================

export function ChecklistModal({
  boards,
  tags,
  onClose,
  onSelectBoard,
  onBoardsChanged,
  onTagsChanged,
  onOpenSync,
  report,
  info,
}: Props) {
  const [cards, setCards] = useState<CardDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [mediaProgress, setMediaProgress] = useState<{ done: number; total: number } | null>(null);
  const [mode, setMode] = useState<"edit" | "create">("edit");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<ChecklistFormState>(EMPTY_FORM);
  const [baselineForm, setBaselineForm] = useState<ChecklistFormState>(EMPTY_FORM);

  const checklistTag = useMemo(
    () => tags.find((t) => t.name.trim().toLowerCase() === CHECKLIST_TAG_NAME) ?? null,
    [tags],
  );
  const targetBoard = useMemo(
    () => boards.find((b) => !b.question && b.name.trim() === CHECKLIST_BOARD_NAME) ?? null,
    [boards],
  );

  const isDirty = useMemo(() => !isSameForm(form, baselineForm), [form, baselineForm]);
  const validation = useMemo(() => validateForm(form), [form]);
  const validationErrors = validation.errors;
  const validationWarnings = validation.warnings;

  const authMode = getCloudAuthMode();
  const cloudReady =
    authMode === "oauth" ? getGoogleAuthState().signedIn : getSavedCloudCredential().trim() !== "";

  const loadChecklistCards = useCallback(
    async (preferSelectId?: string | null) => {
      setLoading(true);
      try {
        // 重新從目前 tags 確認標籤 ID（避免新建標籤後尚未反映於閉包）
        const latestTags = (await api.listTags()).tags;
        const tag = latestTags.find((t) => t.name.trim().toLowerCase() === CHECKLIST_TAG_NAME) ?? null;
        if (!tag) {
          setCards([]);
          setSelectedId(null);
          setMode("create");
          setForm(EMPTY_FORM);
          setBaselineForm(EMPTY_FORM);
          return;
        }
        const listRes = await api.listCards({ tag_id: tag.id, limit: 200 });
        const details = await Promise.all(listRes.items.map((item) => api.getCard(item.id)));
        details.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
        setCards(details);

        const targetCard =
          (preferSelectId ? details.find((c) => c.id === preferSelectId) : null) ?? details[0] ?? null;
        if (targetCard) {
          const nextForm = parseCardToForm(targetCard);
          setMode("edit");
          setSelectedId(targetCard.id);
          setForm(nextForm);
          setBaselineForm(nextForm);
        } else {
          setMode("create");
          setSelectedId(null);
          setForm(EMPTY_FORM);
          setBaselineForm(EMPTY_FORM);
        }
      } catch (e) {
        report(e, "載入檢核清單失敗");
      } finally {
        setLoading(false);
      }
    },
    [report],
  );

  useEffect(() => {
    void loadChecklistCards();
  }, [loadChecklistCards]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving && !uploading) {
        if (!isDirty || window.confirm("尚有未儲存的修改，確定要關閉視窗嗎？")) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isDirty, onClose, saving, uploading]);

  const confirmDiscardIfDirty = (): boolean => {
    if (!isDirty) return true;
    return window.confirm("目前清單尚有未儲存的修改，確定要放棄變更並切換嗎？");
  };

  const handleSelectCard = (card: CardDetail) => {
    if (mode === "edit" && selectedId === card.id) return;
    if (!confirmDiscardIfDirty()) return;
    const nextForm = parseCardToForm(card);
    setMode("edit");
    setSelectedId(card.id);
    setForm(nextForm);
    setBaselineForm(nextForm);
  };

  const handleStartCreate = () => {
    if (mode === "create") return;
    if (!confirmDiscardIfDirty()) return;
    setMode("create");
    setSelectedId(null);
    setForm(EMPTY_FORM);
    setBaselineForm(EMPTY_FORM);
  };

  const handleSave = async () => {
    const { errors: errs } = validateForm(form);
    if (errs.length > 0) {
      report(new Error(errs.join("；")), "清單語法有誤，尚未儲存");
      return;
    }

    const title = form.title.trim();
    const body = serializeFormToBody(form);
    setSaving(true);
    try {
      if (mode === "edit") {
        const current = cards.find((c) => c.id === selectedId);
        if (!current) {
          throw new Error("找不到欲編輯的卡片，請重新整理清單");
        }
        const updated = await api.patchCard(current.id, { title, body }, current.updated_at);
        onBoardsChanged();
        onTagsChanged();
        info(`已更新清單「${updated.title}」，別忘了按「上傳雲端備份」同步給 Telegram 排程`);
        await loadChecklistCards(updated.id);
      } else {
        // 新建前先驗證目標白板存在，避免建立出孤兒空卡
        const allBoards = (await api.listBoards()).boards;
        const board = allBoards.find((b) => !b.question && b.name.trim() === CHECKLIST_BOARD_NAME);
        if (!board) {
          throw new Error(`找不到名為「${CHECKLIST_BOARD_NAME}」的白板，請先確認白板名稱`);
        }

        let tag = checklistTag;
        if (!tag) {
          const latestTags = (await api.listTags()).tags;
          tag = latestTags.find((t) => t.name.trim().toLowerCase() === CHECKLIST_TAG_NAME) ?? null;
        }
        if (!tag) {
          tag = await api.createTag(CHECKLIST_TAG_NAME, "concept", null, { facet: CHECKLIST_TAG_FACET });
        }

        const created = await api.createCard([tag.id]);
        const updated = await api.patchCard(created.id, { title, body }, created.updated_at);
        const boardData = await api.getBoard(board.id);
        const pos = computeNextBoardPosition(boardData.cards);
        await api.addToBoard(board.id, updated.id, pos.x, pos.y);

        onTagsChanged();
        onBoardsChanged();
        info(`已建立清單「${updated.title}」並放入「${CHECKLIST_BOARD_NAME}」白板，請按「上傳雲端備份」同步`);
        await loadChecklistCards(updated.id);
      }
    } catch (e) {
      report(e, mode === "create" ? "建立清單失敗" : "儲存清單失敗");
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveChecklistTag = async (card: CardDetail) => {
    const tag = card.tags.find((t) => t.name.trim().toLowerCase() === CHECKLIST_TAG_NAME) ?? checklistTag;
    if (!tag) {
      report(new Error(`找不到標籤「${CHECKLIST_TAG_NAME}」`), "移除清單失敗");
      return;
    }
    if (
      !window.confirm(
        `確定要將「${card.title || "（無標題）"}」從檢核清單移除嗎？\n` +
          `・只會移除「${CHECKLIST_TAG_NAME}」標籤，停止 Telegram 定時推播\n` +
          `・卡片本身與白板擺放都會完整保留`,
      )
    ) {
      return;
    }

    setSaving(true);
    try {
      await api.unassignTag(card.id, tag.id);
      onTagsChanged();
      info(`已將「${card.title || "（無標題）"}」移出檢核清單（卡片本體已保留），請按「上傳雲端備份」同步`);
      const nextPreferred = selectedId === card.id ? null : selectedId;
      await loadChecklistCards(nextPreferred);
    } catch (e) {
      report(e, "移除清單標籤失敗");
    } finally {
      setSaving(false);
    }
  };

  const handleUploadToCloud = async () => {
    if (isDirty) {
      report(new Error("目前表單尚有未儲存的修改，請先點擊「儲存」再上傳雲端備份"), "尚未儲存");
      return;
    }
    const brokenCards = cards.filter((c) => validateChecklistCard(c.title, c.body).errors.length > 0);
    if (
      brokenCards.length > 0 &&
      !window.confirm(
        `以下 ${brokenCards.length} 張檢核清單有語法錯誤，上傳後 GAS 排程將跳過：\n` +
          brokenCards.map((c) => `・${c.title || "（無標題）"}`).join("\n") +
          "\n\n仍要繼續上傳雲端備份嗎？",
      )
    ) {
      return;
    }
    const modeNow = getCloudAuthMode();
    if (modeNow === "oauth") {
      if (!getGoogleAuthState().signedIn) {
        report(new Error("Google 帳號尚未登入或授權已過期，請點「連線設定」重新登入"), "上傳雲端備份");
        return;
      }
    } else if (!getSavedCloudCredential().trim()) {
      report(new Error("尚未設定 Google Drive 雲端金鑰，請點「連線設定」填入"), "上傳雲端備份");
      return;
    }

    setUploading(true);
    try {
      const pcData = await api.syncExport();
      const loadBlob = async (id: string): Promise<Blob | null> => {
        const res = await fetch(mediaUrl(id));
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`讀取電腦端圖片 ${id} 失敗 (${res.status})`);
        return await res.blob();
      };
      const cred = modeNow === "oauth" ? undefined : getSavedCloudCredential().trim();
      const rep = await uploadPcBackupToCloud(pcData, cred, loadBlob, (done, total) =>
        setMediaProgress({ done, total }),
      );
      const imgNote = rep.total > 0 ? `、${rep.total} 張圖片（新上傳 ${rep.uploaded} 張）` : "";
      info(`☁️ 已上傳最新電腦端備份（${pcData.cards.length} 張卡片${imgNote}）至 Google Drive，Telegram 下次巡檢即套用`);
      if (rep.missing.length > 0) {
        report(new Error(`有 ${rep.missing.length} 張圖片在本機找不到檔案，未上傳`), "圖片備份不完整");
      }
    } catch (e) {
      report(e, "上傳雲端備份失敗");
    } finally {
      setMediaProgress(null);
      setUploading(false);
    }
  };

  const handleRequestClose = () => {
    if (saving || uploading) return;
    if (!isDirty || window.confirm("尚有未儲存的修改，確定要關閉視窗嗎？")) {
      onClose();
    }
  };

  const selectedCard = mode === "edit" ? cards.find((c) => c.id === selectedId) ?? null : null;
  const selectedRawErrors = useMemo(
    () => (selectedCard ? validateChecklistCard(selectedCard.title, selectedCard.body).errors : []),
    [selectedCard],
  );
  const rawHasUnshownErrors =
    mode === "edit" && selectedRawErrors.length > 0 && validationErrors.length === 0;

  return (
    <div className="modal" role="dialog" aria-label="Telegram 檢核清單管理">
      <div
        className="modal-card"
        style={{
          width: "min(900px, 94vw)",
          maxWidth: "94vw",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {/* 頂部列：標題、跳轉白板、雲端上傳 */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            borderBottom: "1px solid var(--line, #334155)",
            paddingBottom: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h4 style={{ margin: 0 }}>Telegram 檢核清單</h4>
            <span className="facet-badge">#{CHECKLIST_TAG_NAME}</span>
            {targetBoard ? (
              <button
                type="button"
                style={{ fontSize: 12, padding: "2px 8px" }}
                onClick={() => {
                  if (!confirmDiscardIfDirty()) return;
                  onSelectBoard(targetBoard.id);
                  onClose();
                }}
                title={`切換至「${CHECKLIST_BOARD_NAME}」白板`}
              >
                開啟「{CHECKLIST_BOARD_NAME}」白板
              </button>
            ) : (
              <span className="facet-badge sync-badge amber">找不到「{CHECKLIST_BOARD_NAME}」白板</span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="primary"
              disabled={uploading || saving}
              onClick={() => void handleUploadToCloud()}
              title="將最新卡片與排程備份至 Google Drive（cardboard-pc-backup.json），供 GAS 讀取"
            >
              {uploading
                ? mediaProgress
                  ? `☁️ 上傳圖片 ${mediaProgress.done}/${mediaProgress.total}…`
                  : "☁️ 上傳中…"
                : "☁️ 上傳雲端備份"}
            </button>
            {!cloudReady && (
              <button
                type="button"
                style={{ fontSize: 12 }}
                disabled={uploading || saving}
                onClick={() => {
                  if (!confirmDiscardIfDirty()) return;
                  onOpenSync();
                }}
              >
                ⚙️ 連線設定
              </button>
            )}
            <button type="button" className="icon-btn" onClick={handleRequestClose} aria-label="關閉視窗">
              ✕
            </button>
          </div>
        </div>

        {/* 主體雙欄：左側清單列表、右側排程／休假／項目編輯器 */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(210px, 260px) minmax(0, 1fr)",
            gap: 12,
            minHeight: 0,
            flex: 1,
            overflow: "hidden",
          }}
        >
          {/* 左欄：所有清單 */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              borderRight: "1px solid var(--line, #334155)",
              paddingRight: 10,
              minHeight: 0,
            }}
          >
            <button
              type="button"
              className={mode === "create" ? "primary" : ""}
              disabled={saving}
              onClick={handleStartCreate}
            >
              ＋ 新增檢核清單
            </button>

            <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
              {loading ? (
                <div className="muted" style={{ fontSize: 12, padding: 6 }}>
                  載入清單中…
                </div>
              ) : cards.length === 0 ? (
                <div className="muted" style={{ fontSize: 12, padding: 6 }}>
                  目前沒有掛上 <code>{CHECKLIST_TAG_NAME}</code> 標籤的清單卡片。
                </div>
              ) : (
                cards.map((card) => {
                  const parsed = parseCardToForm(card);
                  const check = validateChecklistCard(card.title, card.body);
                  const itemCount = extractItemsFromText(parsed.itemsText).length;
                  const active = mode === "edit" && selectedId === card.id;
                  return (
                    <div
                      key={card.id}
                      style={{
                        border: `1px solid ${active ? "var(--accent, #60a5fa)" : "var(--line, #334155)"}`,
                        borderRadius: 6,
                        padding: "7px 8px",
                        background: active ? "var(--row-hover, rgba(59,130,246,0.14))" : "transparent",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                      onClick={() => handleSelectCard(card)}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                        <strong
                          style={{
                            fontSize: 13,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            flex: 1,
                          }}
                          title={card.title || "（無標題）"}
                        >
                          {card.title || "（無標題）"}
                        </strong>
                        <button
                          type="button"
                          style={{ fontSize: 11, padding: "1px 5px", flexShrink: 0 }}
                          disabled={saving}
                          title="移出檢核清單（只移除標籤，保留卡片）"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveChecklistTag(card);
                          }}
                        >
                          移除
                        </button>
                      </div>
                      <div
                        className="muted"
                        style={{ fontSize: 11, display: "flex", gap: 6, flexWrap: "wrap" }}
                      >
                        {parsed.paused && <span className="facet-badge sync-badge amber">已暫停</span>}
                        {check.errors.length > 0 && (
                          <span className="facet-badge sync-badge amber">語法異常</span>
                        )}
                        {check.errors.length === 0 && check.warnings.length > 0 && (
                          <span className="facet-badge">格式提醒</span>
                        )}
                        <span>{parsed.times || "未設時間"}</span>
                        <span>· {itemCount} 項</span>
                      </div>
                      {parsed.off && (
                        <div className="muted" style={{ fontSize: 11, wordBreak: "break-all" }}>
                          休假：{parsed.off}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 右欄：建立／編輯表單 */}
          <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingRight: 4 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <strong style={{ fontSize: 14 }}>
                {mode === "create"
                  ? `新增清單（儲存後自動加入「${CHECKLIST_BOARD_NAME}」白板）`
                  : `編輯清單：${selectedCard?.title || "（無標題）"}`}
              </strong>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={form.paused}
                  onChange={(e) => setForm((prev) => ({ ...prev, paused: e.target.checked }))}
                />
                <span>暫停推播（@pause true）</span>
              </label>
            </div>

            <label className="field-row" style={{ margin: 0 }}>
              <span className="muted">清單標題（Telegram 推播第一行）</span>
              <input
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="例如：上班前檢查／下班清帳檢查"
              />
            </label>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label className="field-row" style={{ margin: 0 }}>
                <span className="muted">每週推播日（@days，1=週一～7=週日）</span>
                <input
                  value={form.days}
                  onChange={(e) => setForm((prev) => ({ ...prev, days: e.target.value }))}
                  placeholder="例：1-5 或 1,3,5,6 或 all"
                />
              </label>
              <label className="field-row" style={{ margin: 0 }}>
                <span className="muted">每月固定日（@dates，1～31，選填）</span>
                <input
                  value={form.dates}
                  onChange={(e) => setForm((prev) => ({ ...prev, dates: e.target.value }))}
                  placeholder="例：1, 15 或 25-28"
                />
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label className="field-row" style={{ margin: 0 }}>
                <span className="muted">推播時間（@time，24 小時制 HH:mm）</span>
                <input
                  value={form.times}
                  onChange={(e) => setForm((prev) => ({ ...prev, times: e.target.value }))}
                  placeholder="例：12:50 或 12:50, 22:00"
                />
              </label>
              <label className="field-row" style={{ margin: 0 }}>
                <span className="muted">休假日排除（@off，選填，兩者並存）</span>
                <input
                  value={form.off}
                  onChange={(e) => setForm((prev) => ({ ...prev, off: e.target.value }))}
                  placeholder="例：5, 20-22, 2026-12-25, 2027-01-01~2027-01-03"
                />
              </label>
            </div>

            <div className="muted" style={{ fontSize: 11, marginTop: -4 }}>
              @off 語法說明：半形逗號分隔；單月幾號寫 <code>5</code> 或 <code>20-22</code>；精準單日寫{" "}
              <code>2026-12-25</code>；連續特休／連假用波浪號 <code>2026-12-25~2026-12-28</code>。
            </div>

            <label className="field-row" style={{ margin: 0 }}>
              <span className="muted">檢查項目（一行一項，存檔時自動轉成 - [ ] 語法，上限 {MAX_ITEMS_PER_CARD} 項）</span>
              <textarea
                rows={7}
                value={form.itemsText}
                onChange={(e) => setForm((prev) => ({ ...prev, itemsText: e.target.value }))}
                placeholder={"104、HandyCloud上班打卡\n信用卡機已清帳\n現金總額正確"}
                style={{ fontFamily: "inherit", resize: "vertical" }}
              />
            </label>

            <label className="field-row" style={{ margin: 0 }}>
              <span className="muted">備註文字（選填，保留於卡片內文但不會變成 Telegram 按鈕）</span>
              <textarea
                rows={2}
                value={form.notes}
                onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                placeholder="可留空"
                style={{ fontFamily: "inherit", resize: "vertical" }}
              />
            </label>

            {validationErrors.length > 0 && (
              <div
                style={{
                  border: "1px solid var(--warn, #d97706)",
                  borderRadius: 6,
                  padding: "6px 10px",
                  fontSize: 12,
                  color: "var(--warn, #f59e0b)",
                }}
              >
                {validationErrors.map((err, i) => (
                  <div
                    key={i}
                  >
                    • {err}
                  </div>
                ))}
              </div>
            )}

            {rawHasUnshownErrors && (
              <div
                style={{
                  border: "1px solid var(--warn, #d97706)",
                  borderRadius: 6,
                  padding: "6px 10px",
                  fontSize: 12,
                  color: "var(--warn, #f59e0b)",
                }}
              >
                <div>原始卡片內文含以下語法異常（點擊「儲存修改」將自動正規化清理）：</div>
                {selectedRawErrors.map((err, i) => (
                  <div
                    key={i}
                  >
                    • {err}
                  </div>
                ))}
              </div>
            )}

            {validationWarnings.length > 0 && (
              <div
                className="muted"
                style={{
                  padding: "2px 6px",
                  fontSize: 11.5,
                  lineHeight: 1.5,
                }}
              >
                {validationWarnings.map((warn, i) => (
                  <div
                    key={i}
                  >
                    提醒：{warn}
                  </div>
                ))}
              </div>
            )}

            <div
              className="modal-actions"
              style={{ marginTop: "auto", paddingTop: 4 }}
            >
              {isDirty && (
                <span
                  className="muted"
                  style={{ fontSize: 12, marginRight: "auto" }}
                >
                  尚有未儲存的修改（儲存後請再點右上角「上傳雲端備份」）
                </span>
              )}
              <button
                type="button"
                onClick={handleRequestClose}
                disabled={saving || uploading}
              >
                關閉
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  saving ||
                  uploading ||
                  validationErrors.length > 0 ||
                  (mode === "edit" && !isDirty && !rawHasUnshownErrors)
                }
                onClick={() => void handleSave()}
              >
                {saving
                  ? "儲存中…"
                  : mode === "create"
                    ? `建立清單並放入「${CHECKLIST_BOARD_NAME}」`
                    : "儲存修改"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}