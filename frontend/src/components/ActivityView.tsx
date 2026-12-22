// @depends-on ../api.ts (getActivitySummary, getActivityFlashback)
// @depends-on ../App.tsx (在 viewMode === "activity" 時掛載；onOpenCard 為 openCardInCenter，onOpenLiterature 為 openLiterature)
// @depends-on ../styles.css (.activity-* 樣式與 --act-lv0..--act-lv4 色票變數)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { messageOf } from "../notify";
import { ActivityPlansPanel } from "./ActivityPlansPanel";
import type {
  ActivityDaySummary,
  ActivityEventItem,
  ActivityFlashbackResponse,
  ActivitySummaryResponse,
} from "../types";

type RangeDays = 90 | 182 | 365;
type LevelFilter = "all" | 1 | 2 | 3 | 4;

interface Props {
  version: number;
  centerEditing: boolean;
  onOpenCard(id: string): void;
  onOpenLiterature(id?: string): void;
  report(e: unknown, prefix?: string): void;
}

const WEEK_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

const EVENT_LABELS: Record<string, string> = {
  card_created: "新建卡片",
  literature_created: "新增文獻",
  journal_created: "寫下靈感日記",
  question_created: "提出新問題",
  card_edited: "實質編修卡片",
  literature_edited: "實質編修文獻",
  card_curated: "完成卡片整理",
  card_tagged: "標記分類標籤",
  literature_cited: "引用文獻出處",
  mindmap_edited: "整理心智圖結構",
  question_archived: "封存問題路徑",
  task_completed: "完成任務",
  routine_completed: "完成每日維持",
  link_created: "建立語意連結",
  link_confirmed: "確認假說連結",
  link_reason_added: "補寫連結理由",
  card_relation_set: "建立橋樑關係句",
  question_relation_created: "建立問題關聯",
  question_splitting: "拆解問題結構",
  question_concluded: "得出問題結論",
  plan_completed: "達成計畫",
  daily_review_done: "完成今日總結",
};

const VIA_LABELS: Record<string, string> = {
  note_promote: "便利貼升級",
  daily_convert: "日誌轉卡片",
  sync: "跨端同步",
  backfill: "歷史回填",
};

const LEVEL_NAMES: Record<1 | 2 | 3 | 4, string> = {
  1: "L1 捕捉",
  2: "L2 整理",
  3: "L3 連結",
  4: "L4 回想",
};

function StrokeIcon({ size = 14, children }: { size?: number; children: React.ReactNode }) {
  return (
    <svg
      className="ui-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function RefreshIcon({ size = 13 }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </StrokeIcon>
  );
}

function CodeIcon({ size = 13 }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </StrokeIcon>
  );
}

function ArrowUpRightIcon({ size = 13 }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <line x1="7" y1="17" x2="17" y2="7" />
      <polyline points="7 7 17 7 17 17" />
    </StrokeIcon>
  );
}

function ClockIcon({ size = 13 }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 14" />
    </StrokeIcon>
  );
}

function LayersIcon({ size = 13 }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </StrokeIcon>
  );
}

function parseIsoDayLocal(dayStr: string): Date {
  const [y, m, d] = dayStr.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function formatIsoDayLocal(dt: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function addDays(dayStr: string, delta: number): string {
  const d = parseIsoDayLocal(dayStr);
  d.setDate(d.getDate() + delta);
  return formatIsoDayLocal(d);
}

function mondayIndex(dayStr: string): number {
  return (parseIsoDayLocal(dayStr).getDay() + 6) % 7;
}

function fmtLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pct(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.round((num / den) * 100);
}

// 呈現層加權公式：權重不存進資料庫，僅在此計算熱力圖強度
function scoreDay(day: ActivityDaySummary | undefined, filter: LevelFilter): number {
  if (!day) return 0;
  if (filter === 1) return day.l1_count;
  if (filter === 2) return day.l2_count;
  if (filter === 3) return day.l3_count;
  if (filter === 4) return day.l4_count;
  let score = 0;
  for (const ev of day.events) {
    if (ev.level === 4) score += 5;
    else if (ev.level === 3) score += 4;
    else if (ev.level === 2) score += 2;
    else if (ev.meta?.via === "note_promote" || ev.meta?.via === "daily_convert") score += 2;
    else score += 1;
  }
  return score;
}

function computeQuantileThresholds(scores: number[]): [number, number, number] {
  const pos = scores.filter((s) => s > 0).sort((a, b) => a - b);
  if (pos.length === 0) return [1, 2, 3];
  const at = (q: number) => pos[Math.min(pos.length - 1, Math.floor((pos.length - 1) * q))];
  const p25 = Math.max(1, at(0.25));
  const p50 = Math.max(p25 + 1, at(0.5));
  const p75 = Math.max(p50 + 1, at(0.75));
  return [p25, p50, p75];
}

function scoreToLevel(score: number, thresholds: [number, number, number]): 0 | 1 | 2 | 3 | 4 {
  if (score <= 0) return 0;
  if (score <= thresholds[0]) return 1;
  if (score <= thresholds[1]) return 2;
  if (score <= thresholds[2]) return 3;
  return 4;
}

function eventTitleOf(ev: ActivityEventItem | { event_type: string; meta: Record<string, any> }): string {
  const m = ev.meta || {};
  if (typeof m.title === "string" && m.title.trim()) return m.title.trim();
  if (typeof m.source_title === "string" || typeof m.target_title === "string") {
    const a = (m.source_title || "（無標題）").trim();
    const b = (m.target_title || "（無標題）").trim();
    const rel = m.relation_type ? `（${m.relation_type}）` : "";
    return `${a} → ${b}${rel}`;
  }
  if (typeof m.card_title === "string" && typeof m.literature_title === "string") {
    return `${m.card_title || "（無標題）"} 引用「${m.literature_title || "（無標題文獻）"}」`;
  }
  if (typeof m.relation_type === "string" && m.relation_type) {
    return `關係類型：${m.relation_type}`;
  }
  return "";
}

function Sparkline({ values }: { values: (number | null)[] }) {
  const validCount = values.filter((v): v is number => v !== null).length;
  if (validCount < 2) {
    return <span className="activity-spark-empty">累積快照中</span>;
  }
  const w = 78;
  const h = 28;
  const padX = 3;
  const padY = 4;
  const segments: string[] = [];
  let cur: string[] = [];
  const stepX = values.length > 1 ? (w - padX * 2) / (values.length - 1) : 0;

  values.forEach((v, idx) => {
    if (v === null) {
      if (cur.length > 0) {
        segments.push(cur.join(" "));
        cur = [];
      }
      return;
    }
    const clamped = Math.max(0, Math.min(100, v));
    const x = padX + idx * stepX;
    const y = h - padY - (clamped / 100) * (h - padY * 2);
    cur.push(`${cur.length === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (cur.length > 0) segments.push(cur.join(" "));

  return (
    <svg
      className="activity-spark"
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      fill="none"
      aria-hidden="true"
    >
      {segments.map((d, idx) => (
        <path
          key={idx}
          d={d}
          stroke="var(--accent)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}

export function ActivityView({ version, centerEditing, onOpenCard, onOpenLiterature, report }: Props) {
  const [rangeDays, setRangeDays] = useState<RangeDays>(182);
  const [includeCodeSync, setIncludeCodeSync] = useState(false);
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");
  const [summary, setSummary] = useState<ActivitySummaryResponse | null>(null);
  const [flashback, setFlashback] = useState<ActivityFlashbackResponse | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    day: string;
    score: number;
    summary: ActivityDaySummary | undefined;
    x: number;
    y: number;
  } | null>(null);
  const [hoverWeekIdx, setHoverWeekIdx] = useState<number | null>(null);
  const heatmapWrapRef = useRef<HTMLDivElement>(null);

  const loadSeq = useRef(0);
  useEffect(() => {
    const my = ++loadSeq.current;
    setLoading(true);
    setLoadErr("");
    Promise.all([
      api.getActivitySummary({ days: rangeDays, include_code_sync: includeCodeSync }),
      api.getActivityFlashback(3),
    ])
      .then(([sumRes, fbRes]) => {
        if (my !== loadSeq.current) return;
        setSummary(sumRes);
        setFlashback(fbRes);
        setSelectedDay((prev) => {
          if (prev && sumRes.days.some((d) => d.day === prev)) return prev;
          const activeDays = sumRes.days.filter((d) => d.total_count > 0);
          return activeDays.length > 0
            ? activeDays[activeDays.length - 1].day
            : sumRes.current_logical_day;
        });
      })
      .catch((e) => {
        if (my !== loadSeq.current) return;
        setLoadErr(messageOf(e));
      })
      .finally(() => {
        if (my === loadSeq.current) setLoading(false);
      });
  }, [rangeDays, includeCodeSync, version, centerEditing, reloadTick]);

  const refreshRevisit = useCallback(() => {
    api
      .getActivityFlashback(3)
      .then((res) => setFlashback(res))
      .catch((e) => report(e, "重新抽取舊卡失敗"));
  }, [report]);

  const dayMap = useMemo(() => {
    const m = new Map<string, ActivityDaySummary>();
    for (const d of summary?.days ?? []) m.set(d.day, d);
    return m;
  }, [summary]);

  // 構建以週一為首列、週日為末列的二維週曆網格
  const calendar = useMemo(() => {
    if (!summary) return null;
    const today = summary.current_logical_day;
    const rawStart = addDays(today, -(rangeDays - 1));
    const gridStart = addDays(rawStart, -mondayIndex(rawStart));
    const gridEnd = addDays(today, 6 - mondayIndex(today));

    const weeks: {
      weekStart: string;
      monthLabel: string | null;
      cells: { day: string; inRange: boolean; isFuture: boolean; isToday: boolean; data?: ActivityDaySummary; score: number }[];
    }[] = [];

    let cur = gridStart;
    let prevMonth = "";
    const allScores: number[] = [];

    while (cur <= gridEnd) {
      const monthKey = cur.slice(0, 7);
      const monthLabel = monthKey !== prevMonth ? `${Number(cur.slice(5, 7))}月` : null;
      prevMonth = monthKey;

      const cells = [];
      for (let r = 0; r < 7; r++) {
        const dStr = addDays(cur, r);
        const isFuture = dStr > today;
        const inRange = dStr >= rawStart && !isFuture;
        const data = inRange ? dayMap.get(dStr) : undefined;
        const sc = inRange ? scoreDay(data, levelFilter) : 0;
        if (inRange && sc > 0) allScores.push(sc);
        cells.push({
          day: dStr,
          inRange,
          isFuture,
          isToday: dStr === today,
          data,
          score: sc,
        });
      }
      weeks.push({ weekStart: cur, monthLabel, cells });
      cur = addDays(cur, 7);
    }

    const thresholds = computeQuantileThresholds(allScores);
    return { weeks, thresholds, totalActiveDays: allScores.length };
  }, [summary, rangeDays, dayMap, levelFilter]);

  // 結構健康度迷你折線圖資料（依快照日序，不對缺日做內插）
  const sparkData = useMemo(() => {
    const snaps = (summary?.snapshots ?? []).slice(-14);
    const curatedSeries = snaps.map((s) => (s.total_cards > 0 ? pct(s.curated_cards, s.total_cards) : null));
    const linkedSeries = snaps.map((s) =>
      s.total_cards > 0 ? pct(s.total_cards - s.orphan_cards, s.total_cards) : null,
    );
    const confirmedSeries = snaps.map((s) => (s.total_links > 0 ? pct(s.confirmed_links, s.total_links) : null));
    return { curatedSeries, linkedSeries, confirmedSeries };
  }, [summary]);

  const activeDayDetail = selectedDay ? dayMap.get(selectedDay) : undefined;

  const openEntityTarget = (entityType: string, entityId: string) => {
    if (entityType === "card") {
      onOpenCard(entityId);
    } else if (entityType === "literature") {
      onOpenLiterature(entityId);
    } else if (entityType === "daily_stream") {
      onOpenCard(entityId);
    }
  };

  const canJumpEntity = (entityType: string) => entityType === "card" || entityType === "literature";

  const filterAttr = levelFilter === "all" ? "all" : `l${levelFilter}`;

  return (
    <div
      className="activity-view"
      role="region"
      aria-label="行動軌跡與知識庫成長統計"
    >
      <div className="activity-container">
        <header className="activity-header">
          <div className="activity-header-left">
            <h2 className="activity-title">行動軌跡</h2>
            {summary && (
              <span
                className="activity-cutoff-pill"
                title="凌晨 00:00 至 03:59 的寫作自動歸入前一晚邏輯日"
              >
                <ClockIcon
                  size={12}
                />
                邏輯日 {summary.current_logical_day}（04:00 換日）
              </span>
            )}
          </div>

          <div className="activity-header-right">
            <div
              className="view-switch"
              role="group"
              aria-label="統計時間範圍"
            >
              {(
                [
                  [90, "90 天"],
                  [182, "半年"],
                  [365, "一年"],
                ] as const
              ).map(([days, label]) => (
                <button
                  key={days}
                  type="button"
                  className={rangeDays === days ? "on" : ""}
                  onClick={() => setRangeDays(days)}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`activity-toggle-btn${includeCodeSync ? " on" : ""}`}
              aria-pressed={includeCodeSync}
              onClick={() => setIncludeCodeSync((v) => !v)}
              title="預設排除代碼檔案讀寫同步，僅呈現知識思考與筆記整理軌跡"
            >
              <CodeIcon
                size={13}
              />
              納入代碼同步
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={() => setReloadTick((n) => n + 1)}
              disabled={loading}
              aria-label="重新整理統計"
              title="重新整理統計"
            >
              <RefreshIcon
                size={14}
              />
            </button>
          </div>
        </header>

        {loadErr && (
          <div
            className="banner danger"
            role="alert"
          >
            載入行動軌跡失敗：{loadErr}
            <button
              type="button"
              onClick={() => setReloadTick((n) => n + 1)}
            >
              重試
            </button>
          </div>
        )}

        {!summary && !loadErr && <div className="empty">載入統計資料中…</div>}

        {summary && calendar && (
          <>
            {/* 主角一：短期抗鈍化 — 本週節奏與近 8 週對比 */}
            <section
              className="activity-hero-grid"
              aria-label="本週行動節奏"
            >
              <div className="activity-card activity-rhythm-card">
                <div className="activity-card-head">
                  <span className="activity-card-label">本週行動節奏</span>
                  <span className="muted activity-card-sub">
                    {summary.current_week.week_start} ～ {summary.current_week.week_end}
                  </span>
                </div>

                <div className="activity-rhythm-metric">
                  <span className="activity-big-num">{summary.current_week.action_days}</span>
                  <span className="activity-big-den">/ 7 天</span>
                  <span className="activity-rhythm-note">
                    {summary.current_week.action_days >= 5
                      ? "本週節奏穩定推進中"
                      : summary.current_week.action_days > 0
                        ? "有實質建卡、整理、連結或回想即計入行動日"
                        : "本週尚未開始，寫下一張卡片或今日總結即可點亮"}
                  </span>
                </div>

                <div
                  className="activity-week-pills"
                  role="group"
                  aria-label="本週每日行動狀態"
                >
                  {WEEK_LABELS.map((wLabel, idx) => {
                    const dStr = addDays(summary.current_week.week_start, idx);
                    const isFuture = dStr > summary.current_logical_day;
                    const isToday = dStr === summary.current_logical_day;
                    const dData = dayMap.get(dStr);
                    const active = Boolean(dData?.is_action_day);
                    const isSel = selectedDay === dStr;
                    return (
                      <button
                        key={dStr}
                        type="button"
                        disabled={isFuture}
                        onClick={() => setSelectedDay(dStr)}
                        className={`activity-day-pill${active ? " active" : ""}${isToday ? " today" : ""}${isFuture ? " future" : ""}${isSel ? " selected" : ""}`}
                        title={`${dStr}（週${wLabel}）${active ? "：已達成行動日" : isFuture ? "：尚未到來" : "：無實質行動"}`}
                      >
                        <span className="pill-wk">週{wLabel}</span>
                        <span className="pill-dt">{dStr.slice(5)}</span>
                        <span
                          className="pill-dots"
                          aria-hidden="true"
                        >
                          <i className={dData && dData.l1_count > 0 ? "on" : ""} />
                          <i className={dData && dData.l2_count > 0 ? "on" : ""} />
                          <i className={dData && dData.l3_count > 0 ? "on" : ""} />
                          <i className={dData && dData.l4_count > 0 ? "on" : ""} />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="activity-card activity-weeks-card">
                <div className="activity-card-head">
                  <span className="activity-card-label">近 8 週節奏對比</span>
                  <span className="muted activity-card-sub">
                    {hoverWeekIdx !== null && summary.recent_weeks[hoverWeekIdx]
                      ? `${summary.recent_weeks[hoverWeekIdx].week_start.slice(5)}：${summary.recent_weeks[hoverWeekIdx].action_days}/7 天`
                      : "每週一重置窗口"}
                  </span>
                </div>

                <div className="activity-bars-wrap">
                  <svg
                    className="activity-bars-svg"
                    viewBox="0 0 240 86"
                    role="img"
                    aria-label="近 8 週行動天數柱狀圖"
                  >
                    {/* 5/7 參考線 */}
                    <line
                      x1="6"
                      y1="22"
                      x2="234"
                      y2="22"
                      stroke="var(--line)"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                    {summary.recent_weeks.map((wk, idx) => {
                      const isCurrent = idx === summary.recent_weeks.length - 1;
                      const barW = 18;
                      const gap = 10;
                      const x = 10 + idx * (barW + gap);
                      const maxH = 56;
                      const h = wk.action_days > 0 ? Math.max(6, (wk.action_days / 7) * maxH) : 3;
                      const y = 66 - h;
                      return (
                        <g
                          key={wk.week_start}
                          onMouseEnter={() => setHoverWeekIdx(idx)}
                          onMouseLeave={() => setHoverWeekIdx(null)}
                          style={{ cursor: "pointer" }}
                        >
                          <rect
                            x={x}
                            y={10}
                            width={barW}
                            height={56}
                            rx={4}
                            fill="transparent"
                          />
                          <rect
                            x={x}
                            y={y}
                            width={barW}
                            height={h}
                            rx={4}
                            fill={
                              isCurrent
                                ? "var(--accent)"
                                : wk.action_days > 0
                                  ? "color-mix(in srgb, var(--accent) 42%, var(--line))"
                                  : "var(--line)"
                            }
                          />
                          <text
                            x={x + barW / 2}
                            y={80}
                            textAnchor="middle"
                            fontSize="9"
                            fill={isCurrent ? "var(--accent)" : "var(--muted)"}
                            fontWeight={isCurrent ? "700" : "400"}
                          >
                            {isCurrent ? "本週" : wk.week_start.slice(5)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>
            </section>

            {/* 計畫與任務雙窗口（日窗口／總計畫） */}
            <ActivityPlansPanel
              centerEditing={centerEditing}
              version={version}
              onActivityChanged={() => setReloadTick((n) => n + 1)}
              report={report}
            />

            {/* 主角二：長期看形狀 — 分位數貢獻熱力圖 ＋ 單日軌跡抽屜 */}
            <section
              className="activity-card activity-heatmap-card"
              data-ramp={filterAttr}
              aria-label="行動頻率熱力圖"
            >
              <div className="activity-heatmap-toolbar">
                <div
                  className="view-switch"
                  role="group"
                  aria-label="認知層級篩選"
                >
                  {(
                    [
                      ["all", "全部加權"],
                      [1, "L1 捕捉"],
                      [2, "L2 整理"],
                      [3, "L3 連結"],
                      [4, "L4 回想"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={String(val)}
                      type="button"
                      className={levelFilter === val ? "on" : ""}
                      onClick={() => setLevelFilter(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="activity-legend">
                  <span className="muted">區間內 {calendar.totalActiveDays} 天有紀錄</span>
                  <span className="muted">少</span>
                  <span
                    className="activity-legend-box lv-0"
                    title="無紀錄"
                  />
                  <span
                    className="activity-legend-box lv-1"
                    title="第 1 四分位（輕量）"
                  />
                  <span
                    className="activity-legend-box lv-2"
                    title="第 2 四分位（穩定）"
                  />
                  <span
                    className="activity-legend-box lv-3"
                    title="第 3 四分位（深入）"
                  />
                  <span
                    className="activity-legend-box lv-4"
                    title="第 4 四分位（高強度）"
                  />
                  <span className="muted">多</span>
                </div>
              </div>

              <div
                ref={heatmapWrapRef}
                className="activity-heatmap-scroll"
                onMouseLeave={() => setHoverInfo(null)}
              >
                <div className="activity-heatmap-matrix">
                  <div
                    className="activity-week-axis"
                    aria-hidden="true"
                  >
                    <span className="activity-month-spacer" />
                    <span>一</span>
                    <span />
                    <span>三</span>
                    <span />
                    <span>五</span>
                    <span />
                    <span>日</span>
                  </div>

                  <div className="activity-weeks-cols">
                    {calendar.weeks.map((wk) => (
                      <div
                        key={wk.weekStart}
                        className="activity-week-col"
                      >
                        <span className="activity-month-lbl">{wk.monthLabel ?? ""}</span>
                        {wk.cells.map((cell) => {
                          const lv = cell.inRange ? scoreToLevel(cell.score, calendar.thresholds) : 0;
                          const isSel = selectedDay === cell.day;
                          return (
                            <button
                              key={cell.day}
                              type="button"
                              disabled={!cell.inRange}
                              aria-label={`${cell.day}，${cell.data ? `${cell.data.total_count} 筆紀錄` : "無紀錄"}`}
                              className={`activity-cell lv-${lv}${cell.inRange ? "" : " out"}${cell.isToday ? " today" : ""}${isSel ? " selected" : ""}`}
                              onClick={() => cell.inRange && setSelectedDay(cell.day)}
                              onMouseEnter={(e) => {
                                if (!cell.inRange || !heatmapWrapRef.current) return;
                                const wrapRect = heatmapWrapRef.current.getBoundingClientRect();
                                const cellRect = e.currentTarget.getBoundingClientRect();
                                setHoverInfo({
                                  day: cell.day,
                                  score: cell.score,
                                  summary: cell.data,
                                  x: cellRect.left - wrapRect.left + cellRect.width / 2,
                                  y: cellRect.top - wrapRect.top,
                                });
                              }}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>

                {hoverInfo && (
                  <div
                    className="activity-tooltip"
                    style={{
                      left: Math.max(8, Math.min(hoverInfo.x - 95, (heatmapWrapRef.current?.clientWidth ?? 360) - 200)),
                      top: Math.max(4, hoverInfo.y - 62),
                    }}
                  >
                    <div className="activity-tooltip-head">
                      <strong>{hoverInfo.day}</strong>
                      <span>（週{WEEK_LABELS[mondayIndex(hoverInfo.day)]}）</span>
                    </div>
                    {hoverInfo.summary && hoverInfo.summary.total_count > 0 ? (
                      <div className="activity-tooltip-body">
                        <span>
                          共 {hoverInfo.summary.total_count} 項 · 強度 {hoverInfo.score}
                        </span>
                        <span className="muted">
                          L1:{hoverInfo.summary.l1_count} L2:{hoverInfo.summary.l2_count} L3:{hoverInfo.summary.l3_count} L4:{hoverInfo.summary.l4_count}
                        </span>
                      </div>
                    ) : (
                      <div className="muted">無行動紀錄</div>
                    )}
                  </div>
                )}
              </div>

              {/* 單日軌跡明細抽屜 */}
              {selectedDay && (
                <div className="activity-day-drawer">
                  <div className="activity-drawer-head">
                    <div className="activity-drawer-title">
                      <strong>{selectedDay}</strong>
                      <span className="muted">（週{WEEK_LABELS[mondayIndex(selectedDay)]}）</span>
                      {activeDayDetail?.is_action_day && (
                        <span className="activity-action-badge">行動日</span>
                      )}
                    </div>
                    <div className="activity-drawer-pills">
                      <span className="activity-lv-pill lv1">L1 捕捉 {activeDayDetail?.l1_count ?? 0}</span>
                      <span className="activity-lv-pill lv2">L2 整理 {activeDayDetail?.l2_count ?? 0}</span>
                      <span className="activity-lv-pill lv3">L3 連結 {activeDayDetail?.l3_count ?? 0}</span>
                      <span className="activity-lv-pill lv4">L4 回想 {activeDayDetail?.l4_count ?? 0}</span>
                    </div>
                  </div>

                  {!activeDayDetail || activeDayDetail.events.length === 0 ? (
                    <div className="activity-drawer-empty muted">
                      這一天沒有留下達標的行動軌跡。點擊上方任一有色方格可檢視當日做過的事。
                    </div>
                  ) : (
                    <ul className="activity-event-list">
                      {activeDayDetail.events.map((ev) => {
                        const titleText = eventTitleOf(ev);
                        const via = typeof ev.meta?.via === "string" ? VIA_LABELS[ev.meta.via] : null;
                        const subCount =
                          typeof ev.meta?.subtree_count === "number" && ev.meta.subtree_count > 0
                            ? `含 ${ev.meta.subtree_count} 個子問題`
                            : null;
                        const recallTag =
                          ev.event_type === "daily_review_done"
                            ? ev.meta?.has_recall
                              ? ev.meta?.peeked
                                ? "盲寫（用過提示）"
                                : "純盲寫完成"
                              : "直接對照完成"
                            : null;

                        return (
                          <li
                            key={ev.id}
                            className="activity-event-row"
                          >
                            <span className="activity-ev-time">{fmtLocalTime(ev.occurred_at)}</span>
                            <span className={`activity-ev-badge lv${ev.level}`}>{LEVEL_NAMES[ev.level]}</span>
                            <span className="activity-ev-action">{EVENT_LABELS[ev.event_type] ?? ev.event_type}</span>
                            {via && <span className="facet-badge">{via}</span>}
                            {recallTag && <span className="facet-badge">{recallTag}</span>}
                            {subCount && <span className="facet-badge">{subCount}</span>}
                            {ev.origin === "code_sync" && <span className="facet-badge">代碼同步</span>}
                            <span className="activity-ev-title">{titleText}</span>
                            {canJumpEntity(ev.entity_type) && (
                              <button
                                type="button"
                                className="activity-jump-btn"
                                onClick={() => openEntityTarget(ev.entity_type, ev.entity_id)}
                                title="開啟檢視"
                              >
                                開啟
                                <ArrowUpRightIcon
                                  size={12}
                                />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </section>

            {/* 第三區：中季比例指標趨勢（有上限的比例，避免大數字鈍化） */}
            <section
              className="activity-health-grid"
              aria-label="知識庫結構健康度"
            >
              <div className="activity-card activity-kpi-card">
                <div className="activity-kpi-main">
                  <span className="activity-card-label">整理轉化率</span>
                  <div className="activity-kpi-val">
                    {pct(summary.stock.curated_cards, summary.stock.total_cards)}%
                  </div>
                  <span className="muted activity-kpi-sub">
                    已整理 {summary.stock.curated_cards} / {summary.stock.total_cards} 張
                  </span>
                </div>
                <Sparkline
                  values={sparkData.curatedSeries}
                />
              </div>

              <div className="activity-card activity-kpi-card">
                <div className="activity-kpi-main">
                  <span className="activity-card-label">知識連結率</span>
                  <div className="activity-kpi-val">
                    {pct(summary.stock.total_cards - summary.stock.orphan_cards, summary.stock.total_cards)}%
                  </div>
                  <span className="muted activity-kpi-sub">
                    尚有 {summary.stock.orphan_cards} 張孤立卡
                  </span>
                </div>
                <Sparkline
                  values={sparkData.linkedSeries}
                />
              </div>

              <div className="activity-card activity-kpi-card">
                <div className="activity-kpi-main">
                  <span className="activity-card-label">連結成熟度</span>
                  <div className="activity-kpi-val">
                    {pct(summary.stock.confirmed_links, summary.stock.total_links)}%
                  </div>
                  <span className="muted activity-kpi-sub">
                    含理由 {pct(summary.stock.reasoned_links, summary.stock.total_links)}%（{summary.stock.confirmed_links}/{summary.stock.total_links}）
                  </span>
                </div>
                <Sparkline
                  values={sparkData.confirmedSeries}
                />
              </div>

              <div className="activity-card activity-depth-card">
                <span className="activity-card-label">結構深度概覽</span>
                <div className="activity-depth-grid">
                  <div>
                    <span className="muted">橋樑關係句</span>
                    <strong>{summary.stock.relation_cards} 張</strong>
                  </div>
                  <div>
                    <span className="muted">已結論問題</span>
                    <strong>
                      {summary.stock.concluded_questions} / {summary.stock.total_questions}
                    </strong>
                  </div>
                  <div>
                    <span className="muted">今日總結完成</span>
                    <strong>{summary.stock.daily_reviews_done} 次</strong>
                  </div>
                  <div>
                    <span className="muted">文獻引用覆蓋</span>
                    <strong>{pct(summary.stock.cited_literature, summary.stock.total_literature)}%</strong>
                  </div>
                </div>
              </div>
            </section>

            {/* 第四區：時光回望 — 讓累積變成可再次遇見的資產 */}
            <section
              className="activity-flashback-grid"
              aria-label="時光回望"
            >
              <div className="activity-card">
                <div className="activity-card-head">
                  <span className="activity-card-label">往年今日</span>
                  <span className="muted activity-card-sub">{summary.current_logical_day.slice(5)}</span>
                </div>
                {!flashback || flashback.on_this_day.length === 0 ? (
                  <p className="muted activity-flashback-empty">
                    尚未累積跨年同日紀錄；持續書寫後，明年今天會在此重逢當時的思考。
                  </p>
                ) : (
                  <ul className="activity-flashback-list">
                    {flashback.on_this_day.map((item) => (
                      <li
                        key={item.id}
                        className="activity-flashback-item"
                      >
                        <span className="facet-badge">{item.logical_day.slice(0, 4)}</span>
                        <span className="muted">{EVENT_LABELS[item.event_type] ?? item.event_type}</span>
                        <span className="activity-ev-title">{eventTitleOf(item)}</span>
                        {canJumpEntity(item.entity_type) && (
                          <button
                            type="button"
                            className="activity-jump-btn"
                            onClick={() => openEntityTarget(item.entity_type, item.entity_id)}
                          >
                            開啟
                            <ArrowUpRightIcon
                              size={12}
                            />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="activity-card">
                <div className="activity-card-head">
                  <span className="activity-card-label">
                    <LayersIcon
                      size={13}
                    />{" "}
                    隨機重溫舊卡
                  </span>
                  <button
                    type="button"
                    className="activity-revisit-btn"
                    onClick={refreshRevisit}
                    title="重新隨機抽取建立超過 14 天的舊卡片"
                  >
                    <RefreshIcon
                      size={12}
                    />
                    換一批
                  </button>
                </div>
                {!flashback || flashback.revisit_cards.length === 0 ? (
                  <p className="muted activity-flashback-empty">
                    目前尚無建立超過 14 天的實質卡片可供重溫。
                  </p>
                ) : (
                  <div className="activity-revisit-list">
                    {flashback.revisit_cards.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="activity-revisit-card"
                        onClick={() => onOpenCard(c.id)}
                      >
                        <div className="activity-revisit-head">
                          <strong>{c.title || "（無標題）"}</strong>
                          <span className="muted">{c.created_at.slice(0, 10)}</span>
                        </div>
                        <p className="activity-revisit-snippet">{c.snippet || "（無內文摘要）"}</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}