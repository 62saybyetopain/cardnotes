// @depends-on ./components/Markdown.tsx (CardOpenProvider, notifyCardDeleted, notifyCardTitleUpdated)
// @depends-on ./components/Editor.tsx (onReturnToBoard：經 RightPanel.tsx 的 CardEditorPane → ContentTab 傳入 Editor；只有中央編輯器傳，值必須與「← 返回」按鈕同一個 closeCenterEditor，兩條退出路徑才一致)
// @depends-on ./components/RightPanel.tsx (Filter：loadSavedView 逐欄位白名單還原，Filter 新增欄位時要同步改，否則重整後該欄位會被丟掉)
// @depends-on ./components/RightPanel.tsx (NoteEditorPane 以 boardId＋noteId 查白板的 notes；靈感筆記 "note:<id>" 只屬於一塊白板，切換 boardId 必須經 changeBoard 清掉 selected 的 note: 選取，否則會拿舊白板的 noteId 查新白板並誤報找不到)
// @depends-on ./lib/featureFlags.ts (BoardUiMode, ViewMode, isAuxFeaturesUnlocked, readBoardUiMode, resolveSafeViewMode, resolveShowBoardUi, saveBoardUiMode)
// @depends-on ./lib/storage/index.ts (getPreferredDriverType)
// @depends-on ./components/IPadCardView.tsx (IPadCardView)
// @depends-on ./components/IPadCardView.tsx (卡片冊顯示內文時 body 優先於 snippet：onSaved 更新 ipadCardList 必須同時寫 body 與 snippet；只改 snippet 會讓有 body 的項目〔listCards 分支〕顯示舊內文，沒有 body 的項目〔白板分支，snippet 即全文〕則被截成 160 字)
// @depends-on ./components/Board.tsx (toolsSlot：App 工具列提供的容器，Board 以 createPortal 把「定位／自動對齊」渲染進去；toolsOpen 只控制容器的展開動畫)
// @depends-on ./styles.css (.tools-dock / .tools-slide 及其內部 button 樣式)
// @depends-on ./components/DailyReview.tsx (DailyReview：只在 viewMode === "daily" 掛載；此視圖不渲染右側面板，grid 欄位與 right-closed 都改看 showRight)
// @depends-on ./styles.css (.center-topbar[data-view]：日誌與卡片冊視圖隱藏頂欄的「新增卡片」與「收合右側面板」；.center-stage 是所有滿版視圖的定位容器；.app.standalone 在白板 UI 隱藏時為左側收合鈕預留左邊距)
// @depends-on ./components/LiteraturePicker.tsx (白板工具列的「加入文獻」：僅 !isDexie 掛載；選定後經 onPick 轉給 BoardHandle.addLiterature，新建後經 onCreated 交給 onLiteratureCreated)
// @depends-on ./components/Board.tsx (BoardHandle.addLiterature 回傳 true＝文獻已在白板上、false＝沒放上；onLiteratureCreated 依此決定要不要開中央編輯，改回 void 會讓失敗時也開編輯器)
// @depends-on ./components/LiteratureLibrary.tsx (LiteratureLibrary：只在 !isDexie && viewMode === "literature" 掛載；focusId 由卡片側經 LiteratureField 的 requestOpenLiterature 觸發，顯示後由 onFocusConsumed 清除；onEditInCenter 以 lit:<id> 呼叫 openCardInCenter，要求 CardEditorPane 能以 lit: 前綴載入文獻；literatureTick 由 onLiteratureChanged 遞增，不可改用 bump，否則 CardEditorPane 會在每次存檔後重載)
// @depends-on ./components/RightPanel.tsx (onCenterLiteratureChanged 遞增 centerSaveTick 供右側面板重建最新文獻快照；onLiteratureRemovedFromBoard 移除畫布節點、清除選取並關閉中央編輯返回白板；onAuxFeaturesChanged 同步隱藏附屬功能解鎖狀態)
// @depends-on ./components/LiteratureField.tsx (subscribeOpenLiterature：App 必須訂閱，否則卡片側「開啟文獻」會丟錯)
// @depends-on ./lib/mediaSource.ts (subscribeMediaPrefetch：顯示 iPad／網頁端背景補圖進度與錯誤提示)
// @depends-on ./features/anatomy/AnatomyPage.tsx (LazyAnatomyPage：僅在 auxFeaturesUnlocked && viewMode === "anatomy" 掛載並以 React.lazy 延遲載入 Three.js；整頁接管視窗，showLeft／showRight 皆排除 "anatomy"，並傳入 onBackToBoard、editorOpen、cardSyncTick)
// @depends-on ./styles.css (.center-topbar[data-view="anatomy"] 隱藏規則與 .center-editor 的 z-index 需高於 .anatomy-view)
// @depends-on ./components/LeftPanel.tsx (onOpenAnatomy／anatomyOpen：LeftPanel 僅在 auxFeaturesUnlocked 且有 onOpenAnatomy 時渲染 3D 入口)
// @depends-on ./components/ActivityReminderModal.tsx (僅本機後端 !isDexie 掛載於頂層，觸發全站待辦與每日維持預約彈窗)
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelBackgroundMediaPrefetch,
  dismissMediaPrefetchStatus,
  getMediaPrefetchState,
  subscribeMediaPrefetch,
  type MediaPrefetchState,
} from "./lib/mediaSource";
import { api } from "./api";
import { ActivityReminderModal } from "./components/ActivityReminderModal";
import { ActivityView } from "./components/ActivityView";
import { Board, type BoardHandle } from "./components/Board";
import { ConceptGraph } from "./components/ConceptGraph";
import { DailyReview } from "./components/DailyReview";
import { IPadCardView } from "./components/IPadCardView";
import { LeftPanel } from "./components/LeftPanel";
import { subscribeOpenLiterature } from "./components/LiteratureField";
import { LiteratureLibrary } from "./components/LiteratureLibrary";
import { LiteraturePicker } from "./components/LiteraturePicker";
import { CardOpenProvider, notifyCardDeleted, notifyCardTitleUpdated } from "./components/Markdown";
import { MindMapOverview } from "./components/MindMapOverview";
import { CardEditorPane, RightPanel, type Filter, type LiteraturePatch, type TabKey } from "./components/RightPanel";
import { SketchWarehouseView } from "./components/SketchWarehouseView";
import {
  isAuxFeaturesUnlocked,
  readBoardUiMode,
  resolveSafeViewMode,
  resolveShowBoardUi,
  saveBoardUiMode,
  type BoardUiMode,
  type ViewMode,
} from "./lib/featureFlags";
import { getPreferredDriverType } from "./lib/storage";
import { SKETCH_TEMPLATES } from "./lib/sketchTemplates";
import { useNotify } from "./notify";
import type { BoardLink, BoardSummary, CardDetail, CardSummary, RelationType, Tag } from "./types";

const LazyAnatomyPage = lazy(() => import("./features/anatomy/AnatomyPage"));

const VIEW_KEY = "cardboard:view";

// 還原重新整理前的白板、視圖與篩選；欄位型別不符一律丟棄，退回預設
function loadSavedView(): { boardId: string | null; viewMode: ViewMode; filter: Filter } {
  const view = { boardId: null as string | null, viewMode: "board" as ViewMode, filter: {} as Filter };
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null");
    if (!v || typeof v !== "object") return view;
    if (typeof v.boardId === "string") view.boardId = v.boardId;
    if (
      v.viewMode === "board" ||
      v.viewMode === "graph" ||
      v.viewMode === "cards" ||
      v.viewMode === "daily" ||
      v.viewMode === "literature" ||
      v.viewMode === "mindmap" ||
      v.viewMode === "sketch" ||
      v.viewMode === "activity" ||
      v.viewMode === "anatomy"
    )
      view.viewMode = v.viewMode;

    const f = v.filter;
    if (f && typeof f === "object") {
      if (typeof f.tagId === "string") view.filter.tagId = f.tagId;
      if (f.unclassified === true) view.filter.unclassified = true;
      if (f.curationStatus === "inbox" || f.curationStatus === "curated") view.filter.curationStatus = f.curationStatus;
    }
  } catch {
    /* localStorage 不可用或資料損毀時忽略 */
  }
  return view;
}

export default function App() {
  const { report, info } = useNotify();
  const boardRef = useRef<BoardHandle>(null);
  const isDexie = getPreferredDriverType() === "dexie";
  const [boardUiMode, setBoardUiMode] = useState<BoardUiMode>(() => readBoardUiMode());
  const showBoardUi = useMemo(() => resolveShowBoardUi({ boardUiMode }), [boardUiMode]);
  const [auxFeaturesUnlocked, setAuxFeaturesUnlocked] = useState<boolean>(() => isAuxFeaturesUnlocked(isDexie));
  const [tags, setTags] = useState<Tag[]>([]);
  const [unclassified, setUnclassified] = useState(0);
  const [inboxCount, setInboxCount] = useState(0);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [initialView] = useState(loadSavedView);
  const [boardId, setBoardId] = useState<string | null>(initialView.boardId);
  const [selected, setSelected] = useState<string | null>(null);
  const [previewCardId, setPreviewCardId] = useState<string | null>(null);
  const [centerEditing, setCenterEditing] = useState(false);
  const [pendingSmartPaste, setPendingSmartPaste] = useState<string | null>(null);
  const [pendingFind, setPendingFind] = useState<string | null>(null);
  const [literatureFocusId, setLiteratureFocusId] = useState<string | null>(null);
  const [literatureTick, setLiteratureTick] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    resolveSafeViewMode(initialView.viewMode, { isDexie, showBoardUi, auxFeaturesUnlocked }),
  );
  const [filter, setFilter] = useState<Filter>(initialView.filter);
  const [tab, setTab] = useState<TabKey>("content");
  const [ipadCardList, setIpadCardList] = useState<CardSummary[]>([]);
  const [rightOpen, setRightOpen] = useState(true);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [sketchMenuOpen, setSketchMenuOpen] = useState(false);
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [rightWidth, setRightWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("cardboard:right-width"));
      if (Number.isFinite(saved) && saved >= 300 && saved <= 1200) return saved;
    } catch {
      /* localStorage 不可用時忽略 */
    }
    return 420;
  });
  const [leftOpen, setLeftOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("cardboard:left-open");
      if (saved !== null) return saved === "true";
    } catch {
      /* localStorage 不可用時忽略 */
    }
    return true;
  });
  const [version, setVersion] = useState(0);
  const [centerSaveTick, setCenterSaveTick] = useState(0);
  const [booted, setBooted] = useState(false);
  const [mediaPrefetch, setMediaPrefetch] = useState<MediaPrefetchState>(() => getMediaPrefetchState());
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => subscribeMediaPrefetch(setMediaPrefetch), []);

  useEffect(() => {
    setViewMode((cur) => {
      const safe = resolveSafeViewMode(cur, { isDexie, showBoardUi, auxFeaturesUnlocked });
      return safe === cur ? cur : safe;
    });
  }, [isDexie, showBoardUi, auxFeaturesUnlocked]);

  const handleChangeBoardUiMode = useCallback(
    (nextMode: BoardUiMode) => {
      saveBoardUiMode(nextMode);
      setBoardUiMode(nextMode);
      const nextShowBoardUi = resolveShowBoardUi({ boardUiMode: nextMode });
      setViewMode((cur) =>
        resolveSafeViewMode(cur, { isDexie, showBoardUi: nextShowBoardUi, auxFeaturesUnlocked }),
      );
    },
    [isDexie, auxFeaturesUnlocked],
  );

  const handleAuxFeaturesChanged = useCallback(
    (unlocked: boolean) => {
      const nextUnlocked = isDexie ? unlocked : true;
      setAuxFeaturesUnlocked(nextUnlocked);
      if (!nextUnlocked) {
        setViewMode((cur) =>
          resolveSafeViewMode(cur, { isDexie, showBoardUi, auxFeaturesUnlocked: false }),
        );
      }
    },
    [isDexie, showBoardUi],
  );

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ boardId, viewMode, filter }));
    } catch {
      /* localStorage 無法寫入時忽略 */
    }
  }, [boardId, viewMode, filter]);

  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      const saved = localStorage.getItem("cardboard:theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      /* localStorage 不可用時忽略 */
    }
    return "dark";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("cardboard:theme", theme);
    } catch {
      /* 忽略寫入失敗 */
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "dark" ? "light" : "dark"));
  }, []);

  const toggleLeft = useCallback(() => {
    setLeftOpen((cur) => {
      const next = !cur;
      try {
        localStorage.setItem("cardboard:left-open", String(next));
      } catch {
        /* 忽略寫入失敗 */
      }
      return next;
    });
  }, []);

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const maxW = Math.max(320, window.innerWidth - 320);
      const next = Math.min(maxW, Math.max(300, window.innerWidth - ev.clientX));
      setRightWidth(next);
      try {
        localStorage.setItem("cardboard:right-width", String(Math.round(next)));
      } catch {
        /* localStorage 無法寫入時忽略 */
      }
    };
    const onUp = () => {
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  const refreshTags = useCallback(async () => {
    try {
      const r = await api.listTags();
      setTags(r.tags);
      // 還原的篩選指向已不存在的標籤時清掉，否則會停在一份對不上的清單
      setFilter((f) => (f.tagId && !r.tags.some((t) => t.id === f.tagId) ? {} : f));
      setUnclassified(r.unclassified_count);
      setInboxCount(r.inbox_count ?? 0);
    } catch (e) {
      report(e, "載入標籤失敗");
    }
  }, [report]);

  const refreshBoards = useCallback(async () => {
    try {
      const r = await api.listBoards();
      // 已封存的問題白板脫離路徑樹，不進白板清單（也就不會出現在「加到白板」的選單）；封存清單由左側欄自己查
      const active = r.boards.filter((b) => !b.question?.archived_at);
      setBoards(active);
      // 退回的對象必須是一般白板：清單依名稱排序，第一塊可能是問題白板或自由心智圖草稿，不能把使用者丟進去
      setBoardId((cur) =>
        cur && active.some((b) => b.id === cur && b.kind !== "sketch")
          ? cur
          : active.find((b) => !b.question && b.kind !== "sketch")?.id ?? null,
      );
    } catch (e) {
      report(e, "載入白板清單失敗");
    }
  }, [report]);

  const refreshIpadCards = useCallback(async () => {
    try {
      // 有篩選條件（抽屜／概念標籤／未歸檔／收件夾）時查全部卡片，否則才顯示目前白板的成員
      const hasFilter = !!(filter.tagId || filter.unclassified || filter.curationStatus);
      // boardId 來自閉包：覆蓋匯入／雲端拉取後舊白板已不存在，先對照目前清單；
      // 失效時退回查全部卡片（refreshBoards 會校正 boardId 並重新觸發本函式）
      const boardAlive =
        !!boardId && !hasFilter && (await api.listBoards()).boards.some((b) => b.id === boardId && !b.question?.archived_at);
      if (boardId && boardAlive) {
        const b = await api.getBoard(boardId);
        const cardSummaries: CardSummary[] = b.cards.map((c) => ({
          id: c.card_id,
          title: c.title,
          snippet: c.body,
          updated_at: c.updated_at,
        }));
        setIpadCardList(cardSummaries);
      } else {
        const r = await api.listCards({
          tag_id: filter.tagId,
          unclassified: filter.unclassified,
          curation_status: filter.curationStatus,
          limit: 200,
        });
        setIpadCardList(r.items);
      }
    } catch (e) {
      report(e, "載入卡片清單失敗");
    }
  }, [boardId, filter, report]);

  useEffect(() => {
    void Promise.all([refreshTags(), refreshBoards(), refreshIpadCards()]).finally(() => setBooted(true));

    const onSync = () => {
      void refreshTags();
      void refreshBoards();
      void refreshIpadCards();
    };
    window.addEventListener("cardnote:refresh", onSync);
    window.addEventListener("focus", onSync);
    return () => {
      window.removeEventListener("cardnote:refresh", onSync);
      window.removeEventListener("focus", onSync);
    };
  }, [refreshTags, refreshBoards, refreshIpadCards]);

  // ---- 本機後端模式：定時自動備份至本機固定檔案（含開機錯時補償 Catch-up）----
  useEffect(() => {
    if (!booted || isDexie) return;

    // 原因：失敗不會更新上次備份時間，此檢查每 60 秒重試一次；不加旗標同一個錯誤會每分鐘跳一次。
    let failureReported = false;
    const runBackupCheck = async () => {
      try {
        const rawCfg = localStorage.getItem("cardboard:auto-backup-config");
        if (!rawCfg) return;
        const cfg = JSON.parse(rawCfg);
        if (!cfg.enabled || !cfg.targetPath?.trim()) return;

        const lastIso = localStorage.getItem("cardboard:last-auto-backup-time");
        const now = new Date();
        let needBackup = false;

        if (cfg.scheduleType === "daily") {
          const [targetHour, targetMin] = (cfg.dailyTime || "22:00").split(":").map(Number);
          const scheduledToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), targetHour, targetMin, 0);

          if (!lastIso) {
            // 從未備份過且已過今日指定時間：立即備份
            if (now >= scheduledToday) needBackup = true;
          } else {
            const lastDate = new Date(lastIso);
            const isDifferentDay =
              lastDate.getFullYear() !== now.getFullYear() ||
              lastDate.getMonth() !== now.getMonth() ||
              lastDate.getDate() !== now.getDate();

            // 錯時補償：若跨日且今天已過排程時間，或者上次備份已是前天（昨日未開機錯過備份）：立即執行
            if (isDifferentDay && now >= scheduledToday) {
              needBackup = true;
            } else if (now.getTime() - lastDate.getTime() > 24 * 3600 * 1000) {
              needBackup = true;
            }
          }
        } else if (cfg.scheduleType === "interval") {
          const intervalMs = Math.max(0.1, Number(cfg.intervalHours) || 4) * 3600 * 1000;
          if (!lastIso) {
            needBackup = true;
          } else {
            const lastDate = new Date(lastIso);
            if (now.getTime() - lastDate.getTime() >= intervalMs) {
              needBackup = true;
            }
          }
        }

        if (needBackup) {
          const res = await api.syncSaveToFile(cfg.targetPath.trim());
          localStorage.setItem("cardboard:last-auto-backup-time", res.exported_at);
          failureReported = false;
        }
      } catch (e) {
        // 原因：原本整個吞掉，路徑被後端拒絕（422）或磁碟錯誤時使用者會以為有備份；改為大聲報錯，每次失敗期間只報一次。
        if (!failureReported) {
          failureReported = true;
          report(e, "自動備份失敗");
        }
        /* 靜默守護背景備份，不中斷前端使用 */
      }
    };

    // 1. 開機立即檢查一次（執行錯時補償）
    void runBackupCheck();
    // 2. 每 60 秒定期輪詢一次時間
    const timer = setInterval(() => void runBackupCheck(), 60000);
    return () => clearInterval(timer);
  }, [booted, isDexie, report]);

  const selectCard = useCallback(
    (id: string | null) => {
      setSelected(id);
      if (id) {
        if (!centerEditing) {
          setTab((t) => (t === "search" ? "content" : t));
        }
      }
    },
    [centerEditing],
  );

  const openCardInCenter = useCallback((id: string, options?: { smartPasteText?: string; findText?: string }) => {
    setSelected(id);
    setPendingSmartPaste(options?.smartPasteText ?? null);
    setPendingFind(options?.findText ?? null);
    setCenterEditing(true);
    setTab("content");
  }, []);

  const openCardPreview = useCallback(
    (id: string) => {
      if (viewMode === "anatomy") {
        openCardInCenter(id);
        return;
      }
      setPreviewCardId(id);
      setRightOpen(true);
      setTab("search");
    },
    [viewMode, openCardInCenter],
  );

  // 概念圖譜的白板小視窗點卡片：在右側欄「內容」分頁開啟（不進中央編輯、不切換視圖）
  // @depends-on ./components/ConceptGraph.tsx (onPreviewCard)
  const showCardInContent = useCallback((id: string) => {
    setSelected(id);
    setRightOpen(true);
    setTab("content");
  }, []);

  const closeCenterEditor = useCallback(() => {
    setCenterEditing(false);
  }, []);

  // 文獻庫：id 有值＝直接顯示那份文獻（卡片側「開啟文獻」）；沒有＝只切換視圖
  const openLiterature = useCallback((id?: string) => {
    setLiteratureFocusId(id ?? null);
    setViewMode("literature");
    setCenterEditing(false);
  }, []);
  const consumeLiteratureFocus = useCallback(() => setLiteratureFocusId(null), []);
  useEffect(() => subscribeOpenLiterature((id) => openLiterature(id)), [openLiterature]);

  useEffect(() => {
    if (!centerEditing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeCenterEditor();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [centerEditing, closeCenterEditor]);

  const createCard = async () => {
    try {
      const card = await api.createCard(filter.tagId ? [filter.tagId] : []);
      if (!showBoardUi) {
        // 隱藏白板時（卡片冊檢視）：新增後直接進中央編輯
        openCardInCenter(card.id);
      } else {
        setRightOpen(true);
        setTab(centerEditing ? "relations" : "content");
        setSelected(card.id);
      }
      if (boardId) {
        if (boardRef.current) {
          await boardRef.current.addCard(card.id);
        } else {
          // 純前端／iPad 模式無畫布時，直接寫入白板關聯
          await api.addToBoard(boardId, card.id, 100, 100);
        }
      }
      void refreshTags();
      void refreshBoards();
      void refreshIpadCards();
      bump();
    } catch (e) {
      report(e, "新增卡片失敗");
    }
  };

  const addToBoard = async (id: string) => {
    if (boardRef.current) {
      await boardRef.current.addCard(id);
    } else if (boardId) {
      await api.addToBoard(boardId, id, 100, 100);
    }
    void refreshBoards();
    void refreshIpadCards();
  };

  const onSaved = useCallback(
    (c: CardDetail) => {
      notifyCardTitleUpdated(c.id, c.title);
      boardRef.current?.updateCard({ id: c.id, title: c.title, body: c.body });
      setIpadCardList((prev) =>
        prev.map((item) =>
          item.id === c.id
            ? { ...item, title: c.title, body: c.body, snippet: c.body.slice(0, 160), updated_at: c.updated_at }
            : item,
        ),
      );
      void refreshTags();
    },
    [refreshTags],
  );

  // 原因：中央編輯器的儲存要通知右側面板（它的 card 快照不會自己跟上）。只有中央編輯器走這條：右側面板自己的儲存也遞增的話，會讓它每次自動儲存都重建編輯器。
  const onCenterSaved = useCallback(
    (c: CardDetail) => {
      onSaved(c);
      setCenterSaveTick((n) => n + 1);
    },
    [onSaved],
  );

  // 刪除卡片：立即從 ipadCardList 與畫布中移除，不需重新整理立即生效
  const onCardDeleted = useCallback(
    (id: string) => {
      notifyCardDeleted(id);
      boardRef.current?.removeCard(id);
      setIpadCardList((prev) => prev.filter((item) => item.id !== id));
      setSelected(null);
      setCenterEditing(false);
      void refreshTags();
      void refreshBoards();
      void refreshIpadCards();
      bump();
    },
    [refreshBoards, refreshIpadCards, refreshTags, bump],
  );

  const onLinkDeleted = useCallback(
    (sourceId: string, targetId: string, relationType?: RelationType) => {
      boardRef.current?.removeLink(sourceId, targetId, relationType);
      bump();
    },
    [bump],
  );

  const onLinkAdded = useCallback(
    (sourceId: string, targetId: string, extra?: Partial<BoardLink>) => {
      boardRef.current?.addLink(sourceId, targetId, extra);
      bump();
    },
    [bump],
  );

  const onNoteChanged = useCallback((noteId: string, patch: { text?: string; color?: string }) => {
    boardRef.current?.updateNote(noteId, patch);
  }, []);

  const onLiteratureChanged = useCallback((litId: string, patch: LiteraturePatch) => {
    boardRef.current?.updateLiterature(litId, patch);
    setLiteratureTick((n) => n + 1);
  }, []);

  const onCenterLiteratureChanged = useCallback(
    (litId: string, patch: LiteraturePatch) => {
      onLiteratureChanged(litId, patch);
      setCenterSaveTick((n) => n + 1);
    },
    [onLiteratureChanged],
  );

  const onLiteratureDeleted = useCallback(
    (litId: string) => {
      boardRef.current?.removeLiterature(litId);
      // 只清 selected 會讓 centerEditing 卡在 true（工具列隱藏、白板 inactive），與 onCardDeleted 一致兩個都重設
      if (selected === `lit:${litId}`) {
        setSelected(null);
        setCenterEditing(false);
      }
    },
    [selected],
  );

  const onLiteratureRemovedFromBoard = useCallback((litId: string) => {
    boardRef.current?.removeLiterature(litId);
    setSelected((cur) => (cur === `lit:${litId}` ? null : cur));
    setCenterEditing(false);
    setViewMode("board");
  }, []);

  // 白板上新增文獻：文獻已由 LiteraturePicker 建立，這裡放上白板後開中央編輯（與雙擊文獻節點同一條路）。
  // 放上失敗時不開編輯，並明講文獻已建立，避免使用者不知道文獻庫多了一份文獻
  const onLiteratureCreated = useCallback(
    async (litId: string) => {
      const placed = await boardRef.current?.addLiterature(litId);
      if (placed) {
        openCardInCenter(`lit:${litId}`);
      } else {
        report(new Error("文獻已建立，但沒有放上白板；可到文獻庫找到它"), "新增文獻");
      }
    },
    [openCardInCenter, report],
  );

  const onTagsChanged = useCallback(() => {
    void refreshTags();
    void refreshIpadCards();
    // 靈感筆記（note:）與文獻（lit:）不是卡片，cardTitle 一定失敗；不排除會把正在編輯的它們關掉
    if (selected && !selected.startsWith("note:") && !selected.startsWith("lit:")) {
      void api.cardTitle(selected).catch(() => {
        setSelected(null);
        setCenterEditing(false);
      });
    }
    if (previewCardId) {
      void api.cardTitle(previewCardId).catch(() => setPreviewCardId(null));
    }
    bump(); // 標籤組織或同步覆蓋完成：重新取得卡片與畫布狀態
  }, [refreshTags, refreshIpadCards, selected, previewCardId, bump]);

  if (!booted) return <div className="boot">載入中…</div>;

  // 日誌、行動軌跡與 3D 解剖視圖自帶完整版面，整頁接管中央與右欄
  const showRight =
    rightOpen && viewMode !== "daily" && viewMode !== "activity" && viewMode !== "anatomy";
  const showLeft = leftOpen && viewMode !== "anatomy";

  // 左側收合時的展開／主題按鈕：桌面版放進頂欄（在版面流內），獨立模式沒有頂欄，仍浮在左上角
  const collapsedBar = leftOpen || viewMode === "anatomy" ? null : (
    <div className="left-collapsed-bar" role="toolbar" aria-label="左側面板控制">
      <button
        type="button"
        className="icon-btn"
        onClick={toggleLeft}
        aria-label="展開左側面板"
        title="展開左側面板"
      >
        ▶
      </button>
      <button
        type="button"
        className="icon-btn"
        onClick={toggleTheme}
        aria-label={theme === "dark" ? "切換至淺色模式" : "切換至深色模式"}
        title={theme === "dark" ? "切換至淺色模式" : "切換至深色模式"}
      >
        {theme === "dark" ? (
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="3" />
            <line x1="8" y1="1.5" x2="8" y2="3" />
            <line x1="8" y1="13" x2="8" y2="14.5" />
            <line x1="1.5" y1="8" x2="3" y2="8" />
            <line x1="13" y1="8" x2="14.5" y2="8" />
            <line x1="3.4" y1="3.4" x2="4.5" y2="4.5" />
            <line x1="11.5" y1="11.5" x2="12.6" y2="12.6" />
            <line x1="12.6" y1="3.4" x2="11.5" y2="4.5" />
            <line x1="4.5" y1="11.5" x2="3.4" y2="12.6" />
          </svg>
        ) : (
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M13.2 10.2A5.5 5.5 0 0 1 5.8 2.8a5.5 5.5 0 1 0 7.4 7.4Z" />
          </svg>
        )}
      </button>
    </div>
  );

  // 切換視圖一律同時關掉中央編輯，所以切換列在任何狀態下都能顯示在同一個位置
  const switchView = (mode: ViewMode) => {
    setViewMode(mode);
    setCenterEditing(false);
    if (mode === "board") setFilter({});
  };

  const changeBoard = (id: string | null) => {
    if (id !== boardId) setSelected((cur) => (cur?.startsWith("note:") ? null : cur));
    setBoardId(id);
  };

  return (
    <CardOpenProvider onOpenCard={openCardPreview}>
      <div
        className={`app${showLeft ? "" : " left-closed"}${showRight ? "" : " right-closed"}${showBoardUi ? "" : " standalone"}`}
        style={{
          gridTemplateColumns: `${showLeft ? "260px" : "0px"} 1fr${showRight ? ` ${rightWidth}px` : ""}`,
        }}
      >
        <LeftPanel
          boards={boards}
          boardId={boardId}
          tags={tags}
          unclassifiedCount={unclassified}
          inboxCount={inboxCount}
          filter={filter}
          isSearchTab={showRight && tab === "search"}
          theme={theme}
          onToggleTheme={toggleTheme}
          onToggleCollapse={toggleLeft}
          onSelectBoard={(id) => {
            changeBoard(id);
            setViewMode("board");
            setCenterEditing(false);
            setFilter({});
          }}
          onBoardsChanged={refreshBoards}
          onOpenLiterature={() => openLiterature()}
          literatureOpen={viewMode === "literature"}
          onOpenDaily={() => {
            setViewMode("daily");
            setCenterEditing(false);
          }}
          dailyOpen={viewMode === "daily"}
          onOpenGraph={() => {
            setViewMode("graph");
            setCenterEditing(false);
          }}
          graphOpen={viewMode === "graph"}
          onOpenMindmap={() => {
            setViewMode("mindmap");
            setCenterEditing(false);
          }}
          mindmapOpen={viewMode === "mindmap"}
          onOpenSketch={() => {
            setViewMode("sketch");
            setCenterEditing(false);
          }}
          sketchOpen={viewMode === "sketch"}
          onOpenAnatomy={
            auxFeaturesUnlocked
              ? () => {
                  setViewMode("anatomy");
                  setCenterEditing(false);
                }
              : undefined
          }
          anatomyOpen={viewMode === "anatomy"}
          showBoardUi={showBoardUi}
          boardUiMode={boardUiMode}
          onChangeBoardUiMode={handleChangeBoardUiMode}
          auxFeaturesUnlocked={auxFeaturesUnlocked}
          onFilter={(f) => {
            setFilter(f);
            setViewMode("cards");
            setCenterEditing(false);
          }}
          onTagsChanged={onTagsChanged}
          report={report}
        />
        <main className="center">
          {!showBoardUi && collapsedBar}

          {showBoardUi && (
            <div className="center-topbar" data-view={viewMode}>
              {collapsedBar}
              <div
                className="view-switch"
                role="group"
                aria-label="視圖模式切換"
              >
                <button
                  className={viewMode === "board" ? "on" : ""}
                  onClick={() => switchView("board")}
                  title="白板畫布（手動排列卡片與專題推理）"
                >
                  白板畫布
                </button>
                <button
                  className={viewMode === "cards" ? "on" : ""}
                  onClick={() => switchView("cards")}
                  title="卡片冊模式（列表瀏覽、批次歸檔與收件夾整理）"
                >
                  卡片冊
                </button>
                <button
                  className={viewMode === "daily" ? "on" : ""}
                  onClick={() => switchView("daily")}
                  title="今日總結（先盲寫，再對照今天動過的卡片）"
                >
                  今日總結
                </button>
                {!isDexie && (
                  <button
                    className={viewMode === "activity" ? "on" : ""}
                    onClick={() => switchView("activity")}
                    title="行動軌跡（貢獻熱力圖、本週節奏與知識庫結構趨勢）"
                  >
                    行動軌跡
                  </button>
                )}
              </div>
              {!centerEditing && viewMode === "board" && boardId && (
                <div className="tools-dock">
                  <button
                    type="button"
                    className={`icon-btn${toolsOpen ? " on" : ""}`}
                    onClick={() => setToolsOpen((v) => !v)}
                    aria-label="畫布工具"
                    aria-expanded={toolsOpen}
                    title="畫布工具（定位、自動對齊）"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
                    </svg>
                  </button>
                  <div ref={setToolsSlot} className={`tools-slide${toolsOpen ? " open" : ""}`} />
                </div>
              )}
              {!centerEditing && viewMode === "board" && (
                <button
                  className="icon-btn"
                  onClick={() => void boardRef.current?.createGroup()}
                  aria-label="新增視覺分組框"
                  title="新增視覺分組框（若已選取多張卡片，會自動將它們框入同一群組）"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeDasharray="2.5 2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="2" y="2.5" width="12" height="11" rx="2" />
                  </svg>
                </button>
              )}
              {!centerEditing && viewMode === "board" && boardId && (
                <button
                  className="icon-btn"
                  onClick={() => void boardRef.current?.createNote()}
                  aria-label="新增靈感筆記"
                  title="新增靈感筆記（只存在這塊白板的純文字便利貼；可再升級為卡片）"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 2.5h10v7.5l-3.5 3.5H3z" />
                    <path d="M9.5 13.5V10H13" />
                  </svg>
                </button>
              )}
              {!centerEditing && viewMode === "board" && boardId && (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void boardRef.current?.createSketchNode()}
                    aria-label="新增頭腦風暴分支格"
                    title="新增頭腦風暴分支格（獨立於靈感筆記與語意連結，可切換角色與分岔連線）"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="2" y="5" width="6" height="6" rx="1.5" />
                      <path d="M8 8h3M11 4.5v7M11 4.5h3M11 11.5h3" />
                    </svg>
                  </button>
                  <div className="sketch-template-menu-wrap">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setSketchMenuOpen((v) => !v)}
                      aria-label="插入心智圖範本"
                      aria-expanded={sketchMenuOpen}
                      title="一鍵插入心智圖範本（向右邏輯／向下階層／魚骨因果／中心發散）"
                    >
                      範
                    </button>
                    {sketchMenuOpen && (
                      <div className="sketch-template-menu">
                        {SKETCH_TEMPLATES.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            className="sketch-template-item"
                            onClick={() => {
                              setSketchMenuOpen(false);
                              void boardRef.current?.insertSketchTemplate(t.id);
                            }}
                          >
                            <strong>{t.label}</strong>
                            <span>{t.description}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
              {!isDexie && !centerEditing && viewMode === "board" && boardId && (
                <LiteraturePicker
                  onPick={(id) => void boardRef.current?.addLiterature(id)}
                  onCreated={(id) => void onLiteratureCreated(id)}
                  report={report}
                />
              )}
              <button
                className="icon-btn primary"
                onClick={() => void createCard()}
                aria-label="新增卡片"
                title="新增卡片"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2.5" y="2" width="11" height="12" rx="2" />
                  <line x1="8" y1="5.5" x2="8" y2="10.5" />
                  <line x1="5.5" y1="8" x2="10.5" y2="8" />
                </svg>
              </button>
              <button
                className="toggle-right"
                onClick={() => setRightOpen((o) => !o)}
                aria-label={rightOpen ? "收合右側面板" : "展開右側面板"}
                title={rightOpen ? "收合右側面板" : "展開右側面板"}
              >
                {rightOpen ? "▶" : "◀"}
              </button>
            </div>
          )}

          <div className="center-stage">
          {viewMode === "sketch" ? (
            <SketchWarehouseView
              boards={boards}
              rightOpen={rightOpen}
              onToggleRight={() => setRightOpen((o) => !o)}
              onSelectCard={showCardInContent}
              onBoardsChanged={refreshBoards}
              report={report}
              info={info}
            />
          ) : viewMode === "mindmap" ? (
            <MindMapOverview
              boards={boards}
              rightOpen={rightOpen}
              onToggleRight={() => setRightOpen((o) => !o)}
              onSelectCard={showCardInContent}
              onJumpBoardToCards={(targetBoardId) => {
                changeBoard(targetBoardId);
                setFilter({});
                setViewMode("cards");
                setCenterEditing(false);
              }}
              onBoardsChanged={refreshBoards}
              report={report}
              info={info}
            />
          ) : viewMode === "anatomy" && auxFeaturesUnlocked ? (
            <Suspense
              fallback={<div className="boot">載入 3D 解剖模組…</div>}
            >
              <LazyAnatomyPage
                onBackToBoard={() => switchView(showBoardUi ? "board" : "cards")}
                onOpenCard={openCardInCenter}
                editorOpen={centerEditing}
                cardSyncTick={version + centerSaveTick}
              />
            </Suspense>
          ) : showBoardUi && viewMode !== "cards" ? (
            <>
              <Board
                ref={boardRef}
                boardId={boardId}
                selectedCardId={selected}
                active={!centerEditing && viewMode === "board"}
                toolsSlot={toolsSlot}
                boards={boards}
                onSelectBoard={(id) => {
                  changeBoard(id);
                  setViewMode("board");
                  setCenterEditing(false);
                  setFilter({});
                }}
                onBoardsChanged={refreshBoards}
                onSelectCard={selectCard}
                onOpenCard={openCardInCenter}
                onLinksChanged={bump}
                onCountChanged={refreshBoards}
                report={report}
                info={info}
              />
              {!isDexie && !centerEditing && viewMode === "graph" && (
                <ConceptGraph
                  selectedTagId={filter.tagId}
                  version={version}
                  boards={boards}
                  onBoardsChanged={refreshBoards}
                  info={info}
                  onPreviewCard={showCardInContent}
                  onSelectTag={(tagId) => {
                    setFilter({ tagId });
                    setRightOpen(true);
                    setTab("search");
                  }}
                  report={report}
                />
              )}
              {!isDexie && viewMode === "literature" && (
                <LiteratureLibrary
                  version={version}
                  focusId={literatureFocusId}
                  onFocusConsumed={consumeLiteratureFocus}
                  onAddToBoard={(id) => void boardRef.current?.addLiterature(id)}
                  onEditInCenter={(id) => openCardInCenter(`lit:${id}`)}
                  literatureTick={literatureTick}
                  onChanged={onLiteratureChanged}
                  onDeleted={onLiteratureDeleted}
                  onOpenCard={openCardInCenter}
                  report={report}
                  info={info}
                />
              )}
              {viewMode === "daily" && (
                <DailyReview
                  version={version}
                  centerEditing={centerEditing}
                  onOpenCard={openCardInCenter}
                  report={report}
                  info={info}
                />
              )}
              {!isDexie && viewMode === "activity" && (
                <ActivityView
                  version={version}
                  centerEditing={centerEditing}
                  onOpenCard={openCardInCenter}
                  onOpenLiterature={openLiterature}
                  report={report}
                />
              )}
            </>
          ) : viewMode === "daily" ? (
            <DailyReview
              version={version}
              centerEditing={centerEditing}
              onOpenCard={openCardInCenter}
              report={report}
              info={info}
            />
          ) : (
            <IPadCardView
              cards={ipadCardList}
              selectedCardId={selected}
              boardId={boardId}
              boards={boards}
              filtered={!!(filter.tagId || filter.unclassified || filter.curationStatus)}
              tags={tags}
              rightOpen={rightOpen}
              onToggleRight={() => setRightOpen((o) => !o)}
              onBackToBoard={
                showBoardUi
                  ? () => {
                      setViewMode("board");
                      setFilter({});
                    }
                  : undefined
              }
              onSelectCard={selectCard}
              onOpenCard={openCardInCenter}
              onCreateCard={() => void createCard()}
              onRefresh={() => {
                void refreshTags();
                void refreshBoards();
                void refreshIpadCards();
              }}
              report={report}
              info={info}
            />
          )}

          {centerEditing && selected && (
            <div className="center-editor" role="region" aria-label="中央編輯視窗">
              <div
                className="center-editor-head"
                style={!showBoardUi || viewMode === "cards" ? { paddingRight: 16 } : undefined}
              >
                <button
                  onClick={closeCenterEditor}
                  title="返回（Esc）"
                >
                  ← 返回{viewMode === "daily" ? "今日總結" : viewMode === "activity" ? "行動軌跡" : viewMode === "anatomy" ? "3D 解剖" : !showBoardUi ? "卡片冊" : viewMode === "graph" ? "概念圖譜" : viewMode === "literature" ? "文獻庫" : "白板"}
                </button>
                <span className="muted">
                  {selected.startsWith("note:")
                    ? "靈感筆記編輯模式"
                    : selected.startsWith("lit:")
                      ? "文獻編輯模式"
                      : "卡片編輯模式"}
                  （按 Esc 返回{viewMode === "daily" ? "今日總結" : viewMode === "activity" ? "行動軌跡" : viewMode === "anatomy" ? "3D 解剖" : !showBoardUi ? "卡片冊" : viewMode === "literature" ? "文獻庫" : "白板"}）
                </span>
                {(!showBoardUi || viewMode === "cards") && viewMode !== "daily" && (
                  <button
                    type="button"
                    className="toggle-right"
                    style={{ marginLeft: "auto", padding: "0 10px" }}
                    onClick={() => setRightOpen((o) => !o)}
                    aria-label={rightOpen ? "收合右側面板" : "展開右側面板"}
                    title={rightOpen ? "收合右側面板" : "展開右側面板"}
                  >
                    {rightOpen ? "▶" : "◀"}
                  </button>
                )}
              </div>
              <div className="center-editor-body">
                <CardEditorPane
                  cardId={selected}
                  boardId={boardId}
                  tags={tags}
                  version={version}
                  initialSmartPaste={pendingSmartPaste}
                  onClearInitialSmartPaste={() => setPendingSmartPaste(null)}
                  initialFind={pendingFind}
                  onClearInitialFind={() => setPendingFind(null)}
                  onReturnToBoard={closeCenterEditor}
                  onSaved={onCenterSaved}
                  onCardDeleted={onCardDeleted}
                  onLinkAdded={onLinkAdded}
                  onSelectCard={openCardPreview}
                  onNoteChanged={onNoteChanged}
                  onLiteratureChanged={onCenterLiteratureChanged}
                  onLiteratureRemovedFromBoard={onLiteratureRemovedFromBoard}
                  onTagsChanged={onTagsChanged}
                  report={report}
                  info={info}
                />
              </div>
            </div>
          )}
          </div>
        </main>
      {showRight && (
          <RightPanel
            selectedCardId={selected}
            previewCardId={previewCardId}
            boardId={boardId}
            boardCardCount={boards.find((b) => b.id === boardId)?.card_count}
            centerEditing={centerEditing}
            centerSaveTick={centerSaveTick}
            tags={tags}
            filter={filter}
            version={version}
            tab={tab}
            hideContentTab={false}
            onResizeStart={startResize}
            onTab={setTab}
            onClearFilter={() => setFilter({})}
            onSelectCard={openCardInCenter}
            onPreviewCard={setPreviewCardId}
            onCreateCard={() => void createCard()}
            // 原因：void 會丟掉 Promise，推薦清單在加入完成前就重算；文獻在無白板畫布的視圖（如卡片冊）必須丟錯，BoardRecommend 才會 report，而不是默默失敗。
            onAddToBoard={addToBoard}
            onAddLiteratureToBoard={async (id) => {
              if (!boardRef.current) throw new Error("目前視圖沒有白板畫布，無法加入文獻；請先切回白板畫布");
              await boardRef.current.addLiterature(id);
            }}
            onSaved={onSaved}
            onCardDeleted={onCardDeleted}
            onLinkAdded={onLinkAdded}
            onLinkDeleted={onLinkDeleted}
            onNoteChanged={onNoteChanged}
            onLiteratureChanged={onLiteratureChanged}
            onLiteratureRemovedFromBoard={onLiteratureRemovedFromBoard}
            onAuxFeaturesChanged={handleAuxFeaturesChanged}
            onTagsChanged={onTagsChanged}
            onOpenBoard={(id) => {
              changeBoard(id);
              setViewMode("board");
              setCenterEditing(false);
            }}
            report={report}
            info={info}
          />
        )}
      </div>
      {(mediaPrefetch.active || mediaPrefetch.failed > 0 || mediaPrefetch.missing > 0) && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            right: 16,
            bottom: 16,
            zIndex: 9000,
            background: "var(--panel, #1e293b)",
            border: "1px solid var(--line, #475569)",
            borderRadius: 8,
            padding: "8px 12px",
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 10,
            boxShadow: "0 6px 20px rgba(0, 0, 0, 0.35)",
            maxWidth: 420,
          }}
        >
          <span>
            {mediaPrefetch.active
              ? `☁️ 背景補圖中：${mediaPrefetch.done} / ${mediaPrefetch.total}`
              : `⚠️ 背景補圖結束（完成 ${mediaPrefetch.done}/${mediaPrefetch.total}` +
                (mediaPrefetch.missing > 0 ? `、雲端缺檔 ${mediaPrefetch.missing}` : "") +
                (mediaPrefetch.failed > 0 ? `、失敗 ${mediaPrefetch.failed}` : "") +
                "）" +
                (mediaPrefetch.lastError ? `：${mediaPrefetch.lastError.slice(0, 80)}` : "")}
          </span>
          {mediaPrefetch.active ? (
            <button
              type="button"
              onClick={cancelBackgroundMediaPrefetch}
              style={{ fontSize: 11, padding: "2px 6px", flexShrink: 0 }}
            >
              取消
            </button>
          ) : (
            <button
              type="button"
              onClick={dismissMediaPrefetchStatus}
              style={{ fontSize: 11, padding: "2px 6px", flexShrink: 0 }}
            >
              關閉
            </button>
          )}
        </div>
      )}
      {!isDexie && (
        <ActivityReminderModal onActivityChanged={bump} report={report}/>
      )}
    </CardOpenProvider>
  );
}

