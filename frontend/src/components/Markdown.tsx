// @depends-on ../api.ts (api, ApiError)
// @depends-on ../lib/media.ts (youtubeIdFromUrl：img 處理器遇到 ![](YouTube網址)、或 p 處理器遇到「整段只有一個 YouTube 網址」時，渲染為點擊播放的 YouTubeEmbed；這兩處是「外部網址不載入」規則僅有的例外)
// @depends-on ../lib/markdown.ts (HIGHLIGHT_COLOR_OPTIONS, cardIdFromHref, resolveLineInContext, type HighlightColor)
// @depends-on ../lib/liveMarkdown.ts (編輯中的即時渲染重寫了 ++／== 開合判定、顏色別名與圍欄判定；修改這裡的規則要同步改那邊)
// @depends-on ./Editor.tsx (fencedRanges／splitBodySegments：parseCollapsibleDoc 重寫了圍欄判定與巢狀深度配對，預覽與編輯的章節邊界必須一致；改其一要同步另一邊。只是規則同步標記，不可 import Editor)
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import { createPortal } from "react-dom";
import { api, ApiError } from "../api";
import {
  HIGHLIGHT_COLOR_OPTIONS,
  cardIdFromHref,
  resolveLineInContext,
  type HighlightColor,
} from "../lib/markdown";
import { mediaIdFromSrc, mediaUrl, urlTransform, youtubeIdFromUrl } from "../lib/media";
import { openLocalMedia, type OpenedMedia } from "../lib/mediaSource";
import { getPreferredDriverType } from "../lib/storage";
import type { MediaInfo } from "../types";

const infoCache = new Map<string, Promise<MediaInfo>>();
const mediaWidthCache = new Map<string, string>();
function getInfo(id: string): Promise<MediaInfo> {
  let p = infoCache.get(id);
  if (!p) {
    p = api.mediaInfo(id);
    infoCache.set(id, p);
    p.catch(() => infoCache.delete(id)); // 失敗不快取，之後補上檔案就能恢復
  }
  return p;
}

type State =
  | { status: "loading" }
  | { status: "ok"; info: MediaInfo; src: string }
  | { status: "missing" }
  | { status: "unavailable"; reason: string };

// 電腦版沿用後端網址（行為不變）；iPad／網頁版讀本機 IndexedDB，沒有才從 Drive 下載。null＝確定遺失
async function openMedia(id: string): Promise<OpenedMedia | null> {
  if (getPreferredDriverType() === "dexie") return openLocalMedia(id);
  return getInfo(id).then(
    (info) => ({ info, src: mediaUrl(id), revoke: () => {} }),
    () => null,
  );
}

export function MediaEmbed({
  id,
  explicitWidth,
  onChangeWidth,
  onRemove,
}: {
  id: string;
  explicitWidth?: string;
  onChangeWidth?: (width: string) => void;
  onRemove?: () => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [userWidth, setUserWidth] = useState<string | null>(
    () => explicitWidth || mediaWidthCache.get(id) || null,
  );
  const [zoomed, setZoomed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoomed(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomed]);

  useEffect(() => {
    if (explicitWidth) {
      mediaWidthCache.set(id, explicitWidth);
      setUserWidth(explicitWidth);
    }
  }, [explicitWidth, id]);

  const changeWidth = (w: string) => {
    mediaWidthCache.set(id, w);
    setUserWidth(w);
    onChangeWidth?.(w);
  };

  useEffect(() => {
    let alive = true;
    let revoke: (() => void) | null = null;
    setState({ status: "loading" });
    openMedia(id).then(
      (m) => {
        if (!alive) {
          m?.revoke();
          return;
        }
        if (!m) {
          setState({ status: "missing" });
          return;
        }
        revoke = m.revoke;
        setState({ status: "ok", info: m.info, src: m.src });
      },
      (e) => {
        console.error(`圖片 ${id} 載入失敗`, e);
        if (alive) setState({ status: "unavailable", reason: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
      revoke?.();
    };
  }, [id, attempt]);

  if (state.status === "loading") return <span className="media-loading">載入中…</span>;
  if (state.status === "unavailable")
    return (
      <span
        className="media-missing"
        role="button"
        tabIndex={0}
        aria-label="圖片尚未下載，點擊重試"
        style={{ cursor: "pointer" }}
        onClick={(e) => {
          e.stopPropagation();
          setAttempt((n) => n + 1);
        }}
      >
        圖片尚未下載（點擊重試）：{state.reason.slice(0, 80)}
      </span>
    );
  if (state.status === "missing")
    return (
      <span className="media-missing" role="img" aria-label="圖片遺失">
        圖片遺失：{id.slice(0, 8)}
      </span>
    );
  const onError = () => {
    infoCache.delete(id);
    setState({ status: "missing" });
  };
  if (state.info.kind === "video")
    return (
      <video
        className="nodrag nowheel"
        style={{ width: userWidth ?? "100%", maxWidth: "100%", borderRadius: 4 }}
        src={state.src}
        controls
        preload="metadata"
        onError={onError}
      />
    );

  return (
    <span
      className="media-embed-wrap"
      style={
        userWidth
          ? { display: "block", width: userWidth, maxWidth: "100%" }
          : { display: "inline-block", maxWidth: "100%" }
      }
    >
      <img
        ref={(el) => {
          if (!el) return;
          el.style.setProperty("width", "100%", "important");
          el.style.setProperty("max-width", "100%", "important");
          el.style.setProperty("max-height", "none", "important");
          el.style.setProperty("height", "auto", "important");
          el.style.setProperty("object-fit", "unset", "important");
          el.style.setProperty("margin", "0", "important");
        }}
        src={state.src}
        alt=""
        loading="lazy"
        onError={onError}
        style={{
          width: "100%",
          maxWidth: "100%",
          maxHeight: "none",
          height: "auto",
          objectFit: "unset",
          margin: 0,
          borderRadius: 4,
          display: "block",
        }}
      />
      <span
        className="media-size-bar nodrag nowheel"
        style={{ display: "inline-flex", gap: 4, marginTop: 3 }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          style={{
            fontSize: 10,
            padding: "1px 5px",
            opacity: userWidth === "33%" ? 1 : 0.7,
            fontWeight: userWidth === "33%" ? 600 : 400,
            cursor: "pointer",
          }}
          onClick={() => changeWidth("33%")}
        >
          小
        </button>
        <button
          type="button"
          style={{
            fontSize: 10,
            padding: "1px 5px",
            opacity: userWidth === "60%" ? 1 : 0.7,
            fontWeight: userWidth === "60%" ? 600 : 400,
            cursor: "pointer",
          }}
          onClick={() => changeWidth("60%")}
        >
          中
        </button>
        <button
          type="button"
          style={{
            fontSize: 10,
            padding: "1px 5px",
            opacity: userWidth === "100%" ? 1 : 0.7,
            fontWeight: userWidth === "100%" ? 600 : 400,
            cursor: "pointer",
          }}
          onClick={() => changeWidth("100%")}
        >
          滿版
        </button>
        <button
          type="button"
          style={{ fontSize: 10, padding: "1px 5px", opacity: 0.7, cursor: "pointer" }}
          onClick={() => setZoomed(true)}
        >
          🔍 放大
        </button>
        {onRemove && (
          <button
            type="button"
            style={{ fontSize: 10, padding: "1px 5px", opacity: 0.85, color: "#f87171", cursor: "pointer" }}
            onClick={onRemove}
            title="從卡片內文移除此圖片"
          >
            🗑️ 移除
          </button>
        )}
      </span>
      {zoomed &&
        createPortal(
          <div
            className="nodrag nowheel"
            onClick={(e) => {
              e.stopPropagation();
              setZoomed(false);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 10000,
              background: "rgba(0, 0, 0, 0.88)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "zoom-out",
            }}
          >
            <img
              src={state.src}
              alt=""
              style={{ width: "96vw", height: "96vh", objectFit: "contain" }}
            />
          </div>,
          document.body,
        )}
    </span>
  );
}

// ---- YouTube 嵌入：預設只顯示縮圖，點擊後才建立 iframe（不點就不連 youtube-nocookie.com）----
function YouTubeEmbed({ id, title }: { id: string; title: string }) {
  const [playing, setPlaying] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  return (
    <span
      className="yt-embed nodrag nowheel"
      style={{ display: "block", width: "100%", maxWidth: 560, margin: "6px 0" }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span
        style={{
          display: "block",
          position: "relative",
          width: "100%",
          aspectRatio: "16 / 9",
          background: "#000",
          borderRadius: 6,
          overflow: "hidden",
        }}
      >
        {playing ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`}
            title={title || "YouTube 影片"}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0 }}
          />
        ) : (
          <button
            type="button"
            aria-label={title ? `播放影片：${title}` : "播放 YouTube 影片"}
            onClick={() => setPlaying(true)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              padding: 0,
              border: 0,
              background: "transparent",
              cursor: "pointer",
            }}
          >
            {!thumbFailed && (
              <img
                ref={(el) => {
                  if (!el) return;
                  el.style.setProperty("width", "100%", "important");
                  el.style.setProperty("height", "100%", "important");
                  el.style.setProperty("max-width", "none", "important");
                  el.style.setProperty("max-height", "none", "important");
                  el.style.setProperty("object-fit", "cover", "important");
                  el.style.setProperty("margin", "0", "important");
                }}
                src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`}
                alt=""
                loading="lazy"
                onError={() => setThumbFailed(true)}
                style={{ position: "absolute", inset: 0, display: "block" }}
              />
            )}
            <span
              style={{
                position: "absolute",
                left: "50%",
                top: "50%",
                transform: "translate(-50%, -50%)",
                width: 56,
                height: 40,
                borderRadius: 10,
                background: "rgba(220, 38, 38, 0.92)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 20,
              }}
            >
              ▶
            </span>
          </button>
        )}
      </span>
      <a
        href={`https://www.youtube.com/watch?v=${id}`}
        target="_blank"
        rel="noreferrer noopener"
        style={{ fontSize: 11 }}
      >
        在 YouTube 開啟{title ? `：${title}` : ""}
      </a>
    </span>
  );
}

// ---- 卡片引用（@ 引用）狀態快取、開啟卡片通道與改名／刪除即時通知 ---- ----
export type CardRefResolution =
  | { status: "ok"; title: string }
  | { status: "deleted" }
  | { status: "fallback" };

const cardRefCache = new Map<string, Promise<CardRefResolution>>();
const cardRefListeners = new Map<string, Set<(res: CardRefResolution) => void>>();

function isNotFoundError(e: unknown): boolean {
  if (e instanceof ApiError) {
    return e.status === 404 || e.code === "NOT_FOUND";
  }
  if (e && typeof e === "object") {
    const rec = e as { code?: unknown; status?: unknown };
    return rec.code === "NOT_FOUND" || rec.status === 404;
  }
  return false;
}

function resolveCardTitle(id: string): Promise<CardRefResolution> {
  let p = cardRefCache.get(id);
  if (!p) {
    p = api.cardTitle(id).then(
      (r): CardRefResolution => ({ status: "ok", title: r.title }),
      (e): CardRefResolution => {
        if (isNotFoundError(e)) {
          return { status: "deleted" };
        }
        // 暫時連不上伺服器或非 404 錯誤：不快取失敗，退回顯示原本的文字，絕不誤判成已刪除
        cardRefCache.delete(id);
        return { status: "fallback" };
      },
    );
    cardRefCache.set(id, p);
  }
  return p;
}

export function notifyCardTitleUpdated(id: string, title: string): void {
  const res: CardRefResolution = { status: "ok", title };
  cardRefCache.set(id, Promise.resolve(res));
  cardRefListeners.get(id)?.forEach((fn) => fn(res));
}

export function notifyCardDeleted(id: string): void {
  const res: CardRefResolution = { status: "deleted" };
  cardRefCache.set(id, Promise.resolve(res));
  cardRefListeners.get(id)?.forEach((fn) => fn(res));
}

export function clearCardRefCache(): void {
  cardRefCache.clear();
}

// 訂閱某張卡片的標題狀態：先查一次，之後改名／刪除會即時推送；回傳取消訂閱函式
export function subscribeCardTitle(id: string, cb: (res: CardRefResolution) => void): () => void {
  let alive = true;
  resolveCardTitle(id).then((r) => {
    if (alive) cb(r);
  });
  let set = cardRefListeners.get(id);
  if (!set) {
    set = new Set();
    cardRefListeners.set(id, set);
  }
  const listener = (next: CardRefResolution) => {
    if (alive) cb(next);
  };
  set.add(listener);
  return () => {
    alive = false;
    set?.delete(listener);
  };
}

const CardOpenContext = createContext<((cardId: string) => void) | undefined>(undefined);

export function CardOpenProvider({
  onOpenCard,
  children,
}: {
  onOpenCard?: (cardId: string) => void;
  children: ReactNode;
}) {
  return <CardOpenContext.Provider value={onOpenCard}>{children}</CardOpenContext.Provider>;
}

export function CardRef({
  id,
  children,
  onOpenCard,
}: {
  id: string;
  children: ReactNode;
  onOpenCard?: (cardId: string) => void;
}) {
  const ctxOpen = useContext(CardOpenContext);
  const open = onOpenCard ?? ctxOpen;
  const [res, setRes] = useState<CardRefResolution | null>(null);

  useEffect(() => subscribeCardTitle(id, setRes), [id]);

  if (res?.status === "deleted") {
    return (
      <span className="card-ref deleted" data-testid={`card-ref-deleted-${id}`}>
        （已刪除的卡片）
      </span>
    );
  }

  const display =
    res?.status === "ok" ? res.title || "（無標題）" : children;

  return (
    <a
      href={`#card:${id}`}
      className="card-ref nodrag"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        open?.(id);
      }}
    >
      {display}
    </a>
  );
}

function markdownUrlTransform(url: string, key?: string, node?: unknown): string {
  if (typeof url === "string" && url.startsWith("card:")) {
    return url;
  }
  return (urlTransform as (u: string, k?: string, n?: unknown) => string)(url, key, node);
}

function parseAltWidth(alt: unknown): string | undefined {
  if (typeof alt !== "string") return undefined;
  const pipeIdx = alt.lastIndexOf("|");
  if (pipeIdx < 0) return undefined;
  const raw = alt.slice(pipeIdx + 1).trim();
  if (!raw) return undefined;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) {
    return String(Math.round(num)) + "px";
  }
  if (raw.endsWith("px") || raw.endsWith("%")) {
    const unitLen = raw.endsWith("px") ? -2 : -1;
    const prefix = raw.slice(0, unitLen).trim();
    const unitNum = Number(prefix);
    if (Number.isFinite(unitNum) && unitNum > 0) {
      return raw;
    }
  }
  return undefined;
}

function isMarkdownTable(text: string): boolean {
  const lines = text.trim().split("\n").map((l) => l.trim());
  if (lines.length < 2) return false;
  const isRow = (l: string) => l.startsWith("|") && l.endsWith("|") && l.length >= 2;
  const isSep = (l: string) => /^\s*\|(\s*:?-+:?\s*\|)+\s*$/.test(l);
  return isRow(lines[0]) && isSep(lines[1]) && lines.slice(2).every(isRow);
}

function MarkdownTableRenderer({ rawText, onOpenCard }: { rawText: string; onOpenCard?: (cardId: string) => void }) {
  const lines = rawText.trim().split("\n").map((l) => l.trim());
  const parseCells = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());

  const headerCells = parseCells(lines[0]);
  const dataRows = lines.slice(2).map(parseCells);

  const renderCellMarkdown = (cell: string) => (
    <ReactMarkdown
      urlTransform={markdownUrlTransform}
      components={{
        p: ({ children }) => <>{renderRichChildren(children)}</>,
        a: ({ href, children }) => {
          const cardId = cardIdFromHref(typeof href === "string" ? href : undefined);
          if (cardId) return <CardRef id={cardId} onOpenCard={onOpenCard}>{children}</CardRef>;
          return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
        },
      }}
    >
      {cell}
    </ReactMarkdown>
  );

  return (
    <div className="md-table-wrap nodrag" style={{ overflowX: "auto", margin: "10px 0" }}>
      <table
        style={{
          width: "100%",
          borderCollapse: "collapse",
          fontSize: 13,
          textAlign: "left",
          border: "1px solid var(--line, #334155)",
          borderRadius: 6,
          overflow: "hidden",
        }}
      >
        <thead>
          <tr style={{ background: "var(--panel-sub, rgba(255, 255, 255, 0.05))", borderBottom: "2px solid var(--line, #475569)" }}>
            {headerCells.map((h, i) => (
              <th key={i} style={{ padding: "6px 10px", fontWeight: 600, borderRight: "1px solid var(--line, #334155)" }}>
                {renderCellMarkdown(h)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {dataRows.map((row, rIdx) => (
            <tr
              key={rIdx}
              style={{
                borderBottom: "1px solid var(--line, #334155)",
                background: rIdx % 2 === 1 ? "var(--table-alt, rgba(255, 255, 255, 0.02))" : "transparent",
              }}
            >
              {row.map((cell, cIdx) => (
                <td key={cIdx} style={{ padding: "6px 10px", borderRight: "1px solid var(--line, #334155)" }}>
                  {renderCellMarkdown(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface CollapsibleDocPart {
  kind: "markdown" | "details";
  text?: string;
  summary?: string;
  content?: string;
  open?: boolean;
}

// 圍欄代碼塊的範圍（含開頭與結尾行）：判定與 Editor.tsx fencedRanges 相同。
// 原因：收摺標籤出現在代碼裡只是代碼文字，惰性 regex 不看圍欄就會把它切成章節。
function fencedRanges(body: string): [number, number][] {
  const ranges: [number, number][] = [];
  let open = -1;
  let openLen = 0;
  let pos = 0;
  while (pos <= body.length) {
    let nl = body.indexOf("\n", pos);
    if (nl < 0) nl = body.length;
    const t = body.slice(pos, nl).trim();
    if (open < 0) {
      if (t.startsWith("`".repeat(3))) {
        openLen = 0;
        while (t[openLen] === "`") openLen++;
        open = pos;
      }
    } else if (t.length >= openLen && t.replace(/`/g, "") === "") {
      ranges.push([open, nl]);
      open = -1;
    }
    pos = nl + 1;
  }
  if (open >= 0) ranges.push([open, body.length]);
  return ranges;
}

// 與 Editor.tsx splitBodySegments 相同：先找開標籤＋summary，再以巢狀深度找對應的 </details>，
// 圍欄內的標籤一律略過；這樣預覽的章節邊界才會和編輯模式一致。
function parseCollapsibleDoc(source: string): CollapsibleDocPart[] {
  const parts: CollapsibleDocPart[] = [];
  const openRe = /<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>/gi;
  const tagRe = /<details(?:\s+open)?>|<\/details>/gi;
  const fences = fencedRanges(source);
  const inFence = (i: number) => fences.some(([a, b]) => i >= a && i < b);
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(source)) !== null) {
    if (inFence(m.index)) continue;
    const summaryEnd = m.index + m[0].length;
    let depth = 1;
    let closeStart = -1;
    let t: RegExpExecArray | null;
    tagRe.lastIndex = summaryEnd;
    while ((t = tagRe.exec(source)) !== null) {
      if (inFence(t.index)) continue;
      depth += t[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        closeStart = t.index;
        break;
      }
    }
    // 沒有對應的 </details>：保持一般文字，不切段
    if (closeStart < 0) continue;
    const closeEnd = closeStart + "</details>".length;
    if (m.index > lastIndex) {
      parts.push({ kind: "markdown", text: source.slice(lastIndex, m.index) });
    }
    parts.push({
      kind: "details",
      open: Boolean(m[1]),
      summary: m[2].trim(),
      content: source.slice(summaryEnd, closeStart).replace(/^\n+|\n+$/g, ""),
    });
    lastIndex = closeEnd;
    openRe.lastIndex = closeEnd;
  }
  if (lastIndex < source.length) {
    parts.push({ kind: "markdown", text: source.slice(lastIndex) });
  }
  return parts;
}

function CollapsibleDetailsSection({
  summary,
  content,
  defaultOpen = false,
  components,
}: {
  summary: string;
  content: string;
  defaultOpen?: boolean;
  components: React.ComponentProps<typeof ReactMarkdown>["components"];
}) {
  const hMatch = summary.match(/^(#{1,6})\s+(.*)$/);
  const displaySummary = hMatch ? hMatch[2] : summary;
  const level = hMatch ? hMatch[1].length : 2;

  return (
    <details
      className="md-details-section nodrag"
      open={defaultOpen}
      style={{
        border: "1px solid var(--line, rgba(148, 163, 184, 0.35))",
        borderRadius: 6,
        margin: "10px 0",
        background: "var(--panel-sub, rgba(0, 0, 0, 0.02))",
        overflow: "hidden",
      }}
    >
      <summary
        className="md-details-summary"
        style={{
          padding: "8px 12px",
          cursor: "pointer",
          fontWeight: level === 1 ? 700 : 600,
          fontSize: level === 1 ? 16 : level === 2 ? 14 : 13,
          userSelect: "none",
          background: "var(--code-head-bg, rgba(0, 0, 0, 0.03))",
          borderBottom: "1px solid var(--line, rgba(148, 163, 184, 0.2))",
          color: "var(--text, inherit)",
          outline: "none",
        }}
      >
        {displaySummary}
      </summary>
      <div style={{ padding: "10px 14px" }}>
        <ReactMarkdown urlTransform={markdownUrlTransform} components={components}>
          {preprocessCustomLists(content)}
        </ReactMarkdown>
      </div>
    </details>
  );
}

function CodeBlockView({ info, codeText }: { info: string; codeText: string }) {
  const lines = codeText.split("\n");
  const lineCount = lines.length;
  const [collapsed, setCollapsed] = useState(true);
  const [copied, setCopied] = useState(false);

  let lang = info;
  let label = "";
  const colonIdx = info.indexOf(":");
  if (colonIdx >= 0) {
    lang = info.slice(0, colonIdx).trim();
    label = info.slice(colonIdx + 1).trim();
  }

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 忽略剪貼簿權限拒絕 */
    }
  };

  return (
    <div
      className="md-code-block nodrag"
      style={{
        border: "1px solid var(--line, #334155)",
        borderRadius: 6,
        margin: "8px 0",
        overflow: "hidden",
        background: "var(--code-bg)",
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "4px 8px",
          fontSize: 12,
          background: "var(--code-head-bg)",
          borderBottom: collapsed ? "none" : "1px solid var(--line, #334155)",
          gap: 8,
        }}
      >
        <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {label ? "📄 " + label : "💻 代碼區塊"}
          <span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>
            ({lang ? lang + " · " : ""}
            {String(lineCount)} 行)
          </span>
        </span>
        <span style={{ display: "inline-flex", gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            style={{ fontSize: 11, padding: "1px 6px", cursor: "pointer" }}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed((c) => !c);
            }}
          >
            {collapsed ? "▸ 展開 (" + String(lineCount) + "行)" : "▾ 摺疊"}
          </button>
          <button
            type="button"
            style={{ fontSize: 11, padding: "1px 6px", cursor: "pointer" }}
            onClick={(e) => void handleCopy(e)}
          >
            {copied ? "✓ 已複製" : "📋 複製"}
          </button>
        </span>
      </div>
      {!collapsed && (
        <pre
          className="nowheel"
          style={{
            margin: 0,
            padding: "8px 10px",
            maxHeight: 340,
            overflow: "auto",
            fontSize: 12,
            lineHeight: 1.45,
          }}
        >
          <code>{codeText}</code>
        </pre>
      )}
    </div>
  );
}

// ---- 自訂清單樣式（◦/▪/▸/✓/(1)/a./A./i.）與行內底線（++...++）、螢光筆（==color:...==）渲染 ----

const CUSTOM_LIST_TOKEN_RE = /^\uE000(UL|OL):([^\uE001]+)\uE001 /;

function preprocessCustomLists(markdown: string): string {
  const FENCE = "`".repeat(3);
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (fenceLen > 0) {
      out.push(line);
      if (t.length >= fenceLen && t.replace(/`/g, "") === "") fenceLen = 0;
      continue;
    }
    if (t.startsWith(FENCE)) {
      let n = 0;
      while (t[n] === "`") n++;
      fenceLen = n;
      out.push(line);
      continue;
    }

    const p = resolveLineInContext(lines, i);
    if (p.type === "ul" && p.bulletStyle && p.bulletStyle !== "dash" && p.markerText) {
      out.push(`${" ".repeat(p.indent)}- \uE000UL:${p.markerText}\uE001 ${p.content}`);
    } else if (p.type === "ol" && p.orderedStyle && p.orderedStyle !== "decimal" && p.markerText) {
      out.push(`${" ".repeat(p.indent)}- \uE000OL:${p.markerText}\uE001 ${p.content}`);
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

function hasCustomListMarker(children: ReactNode): boolean {
  const arr = Children.toArray(children);
  for (const child of arr) {
    if (typeof child === "string") {
      if (CUSTOM_LIST_TOKEN_RE.test(child)) return true;
      if (child.trim().length > 0) return false;
    } else if (isValidElement(child)) {
      const el = child as ReactElement<{ children?: ReactNode }>;
      if (el.type === "ul" || el.type === "ol") return false;
      if (hasCustomListMarker(el.props.children)) return true;
    }
  }
  return false;
}

const HL_COLOR_MAP = new Map<string, (typeof HIGHLIGHT_COLOR_OPTIONS)[number]>(
  HIGHLIGHT_COLOR_OPTIONS.map((o) => [o.color, o]),
);
const COLOR_ALIAS: Record<string, HighlightColor> = {
  amber: "amber",
  yellow: "amber",
  黃: "amber",
  green: "green",
  綠: "green",
  blue: "blue",
  藍: "blue",
  purple: "purple",
  紫: "purple",
  pink: "pink",
  粉: "pink",
  紅: "pink",
};

type RichToken =
  | { kind: "text"; text: string }
  | { kind: "node"; node: ReactNode }
  | { kind: "list_marker"; listKind: "UL" | "OL"; marker: string }
  | { kind: "u_delim"; raw: string; canOpen: boolean; canClose: boolean }
  | { kind: "u_open_tag" }
  | { kind: "u_close_tag" }
  | { kind: "hl_open_explicit"; color: HighlightColor; raw: string }
  | { kind: "hl_delim"; raw: string; canOpen: boolean; canClose: boolean };

const INLINE_TOKEN_RE =
  /\uE000(UL|OL):([^\uE001]+)\uE001 |<\/?u>|==(?:(amber|yellow|green|blue|purple|pink|黃|綠|藍|紫|粉|紅)[:：])|==|\+\+/gi;

function tokenizeRichNodes(children: ReactNode): RichToken[] {
  const arr = Children.toArray(children);
  const tokens: RichToken[] = [];

  for (const child of arr) {
    if (typeof child !== "string") {
      tokens.push({ kind: "node", node: child });
      continue;
    }

    let lastIdx = 0;
    let m: RegExpExecArray | null;
    INLINE_TOKEN_RE.lastIndex = 0;
    while ((m = INLINE_TOKEN_RE.exec(child)) !== null) {
      if (m.index > lastIdx) {
        tokens.push({ kind: "text", text: child.slice(lastIdx, m.index) });
      }
      const raw = m[0];
      const prevChar = m.index > 0 ? child[m.index - 1] : "";
      const nextChar = m.index + raw.length < child.length ? child[m.index + raw.length] : "";

      if (m[1] && m[2]) {
        tokens.push({ kind: "list_marker", listKind: m[1] as "UL" | "OL", marker: m[2] });
      } else if (raw.toLowerCase() === "<u>") {
        tokens.push({ kind: "u_open_tag" });
      } else if (raw.toLowerCase() === "</u>") {
        tokens.push({ kind: "u_close_tag" });
      } else if (m[3]) {
        const cKey = COLOR_ALIAS[m[3].toLowerCase()] ?? "amber";
        tokens.push({ kind: "hl_open_explicit", color: cKey, raw });
      } else if (raw === "==") {
        // 修正：當下一個字元接續 ==color: 時，本處的 == 是前一個螢光筆的結尾，不應被誤判為 triple 等號
        const isNextColorOpen = /^(amber|yellow|green|blue|purple|pink|黃|綠|藍|紫|粉|紅)[:：]/i.test(
          child.slice(m.index + raw.length + 2),
        );
        const isPartOfTriple = (prevChar === "=" || nextChar === "=") && !isNextColorOpen;
        const canOpen = !isPartOfTriple && (nextChar === "" || !/\s/.test(nextChar));
        const canClose = !isPartOfTriple && (prevChar === "" || !/\s/.test(prevChar));
        tokens.push({ kind: "hl_delim", raw, canOpen, canClose });
      } else if (raw === "++") {
        const adjAlphaNum = /[A-Za-z0-9_+]/.test(prevChar) || /[A-Za-z0-9_+]/.test(nextChar);
        const canOpen = !adjAlphaNum && (nextChar === "" || !/\s/.test(nextChar));
        const canClose = !adjAlphaNum && (prevChar === "" || !/\s/.test(prevChar));
        tokens.push({ kind: "u_delim", raw, canOpen, canClose });
      }
      lastIdx = m.index + raw.length;
    }

    if (lastIdx < child.length) {
      tokens.push({ kind: "text", text: child.slice(lastIdx) });
    }
  }
  return tokens;
}

function parseRichTokenStream(tokens: RichToken[], keyPrefix = "r"): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.kind === "text") {
      out.push(tok.text);
      i++;
      continue;
    }
    if (tok.kind === "node") {
      if (isValidElement(tok.node)) {
        const el = tok.node as ReactElement<{ children?: ReactNode }>;
        if (el.type === "strong" || el.type === "em" || el.type === "del") {
          out.push(cloneElement(el, { key: `${keyPrefix}-el-${i}` }, renderRichChildren(el.props.children)));
          i++;
          continue;
        }
      }
      out.push(tok.node);
      i++;
      continue;
    }
    if (tok.kind === "list_marker") {
      const isOl = tok.listKind === "OL";
      out.push(
        <span
          key={`${keyPrefix}-lm-${i}`}
          className="custom-list-marker"
          style={{
            display: "inline-block",
            minWidth: isOl ? "1.9em" : "1.35em",
            marginLeft: isOl ? "-1.9em" : "-1.35em",
            color: "var(--accent, #60a5fa)",
            fontWeight: 600,
            userSelect: "none",
          }}
        >
          {tok.marker}{" "}
        </span>,
      );
      i++;
      continue;
    }

    if (tok.kind === "hl_open_explicit") {
      let closeIdx = -1;
      for (let j = i + 1; j < tokens.length; j++) {
        const cand = tokens[j];
        if (cand.kind === "hl_delim" && cand.canClose) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx > i + 1) {
        const style = HL_COLOR_MAP.get(tok.color) ?? HIGHLIGHT_COLOR_OPTIONS[0];
        const inner = parseRichTokenStream(tokens.slice(i + 1, closeIdx), `${keyPrefix}-hl-${i}`);
        out.push(
          <mark
            key={`${keyPrefix}-mark-${i}`}
            className="md-highlight"
            style={{
              backgroundColor: style.bg,
              color: "inherit",
              borderBottom: `2px solid ${style.border}`,
              padding: "0 4px",
              borderRadius: 3,
            }}
          >
            {inner}
          </mark>,
        );
        i = closeIdx + 1;
        continue;
      }
      out.push(tok.raw);
      i++;
      continue;
    }

    if (tok.kind === "hl_delim") {
      if (tok.canOpen) {
        let closeIdx = -1;
        for (let j = i + 1; j < tokens.length; j++) {
          const cand = tokens[j];
          if (cand.kind === "hl_delim" && cand.canClose) {
            closeIdx = j;
            break;
          }
        }
        if (closeIdx > i + 1) {
          const style = HIGHLIGHT_COLOR_OPTIONS[0];
          const inner = parseRichTokenStream(tokens.slice(i + 1, closeIdx), `${keyPrefix}-hl-${i}`);
          out.push(
            <mark
              key={`${keyPrefix}-mark-${i}`}
              className="md-highlight"
              style={{
                backgroundColor: style.bg,
                color: "inherit",
                borderBottom: `2px solid ${style.border}`,
                padding: "0 4px",
                borderRadius: 3,
              }}
            >
              {inner}
            </mark>,
          );
          i = closeIdx + 1;
          continue;
        }
      }
      out.push(tok.raw);
      i++;
      continue;
    }

    if (tok.kind === "u_delim") {
      if (tok.canOpen) {
        let closeIdx = -1;
        for (let j = i + 1; j < tokens.length; j++) {
          const cand = tokens[j];
          if (cand.kind === "u_delim" && cand.canClose) {
            closeIdx = j;
            break;
          }
        }
        if (closeIdx > i + 1) {
          const inner = parseRichTokenStream(tokens.slice(i + 1, closeIdx), `${keyPrefix}-u-${i}`);
          out.push(
            <u
              key={`${keyPrefix}-u-${i}`}
              style={{
                textDecoration: "underline",
                textDecorationThickness: "1.5px",
                textUnderlineOffset: "3px",
              }}
            >
              {inner}
            </u>,
          );
          i = closeIdx + 1;
          continue;
        }
      }
      out.push(tok.raw);
      i++;
      continue;
    }

    if (tok.kind === "u_open_tag") {
      let closeIdx = -1;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].kind === "u_close_tag") {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx > i + 1) {
        const inner = parseRichTokenStream(tokens.slice(i + 1, closeIdx), `${keyPrefix}-ut-${i}`);
        out.push(
          <u
            key={`${keyPrefix}-ut-${i}`}
            style={{
              textDecoration: "underline",
              textDecorationThickness: "1.5px",
              textUnderlineOffset: "3px",
            }}
          >
            {inner}
          </u>,
        );
        i = closeIdx + 1;
        continue;
      }
      i++;
      continue;
    }

    if (tok.kind === "u_close_tag") {
      i++;
      continue;
    }
  }

  return out;
}

function renderRichChildren(children: ReactNode): ReactNode {
  const tokens = tokenizeRichNodes(children);
  const hasSpecial = tokens.some((t) => t.kind !== "text" && t.kind !== "node");
  const hasFormattedElement = tokens.some(
    (t) =>
      t.kind === "node" &&
      isValidElement(t.node) &&
      (t.node.type === "strong" || t.node.type === "em" || t.node.type === "del"),
  );
  if (!hasSpecial && !hasFormattedElement) return children;
  return parseRichTokenStream(tokens);
}

export const Markdown = memo(function Markdown({
  source,
  onOpenCard,
}: {
  source: string;
  onOpenCard?: (cardId: string) => void;
}) {
  const processedSource = useMemo(() => preprocessCustomLists(source), [source]);

  const components = useMemo<React.ComponentProps<typeof ReactMarkdown>["components"]>(
    () => ({
      pre: ({ children }) => <>{children}</>,
      p: ({ children }) => {
        // 整段只有一個 YouTube 網址：渲染成嵌入（沒有 remark-gfm，裸網址此時是單一字串）
        const only = Children.toArray(children);
        if (only.length === 1 && typeof only[0] === "string") {
          const trimmed = only[0].trim();
          const ytId = youtubeIdFromUrl(trimmed);
          if (ytId) return <YouTubeEmbed id={ytId} title="" />;
          if (isMarkdownTable(trimmed)) return <MarkdownTableRenderer onOpenCard={onOpenCard} rawText={trimmed} />;
        }
        const fullText = Children.toArray(children)
          .map((c) => (typeof c === "string" ? c : ""))
          .join("");
        if (fullText && isMarkdownTable(fullText)) {
          return <MarkdownTableRenderer onOpenCard={onOpenCard} rawText={fullText} />;
        }
        return <p style={{ whiteSpace: "pre-wrap", margin: "6px 0", lineHeight: 1.6 }}>{renderRichChildren(children)}</p>;
      },
      h1: ({ children }) => <h1>{renderRichChildren(children)}</h1>,
      h2: ({ children }) => <h2>{renderRichChildren(children)}</h2>,
      h3: ({ children }) => <h3>{renderRichChildren(children)}</h3>,
      blockquote: ({ children }) => <blockquote>{renderRichChildren(children)}</blockquote>,
      li: ({ children }) => {
        const isCustom = hasCustomListMarker(children);
        return (
          <li style={isCustom ? { listStyleType: "none" } : undefined}>
            {renderRichChildren(children)}
          </li>
        );
      },
      code: ({ className, children }) => {
        const rawText = String(children ?? "");
        const cleanText = rawText.endsWith("\n") ? rawText.slice(0, -1) : rawText;
        const cls = typeof className === "string" ? className : "";
        const isBlock = cls.startsWith("language-") || cleanText.includes("\n");
        if (!isBlock) {
          return <code className={className}>{children}</code>;
        }
        const info = cls.startsWith("language-") ? cls.slice("language-".length) : "";
        return <CodeBlockView codeText={cleanText} info={info} />;
      },
      img: ({ src, alt }) => {
        const id = mediaIdFromSrc(typeof src === "string" ? src : undefined);
        const explicitWidth = parseAltWidth(alt);
        if (id) return <MediaEmbed explicitWidth={explicitWidth} id={id} />;
        const ytId = youtubeIdFromUrl(typeof src === "string" ? src : undefined);
        if (ytId) return <YouTubeEmbed id={ytId} title={typeof alt === "string" ? alt : ""} />;
        if (typeof src === "string" && src) {
          // 外部網址的圖片不載入（避免對外連線），顯示成一般連結
          return (
            <a href={src} target="_blank" rel="noreferrer noopener">
              [外部圖片：{alt || src}]
            </a>
          );
        }
        return <span className="media-missing">（無效的圖片連結）</span>;
      },
      a: ({ href, children }) => {
        const cardId = cardIdFromHref(typeof href === "string" ? href : undefined);
        if (cardId) {
          return (
            <CardRef id={cardId} onOpenCard={onOpenCard}>
              {children}
            </CardRef>
          );
        }
        const safeHref = typeof href === "string" ? href.trim() : "";
        if (!safeHref || safeHref === "#") {
          return <span className="muted">{children}</span>;
        }
        return (
          <a
            href={safeHref}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(e) => e.stopPropagation()}
          >
            {children}
          </a>
        );
      },
    }),
    [onOpenCard],
  );

  const docParts = useMemo(() => parseCollapsibleDoc(source), [source]);

  if (docParts.length > 1 || (docParts.length === 1 && docParts[0].kind === "details")) {
    return (
      <div className="md">
        {docParts.map((p, idx) =>
          p.kind === "details" ? (
            <CollapsibleDetailsSection
              key={idx}
              summary={p.summary ?? ""}
              content={p.content ?? ""}
              defaultOpen={p.open}
              components={components}
            />
          ) : (
            <ReactMarkdown key={idx} urlTransform={markdownUrlTransform} components={components}>
              {preprocessCustomLists(p.text ?? "")}
            </ReactMarkdown>
          ),
        )}
      </div>
    );
  }

  return (
    <div className="md">
      <ReactMarkdown urlTransform={markdownUrlTransform} components={components}>
        {processedSource}
      </ReactMarkdown>
    </div>
  );
});

