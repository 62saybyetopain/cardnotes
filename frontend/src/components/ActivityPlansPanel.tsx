// @depends-on ../api.ts (listActivityPlans／createActivityPlan／patchActivityPlan／resetActivityPlan／resetAllActivityPlans／deleteActivityPlan／createActivityTask／patchActivityTask／deleteActivityTask)
// @depends-on ./ActivityView.tsx (掛載於行動軌跡頁內；onActivityChanged 通知主視圖重載熱力圖與本週節奏)
// @depends-on ../styles.css (.act-plans-*／.act-task-*／.act-plan-* 樣式)
// @depends-on ./ActivityReminderModal.tsx (派發 cardnote:reminders-changed 通知全站提醒彈窗立即重查)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { messageOf } from "../notify";
import type {
  ActivityPlan,
  ActivityPlansResponse,
  ActivityRoutine,
  ActivityTask,
  PlanHorizon,
  TaskCadence,
} from "../types";

type WindowTab = "day" | "master";

interface Props {
  version: number;
  centerEditing: boolean;
  onActivityChanged(): void;
  report(e: unknown, prefix?: string): void;
}

const HORIZON_ORDER: readonly PlanHorizon[] = ["short", "mid", "long"];
const HORIZON_LABELS: Record<PlanHorizon, string> = {
  short: "短期任務",
  mid: "中期計畫",
  long: "長期計畫",
};
const HORIZON_SHORT: Record<PlanHorizon, string> = {
  short: "短期",
  mid: "中期",
  long: "長期",
};
const CADENCE_ORDER: readonly TaskCadence[] = ["month", "week", "day"];
const CADENCE_LABELS: Record<TaskCadence, string> = {
  month: "月任務",
  week: "週任務",
  day: "日任務",
};

function SvgIcon({ size = 13, children }: { size?: number; children: React.ReactNode }) {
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

function CheckIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <polyline points="20 6 9 17 4 12" />
    </SvgIcon>
  );
}

function PlusIcon({ size = 13 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </SvgIcon>
  );
}

function ChevronIcon({ open, size = 13 }: { open: boolean; size?: number }) {
  return (
    <SvgIcon size={size}>
      {open ? <polyline points="6 9 12 15 18 9" /> : <polyline points="9 6 15 12 9 18" />}
    </SvgIcon>
  );
}

function RotateIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <polyline points="1 4 1 10 7 10" />
      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </SvgIcon>
  );
}

function ArchiveIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <polyline points="21 8 21 21 3 21 3 8" />
      <rect x="1" y="3" width="22" height="5" />
      <line x1="10" y1="12" x2="14" y2="12" />
    </SvgIcon>
  );
}

function TrashIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </SvgIcon>
  );
}

function CalendarIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
      <line x1="16" y1="2" x2="16" y2="6" />
      <line x1="8" y1="2" x2="8" y2="6" />
      <line x1="3" y1="10" x2="21" y2="10" />
    </SvgIcon>
  );
}

function TargetIcon({ size = 13 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.5" />
    </SvgIcon>
  );
}

function ForwardIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <polyline points="13 17 18 12 13 7" />
      <polyline points="6 17 11 12 6 7" />
    </SvgIcon>
  );
}

function SlashIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <circle
        cx="12"
        cy="12"
        r="9"
      />
      <line
        x1="5.6"
        y1="5.6"
        x2="18.4"
        y2="18.4"
      />
    </SvgIcon>
  );
}

function BellIcon({ size = 12 }: { size?: number }) {
  return (
    <SvgIcon size={size}>
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </SvgIcon>
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toDatetimeLocalValue(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

function fromDatetimeLocalValue(val: string): string | null {
  const clean = val.trim();
  if (!clean) return null;
  const dt = new Date(clean);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

function localDayTimeToIso(dayStr: string, timeStr: string): string | null {
  const d = dayStr.trim();
  const t = timeStr.trim();
  if (!d || !t) return null;
  return fromDatetimeLocalValue(`${d}T${t}`);
}

function defaultTaskRemindLocal(t: ActivityTask, curLogicalDay?: string): string {
  if (t.remind_at) return toDatetimeLocalValue(t.remind_at);
  const now = new Date();
  const next = new Date(now.getTime() + 60 * 60_000);
  next.setMinutes(0, 0, 0);
  const baseDay = t.cadence === "day" ? t.period_key : (curLogicalDay || `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`);
  const todayLocal = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timePart = baseDay > todayLocal ? "09:00" : `${pad2(next.getHours())}:00`;
  return `${baseDay}T${timePart}`;
}

function formatRemindShort(iso: string, curLogicalDay?: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  const datePart = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  const timePart = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  if (curLogicalDay && datePart === curLogicalDay) return timePart;
  return `${pad2(dt.getMonth() + 1)}/${pad2(dt.getDate())} ${timePart}`;
}

function notifyRemindersChanged(): void {
  window.dispatchEvent(new Event("cardnote:reminders-changed"));
}

function maybeRequestNotificationPermission(onResult?: (perm: NotificationPermission) => void): void {
  if (typeof Notification === "undefined") return;
  if (Notification.permission === "default") {
    void Notification.requestPermission().then((p) => onResult?.(p));
  }
}

function shiftDay(dayStr: string, delta: number): string {
  const [y, m, d] = dayStr.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + delta);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1 + delta, 1);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`;
}

function isoWeekKeyFromDate(d: Date): string {
  const tmp = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayNum = (tmp.getDay() + 6) % 7;
  tmp.setDate(tmp.getDate() - dayNum + 3);
  const firstThu = new Date(tmp.getFullYear(), 0, 4);
  const firstDayNum = (firstThu.getDay() + 6) % 7;
  firstThu.setDate(firstThu.getDate() - firstDayNum + 3);
  const week = 1 + Math.round((tmp.getTime() - firstThu.getTime()) / (7 * 86400000));
  return `${tmp.getFullYear()}-W${pad2(week)}`;
}

function shiftIsoWeek(weekStr: string, deltaWeeks: number): string {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekStr);
  if (!m) return weekStr;
  const year = Number(m[1]);
  const wk = Number(m[2]);
  const jan4 = new Date(year, 0, 4);
  const jan4Dow = (jan4.getDay() + 6) % 7;
  const monWeek1 = new Date(year, 0, 4 - jan4Dow);
  monWeek1.setDate(monWeek1.getDate() + (wk - 1 + deltaWeeks) * 7);
  return isoWeekKeyFromDate(monWeek1);
}

function nextPeriodOf(cadence: TaskCadence, periodKey: string): string {
  if (cadence === "day") return shiftDay(periodKey, 1);
  if (cadence === "week") return shiftIsoWeek(periodKey, 1);
  return shiftMonth(periodKey, 1);
}

function progressPct(done: number, todo: number): number {
  const total = done + todo;
  if (total <= 0) return 0;
  return Math.round((done / total) * 100);
}

interface PlanTaskDraft {
  cadence: TaskCadence;
  period: string;
  title: string;
  remind: string;
}

interface ResetDraft {
  planId: string;
  title: string;
  horizon: PlanHorizon;
  targetDay: string;
  carryOver: boolean;
}

export function ActivityPlansPanel({ version, centerEditing, onActivityChanged, report }: Props) {
  const [tab, setTab] = useState<WindowTab>("day");
  const [data, setData] = useState<ActivityPlansResponse | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // 日窗口狀態
  const [overdueOpen, setOverdueOpen] = useState(false);
  const [dayTitle, setDayTitle] = useState("");
  const [dayTaskDate, setDayTaskDate] = useState("");
  const [dayRemindTime, setDayRemindTime] = useState("");
  const [dayPlanId, setDayPlanId] = useState<string>("");
  const [rescheduleTaskId, setRescheduleTaskId] = useState<string | null>(null);
  const [rescheduleValue, setRescheduleValue] = useState("");
  const [remindEdit, setRemindEdit] = useState<{
    kind: "task" | "routine";
    id: string;
    value: string;
  } | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );

  // 總計畫窗口狀態
  const [newPlanTitle, setNewPlanTitle] = useState("");
  const [newPlanHorizon, setNewPlanHorizon] = useState<PlanHorizon>("short");
  const [newPlanTargetDay, setNewPlanTargetDay] = useState("");
  const [expandedPlans, setExpandedPlans] = useState<Set<string>>(new Set());
  const [planDrafts, setPlanDrafts] = useState<Record<string, PlanTaskDraft>>({});
  const [routineDrafts, setRoutineDrafts] = useState<Record<string, string>>({});
  const [routineRemindDrafts, setRoutineRemindDrafts] = useState<Record<string, string>>({});
  const [resetDraft, setResetDraft] = useState<ResetDraft | null>(null);

  const loadSeq = useRef(0);
  useEffect(() => {
    const my = ++loadSeq.current;
    setLoadErr("");
    api
      .listActivityPlans()
      .then((res) => {
        if (my !== loadSeq.current) return;
        setData(res);
      })
      .catch((e) => {
        if (my !== loadSeq.current) return;
        setLoadErr(messageOf(e));
      });
  }, [version, centerEditing, reloadTick]);

  const refresh = useCallback(
    (notifySummary = false) => {
      setReloadTick((n) => n + 1);
      notifyRemindersChanged();
      if (notifySummary) onActivityChanged();
    },
    [onActivityChanged],
  );

  const activePlans = useMemo(() => (data?.plans ?? []).filter((p) => p.status === "active"), [data]);
  const closedPlans = useMemo(() => (data?.plans ?? []).filter((p) => p.status !== "active"), [data]);

  const todayTasks = useMemo(() => {
    if (!data) return [];
    return data.tasks.filter(
      (t) => t.cadence === "day" && t.period_key === data.current_logical_day && t.status !== "dropped",
    );
  }, [data]);

  const upcomingDayTasks = useMemo(() => {
    if (!data) return [];
    return data.tasks.filter(
      (t) =>
        t.cadence === "day" &&
        t.period_key > data.current_logical_day &&
        t.status === "todo" &&
        t.plan_status !== "archived",
    );
  }, [data]);

  const currentWeekTasks = useMemo(() => {
    if (!data) return [];
    return data.tasks.filter(
      (t) =>
        t.cadence === "week" &&
        t.period_key === data.current_week &&
        t.status !== "dropped" &&
        t.plan_status !== "archived",
    );
  }, [data]);

  const currentMonthTasks = useMemo(() => {
    if (!data) return [];
    return data.tasks.filter(
      (t) =>
        t.cadence === "month" &&
        t.period_key === data.current_month &&
        t.status !== "dropped" &&
        t.plan_status !== "archived",
    );
  }, [data]);

  const standaloneTasks = useMemo(
    () => (data?.tasks ?? []).filter((t) => t.plan_id === null && t.status !== "dropped"),
    [data],
  );

  const tasksByPlan = useMemo(() => {
    const map = new Map<string, ActivityTask[]>();
    for (const t of data?.tasks ?? []) {
      if (!t.plan_id) continue;
      const list = map.get(t.plan_id) ?? [];
      list.push(t);
      map.set(t.plan_id, list);
    }
    return map;
  }, [data]);

  const activeRoutines = useMemo(
    () => (data?.routines ?? []).filter((r) => r.archived_at === null && r.plan_status === "active"),
    [data],
  );

  const routinesByPlan = useMemo(() => {
    const map = new Map<string, ActivityRoutine[]>();
    for (const r of data?.routines ?? []) {
      const list = map.get(r.plan_id) ?? [];
      list.push(r);
      map.set(r.plan_id, list);
    }
    return map;
  }, [data]);

  const defaultPeriodFor = (cadence: TaskCadence): string => {
    if (!data) return "";
    if (cadence === "day") return data.current_logical_day;
    if (cadence === "week") return data.current_week;
    return data.current_month;
  };

  const getPlanDraft = (planId: string): PlanTaskDraft => {
    const existing = planDrafts[planId];
    if (existing) return existing;
    return { cadence: "day", period: defaultPeriodFor("day"), title: "", remind: "" };
  };

  const updatePlanDraft = (planId: string, patch: Partial<PlanTaskDraft>) => {
    setPlanDrafts((prev) => {
      const base = prev[planId] ?? { cadence: "day" as TaskCadence, period: defaultPeriodFor("day"), title: "", remind: "" };
      const next: PlanTaskDraft = { ...base, ...patch };
      if (patch.cadence && patch.cadence !== base.cadence) {
        if (patch.period === undefined) next.period = defaultPeriodFor(patch.cadence);
        if (patch.remind === undefined) next.remind = "";
      }
      return { ...prev, [planId]: next };
    });
  };

  const togglePlanExpand = (planId: string) => {
    setExpandedPlans((prev) => {
      const next = new Set(prev);
      if (next.has(planId)) next.delete(planId);
      else next.add(planId);
      return next;
    });
  };

  const handleAddTodayTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    const title = dayTitle.trim();
    if (!title) return;
    const targetDate = dayTaskDate.trim() || data.current_logical_day;
    const remindAt = dayRemindTime.trim() ? localDayTimeToIso(targetDate, dayRemindTime) : null;
    if (dayRemindTime.trim() && !remindAt) {
      report(new Error("提醒時間格式無效"), "新增日常任務失敗");
      return;
    }
    if (remindAt) maybeRequestNotificationPermission(setNotifPerm);
    setBusyKey("add-day");
    try {
      await api.createActivityTask({
        title,
        cadence: "day",
        period_key: targetDate,
        plan_id: dayPlanId || null,
        remind_at: remindAt,
      });
      setDayTitle("");
      setDayTaskDate("");
      setDayRemindTime("");
      refresh(false);
    } catch (err) {
      report(err, "新增日常任務失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newPlanTitle.trim();
    if (!title) return;
    setBusyKey("add-plan");
    try {
      const created = await api.createActivityPlan({
        title,
        horizon: newPlanHorizon,
        target_day: newPlanTargetDay.trim(),
      });
      setNewPlanTitle("");
      setNewPlanTargetDay("");
      setExpandedPlans((prev) => new Set(prev).add(created.id));
      refresh(false);
    } catch (err) {
      report(err, "建立計畫失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddPlanTask = async (e: React.FormEvent, planId: string) => {
    e.preventDefault();
    const draft = getPlanDraft(planId);
    const title = draft.title.trim();
    const period = draft.period.trim();
    if (!title || !period) return;
    const rawRemind = draft.remind.trim();
    let remindAt: string | null = null;
    if (rawRemind) {
      remindAt =
        draft.cadence === "day"
          ? localDayTimeToIso(period, rawRemind)
          : fromDatetimeLocalValue(rawRemind);
      if (!remindAt) {
        report(new Error("提醒時間格式無效"), "新增計畫任務失敗");
        return;
      }
      maybeRequestNotificationPermission(setNotifPerm);
    }
    setBusyKey(`add-pt-${planId}`);
    try {
      await api.createActivityTask({
        title,
        cadence: draft.cadence,
        period_key: period,
        plan_id: planId,
        remind_at: remindAt,
      });
      updatePlanDraft(planId, { title: "", remind: "" });
      refresh(false);
    } catch (err) {
      report(err, "新增計畫任務失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTask = async (t: ActivityTask) => {
    const nextStatus = t.status === "done" ? "todo" : "done";
    setBusyKey(`task-${t.id}`);
    try {
      await api.patchActivityTask(t.id, { status: nextStatus });
      refresh(nextStatus === "done");
    } catch (err) {
      report(err, "更新任務狀態失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleMoveTaskPeriod = async (t: ActivityTask, nextPeriod: string) => {
    const clean = nextPeriod.trim();
    if (!clean) return;
    setBusyKey(`task-${t.id}`);
    try {
      await api.patchActivityTask(t.id, { period_key: clean });
      setRescheduleTaskId(null);
      setRescheduleValue("");
      refresh(false);
    } catch (err) {
      report(err, "調整任務排期失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDropTask = async (t: ActivityTask) => {
    setBusyKey(`task-${t.id}`);
    try {
      await api.patchActivityTask(t.id, { status: "dropped" });
      refresh(false);
    } catch (err) {
      report(err, "放棄任務失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestoreTask = async (t: ActivityTask) => {
    setBusyKey(`task-${t.id}`);
    try {
      await api.patchActivityTask(t.id, { status: "todo" });
      refresh(false);
    } catch (err) {
      report(err, "恢復任務失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTask = async (t: ActivityTask) => {
    if (!window.confirm(`永久刪除任務「${t.title}」？若只是改道建議改用「放棄」保留紀錄。`)) return;
    setBusyKey(`task-${t.id}`);
    try {
      await api.deleteActivityTask(t.id);
      refresh(false);
    } catch (err) {
      report(err, "刪除任務失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCompletePlan = async (p: ActivityPlan) => {
    if (!window.confirm(`將計畫「${p.title}」標記為已達成？（將記入 L3 行動軌跡）`)) return;
    setBusyKey(`plan-${p.id}`);
    try {
      await api.patchActivityPlan(p.id, { status: "completed" });
      refresh(true);
    } catch (err) {
      report(err, "標記計畫達成失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleArchivePlan = async (p: ActivityPlan) => {
    if (!window.confirm(`封存計畫「${p.title}」？底下尚未完成的待辦將轉為已放棄，已完成紀錄維持保留。`)) return;
    setBusyKey(`plan-${p.id}`);
    try {
      await api.patchActivityPlan(p.id, { status: "archived" });
      refresh(false);
    } catch (err) {
      report(err, "封存計畫失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmResetPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetDraft) return;
    const title = resetDraft.title.trim();
    if (!title) return;
    setBusyKey(`plan-${resetDraft.planId}`);
    try {
      const res = await api.resetActivityPlan(resetDraft.planId, {
        title,
        horizon: resetDraft.horizon,
        target_day: resetDraft.targetDay.trim(),
        carry_over_todos: resetDraft.carryOver,
      });
      setResetDraft(null);
      setExpandedPlans((prev) => new Set(prev).add(res.new_plan.id));
      refresh(false);
    } catch (err) {
      report(err, "封存並重設計畫失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleResetAll = async () => {
    if (
      !window.confirm(
        "整體重設會將目前所有「進行中計畫」封存、所有未完成待辦標為「已放棄」，但保留全部已完成紀錄與熱力圖歷史。\n確定要重新開始嗎？",
      )
    ) {
      return;
    }
    setBusyKey("reset-all");
    try {
      await api.resetAllActivityPlans();
      setResetDraft(null);
      refresh(false);
    } catch (err) {
      report(err, "整體重設失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeletePlan = async (p: ActivityPlan) => {
    if (!window.confirm(`永久刪除計畫「${p.title}」？（底下任務會改為無所屬計畫，不會被刪除）`)) return;
    setBusyKey(`plan-${p.id}`);
    try {
      await api.deleteActivityPlan(p.id);
      refresh(false);
    } catch (err) {
      report(err, "刪除計畫失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddRoutine = async (e: React.FormEvent, planId: string) => {
    e.preventDefault();
    const title = (routineDrafts[planId] ?? "").trim();
    if (!title) return;
    const remindTime = (routineRemindDrafts[planId] ?? "").trim() || null;
    if (remindTime) maybeRequestNotificationPermission(setNotifPerm);
    setBusyKey(`add-rt-${planId}`);
    try {
      await api.createActivityRoutine({ plan_id: planId, title, remind_time: remindTime });
      setRoutineDrafts((prev) => ({ ...prev, [planId]: "" }));
      setRoutineRemindDrafts((prev) => ({ ...prev, [planId]: "" }));
      refresh(false);
    } catch (err) {
      report(err, "新增每日維持項失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveTaskRemind = async (t: ActivityTask, localVal: string) => {
    const iso = fromDatetimeLocalValue(localVal);
    if (!iso) {
      report(new Error("請選擇有效的提醒日期與時間"), "設定提醒失敗");
      return;
    }
    maybeRequestNotificationPermission(setNotifPerm);
    setBusyKey(`task-${t.id}`);
    try {
      await api.patchActivityTask(t.id, { remind_at: iso });
      setRemindEdit(null);
      refresh(false);
    } catch (err) {
      report(err, "設定任務提醒失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearTaskRemind = async (t: ActivityTask) => {
    setBusyKey(`task-${t.id}`);
    try {
      await api.patchActivityTask(t.id, { remind_at: null });
      setRemindEdit(null);
      refresh(false);
    } catch (err) {
      report(err, "清除任務提醒失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveRoutineRemind = async (r: ActivityRoutine, timeVal: string) => {
    const clean = timeVal.trim();
    if (!clean) return;
    maybeRequestNotificationPermission(setNotifPerm);
    setBusyKey(`rt-${r.id}`);
    try {
      await api.patchActivityRoutine(r.id, { remind_time: clean });
      setRemindEdit(null);
      refresh(false);
    } catch (err) {
      report(err, "設定每日提醒失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearRoutineRemind = async (r: ActivityRoutine) => {
    setBusyKey(`rt-${r.id}`);
    try {
      await api.patchActivityRoutine(r.id, { remind_time: null });
      setRemindEdit(null);
      refresh(false);
    } catch (err) {
      report(err, "清除每日提醒失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleRoutine = async (r: ActivityRoutine) => {
    if (!data) return;
    const nextDone = !r.done_today;
    setBusyKey(`rt-${r.id}`);
    try {
      await api.toggleActivityRoutine(r.id, { day: data.current_logical_day, done: nextDone });
      refresh(nextDone);
    } catch (err) {
      report(err, "更新每日維持狀態失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleArchiveRoutine = async (r: ActivityRoutine, archived: boolean) => {
    setBusyKey(`rt-${r.id}`);
    try {
      await api.patchActivityRoutine(r.id, { archived });
      refresh(false);
    } catch (err) {
      report(err, archived ? "停用每日維持項失敗" : "恢復每日維持項失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRoutine = async (r: ActivityRoutine) => {
    if (!window.confirm(`永久刪除每日維持項「${r.title}」與其打卡紀錄？若只是暫停建議改用「停用」。`)) return;
    setBusyKey(`rt-${r.id}`);
    try {
      await api.deleteActivityRoutine(r.id);
      refresh(false);
    } catch (err) {
      report(err, "刪除每日維持項失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const renderTaskRow = (
    t: ActivityTask,
    opts?: { showPlanBadge?: boolean; showPeriodBadge?: boolean; isOverdue?: boolean },
  ) => {
    const isBusy = busyKey === `task-${t.id}`;
    const isDone = t.status === "done";
    const isRescheduling = rescheduleTaskId === t.id;
    const isReminding = remindEdit?.kind === "task" && remindEdit.id === t.id;
    return (
      <li
        key={t.id}
        className={`act-task-row${isDone ? " done" : ""}`}
      >
        <button
          type="button"
          className={`act-check-btn${isDone ? " checked" : ""}`}
          disabled={isBusy}
          aria-pressed={isDone}
          aria-label={isDone ? `取消完成 ${t.title}` : `完成任務 ${t.title}`}
          onClick={() => void handleToggleTask(t)}
        >
          {isDone && <CheckIcon size={11} />}
        </button>

        <div className="act-task-main">
          <div className="act-task-title-line">
            <span className="act-task-title">{t.title}</span>
            {opts?.showPlanBadge && t.plan_title && (
              <span className="act-plan-chip">{t.plan_title}</span>
            )}
            {opts?.showPeriodBadge && <span className="act-period-chip">{t.period_key}</span>}
            {t.remind_at && (
              <span
                className={`act-remind-chip${t.remind_acked_at ? " acked" : ""}`}
                title={t.remind_acked_at ? "此提醒已確認" : `預約提醒：${toDatetimeLocalValue(t.remind_at).replace("T", " ")}`}
              >
                <BellIcon size={10} />
                {formatRemindShort(t.remind_at, data?.current_logical_day)}
              </span>
            )}
            {t.postpone_count > 0 && (
              <span
                className="act-postpone-chip"
                title={`原訂 ${t.original_period}`}
              >
                已延 {t.postpone_count} 次
              </span>
            )}
          </div>

          {!isDone && isReminding && (
            <div className="act-reschedule-bar">
              <input
                type="datetime-local"
                value={remindEdit.value}
                aria-label="選擇提醒日期與時間"
                onChange={(e) => setRemindEdit({ kind: "task", id: t.id, value: e.target.value })}
              />
              <button
                type="button"
                className="primary"
                disabled={isBusy || !remindEdit.value}
                onClick={() => void handleSaveTaskRemind(t, remindEdit.value)}
              >
                儲存
              </button>
              {t.remind_at && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleClearTaskRemind(t)}
                >
                  清除提醒
                </button>
              )}
              <button
                type="button"
                onClick={() => setRemindEdit(null)}
              >
                取消
              </button>
            </div>
          )}

          {isRescheduling && (
            <div className="act-reschedule-bar">
              {t.cadence === "day" ? (
                <input
                  type="date"
                  value={rescheduleValue}
                  aria-label="選擇新日期"
                  onChange={(e) => setRescheduleValue(e.target.value)}
                />
              ) : (
                <input
                  type="text"
                  value={rescheduleValue}
                  placeholder={t.cadence === "week" ? "YYYY-Www" : "YYYY-MM"}
                  aria-label="輸入新週期"
                  onChange={(e) => setRescheduleValue(e.target.value)}
                />
              )}
              <button
                type="button"
                className="primary"
                disabled={isBusy || !rescheduleValue.trim()}
                onClick={() => void handleMoveTaskPeriod(t, rescheduleValue)}
              >
                套用
              </button>
              <button
                type="button"
                onClick={() => {
                  setRescheduleTaskId(null);
                  setRescheduleValue("");
                }}
              >
                取消
              </button>
            </div>
          )}
        </div>

        <div className="act-task-actions">
          {opts?.isOverdue && data && (
            <button
              type="button"
              disabled={isBusy}
              title="移到今天（延期次數 +1）"
              onClick={() => void handleMoveTaskPeriod(t, data.current_logical_day)}
            >
              移到今天
            </button>
          )}
          {!isDone && (
            <button
              type="button"
              className={`act-mini-btn${t.remind_at ? " active" : ""}`}
              disabled={isBusy}
              title={t.remind_at ? "調整或清除預約提醒" : "設定預約提醒"}
              aria-label={t.remind_at ? `調整提醒 ${t.title}` : `設定提醒 ${t.title}`}
              onClick={() => {
                if (isReminding) {
                  setRemindEdit(null);
                } else {
                  setRescheduleTaskId(null);
                  setRescheduleValue("");
                  setRemindEdit({
                    kind: "task",
                    id: t.id,
                    value: defaultTaskRemindLocal(t, data?.current_logical_day),
                  });
                }
              }}
            >
              <BellIcon size={12} />
            </button>
          )}
          {!isDone && !opts?.isOverdue && (
            <button
              type="button"
              className="act-mini-btn"
              disabled={isBusy}
              title={t.cadence === "day" ? "延至明天" : t.cadence === "week" ? "延至下週" : "延至下月"}
              onClick={() => void handleMoveTaskPeriod(t, nextPeriodOf(t.cadence, t.period_key))}
            >
              <ForwardIcon size={12} />
            </button>
          )}
          {!isDone && (
            <button
              type="button"
              className="act-mini-btn"
              disabled={isBusy}
              title="指定新排期"
              onClick={() => {
                if (isRescheduling) {
                  setRescheduleTaskId(null);
                  setRescheduleValue("");
                } else {
                  setRemindEdit(null);
                  setRescheduleTaskId(t.id);
                  setRescheduleValue(
                    opts?.isOverdue && data ? data.current_logical_day : nextPeriodOf(t.cadence, t.period_key),
                  );
                }
              }}
            >
              <CalendarIcon size={12} />
            </button>
          )}
          {!isDone && (
            <button
              type="button"
              className="act-mini-btn"
              disabled={isBusy}
              title="放棄任務（不計入進度分母，保留紀錄）"
              onClick={() => void handleDropTask(t)}
            >
              <SlashIcon size={12} />
            </button>
          )}
          <button
            type="button"
            className="act-mini-btn danger-ghost"
            disabled={isBusy}
            title="永久刪除任務"
            aria-label={`刪除任務 ${t.title}`}
            onClick={() => void handleDeleteTask(t)}
          >
            <TrashIcon size={12} />
          </button>
        </div>
      </li>
    );
  };

  const todayDoneCount = todayTasks.filter((t) => t.status === "done").length;

  return (
    <section className="activity-card act-plans-panel" aria-label="目標計畫與任務清單">
      <div className="act-plans-head">
        <div className="act-plans-title-group">
          <span className="activity-card-label">
            <TargetIcon size={13} />
            計畫與任務
          </span>
          <div className="view-switch" role="tablist" aria-label="任務檢視窗口">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "day"}
              className={tab === "day" ? "on" : ""}
              onClick={() => setTab("day")}
            >
              日窗口
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "master"}
              className={tab === "master" ? "on" : ""}
              onClick={() => setTab("master")}
            >
              總計畫（{activePlans.length}）
            </button>
          </div>
        </div>

        <div className="act-plans-meta">
          {notifPerm === "default" && (
            <button
              type="button"
              className="act-ghost-btn"
              title="允許瀏覽器在背景跳出系統通知（站內彈窗不受影響）"
              onClick={() => maybeRequestNotificationPermission(setNotifPerm)}
            >
              <BellIcon size={11}/>
              開啟系統通知
            </button>
          )}
          {notifPerm === "denied" && (
            <span
              className="muted activity-card-sub"
              title="系統通知已被瀏覽器封鎖，請至網址列網站設定解除；站內預約彈窗仍會正常彈出"
            >
              系統通知已封鎖
            </span>
          )}
          {data && tab === "day" && (
            <span className="muted activity-card-sub">
              {data.current_logical_day}・已完成 {todayDoneCount} / {todayTasks.length}
            </span>
          )}
          {tab === "master" && (
            <button
              type="button"
              className="act-ghost-btn"
              disabled={busyKey === "reset-all"}
              onClick={() => void handleResetAll()}
              title="封存所有進行中計畫並清出未完成待辦，保留熱力圖歷史"
            >
              <RotateIcon size={12} />
              整體重設
            </button>
          )}
        </div>
      </div>

      {loadErr && (
        <div className="banner danger" role="alert">
          載入計畫與任務失敗：{loadErr}
          <button type="button" onClick={() => refresh(false)}>
            重試
          </button>
        </div>
      )}

      {!data && !loadErr && <div className="muted act-empty-hint">載入計畫與任務中…</div>}

      {data && tab === "day" && (
        <div className="act-day-window">
          {/* 前期未完待整理列（分岔 1 選項 A：不自動混進今天清單） */}
          {data.overdue_day_tasks.length > 0 && (
            <div className="act-overdue-box">
              <button
                type="button"
                className="act-overdue-toggle"
                aria-expanded={overdueOpen}
                onClick={() => setOverdueOpen((v) => !v)}
              >
                <ChevronIcon open={overdueOpen} size={13} />
                <span>前期未完（{data.overdue_day_tasks.length}）</span>
                <span className="muted">待決定移到今天、改期或放棄</span>
              </button>
              {overdueOpen && (
                <ul className="act-task-list">
                  {data.overdue_day_tasks.map((t) =>
                    renderTaskRow(t, { showPlanBadge: true, showPeriodBadge: true, isOverdue: true }),
                  )}
                </ul>
              )}
            </div>
          )}

          {/* 中／長期計畫的每日維持項（無逾期、以本週 N/7 天衡量） */}
          {activeRoutines.length > 0 && (
            <div className="act-routine-box">
              <div className="act-sub-label">
                每日維持（今日已完成 {activeRoutines.filter((r) => r.done_today).length}/{activeRoutines.length}）
              </div>
              <ul className="act-task-list">
                {activeRoutines.map((r) => {
                  const isBusy = busyKey === `rt-${r.id}`;
                  const isReminding = remindEdit?.kind === "routine" && remindEdit.id === r.id;
                  return (
                    <li
                      key={r.id}
                      className={`act-task-row${r.done_today ? " done" : ""}`}
                    >
                      <button
                        type="button"
                        className={`act-check-btn${r.done_today ? " checked" : ""}`}
                        disabled={isBusy}
                        aria-pressed={r.done_today}
                        aria-label={r.done_today ? `取消今日維持 ${r.title}` : `完成今日維持 ${r.title}`}
                        onClick={() => void handleToggleRoutine(r)}
                      >
                        {r.done_today && <CheckIcon size={11}/>}
                      </button>
                      <div className="act-task-main">
                        <div className="act-task-title-line">
                          <span className="act-task-title">{r.title}</span>
                          <span className="act-plan-chip">{r.plan_title}</span>
                          <span className="act-routine-week-chip">本週 {r.week_done_days}/7 天</span>
                          {r.remind_time && (
                            <span
                              className="act-remind-chip"
                              title={`每日 ${r.remind_time} 提醒`}
                            >
                              <BellIcon size={10}/>
                              每日 {r.remind_time}
                            </span>
                          )}
                        </div>
                        {isReminding && (
                          <div className="act-reschedule-bar">
                            <input
                              type="time"
                              value={remindEdit.value}
                              aria-label="每日提醒時刻"
                              onChange={(e) => setRemindEdit({ kind: "routine", id: r.id, value: e.target.value })}
                            />
                            <button
                              type="button"
                              className="primary"
                              disabled={isBusy || !remindEdit.value}
                              onClick={() => void handleSaveRoutineRemind(r, remindEdit.value)}
                            >
                              儲存
                            </button>
                            {r.remind_time && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleClearRoutineRemind(r)}
                              >
                                清除提醒
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setRemindEdit(null)}
                            >
                              取消
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="act-task-actions">
                        <button
                          type="button"
                          className={`act-mini-btn${r.remind_time ? " active" : ""}`}
                          disabled={isBusy}
                          title={r.remind_time ? "調整或清除每日提醒" : "設定每日提醒時刻"}
                          aria-label={r.remind_time ? `調整每日提醒 ${r.title}` : `設定每日提醒 ${r.title}`}
                          onClick={() =>
                            setRemindEdit(
                              isReminding
                                ? null
                                : { kind: "routine", id: r.id, value: r.remind_time ?? "21:00" },
                            )
                          }
                        >
                          <BellIcon size={12}/>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* 日常／單次任務快速新增（預設今日，可指定預計完成日） */}
          <form
            className="act-quick-form"
            onSubmit={(e) => void handleAddTodayTask(e)}
          >
            <input
              className="act-quick-input"
              value={dayTitle}
              placeholder="新增日常／單次任務（按 Enter 加入）…"
              aria-label="新增日常任務"
              onChange={(e) => setDayTitle(e.target.value)}
            />
            <input
              type="date"
              className="act-date-input"
              value={dayTaskDate || data.current_logical_day}
              title="預計完成日（預設今天）"
              aria-label="預計完成日"
              onChange={(e) => setDayTaskDate(e.target.value)}
            />
            <input
              type="time"
              className="act-time-input"
              value={dayRemindTime}
              title="預約提醒時刻（選填，搭配預計完成日）"
              aria-label="預約提醒時刻（選填）"
              onChange={(e) => setDayRemindTime(e.target.value)}
            />
            <select
              className="act-plan-select"
              value={dayPlanId}
              aria-label="所屬計畫（選填）"
              onChange={(e) => setDayPlanId(e.target.value)}
            >
              <option value="">日常任務（不綁定計畫）</option>
              {activePlans.map((p) => (
                <option key={p.id} value={p.id}>
                  [{HORIZON_SHORT[p.horizon]}] {p.title}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="primary act-submit-btn"
              disabled={busyKey === "add-day" || !dayTitle.trim()}
            >
              <PlusIcon size={13}/>
              新增
            </button>
          </form>

          {todayTasks.length === 0 ? (
            <div className="muted act-empty-hint">
              今天（{data.current_logical_day}）尚未排定日任務；在上方新增，或切至「總計畫」預先拆分。
            </div>
          ) : (
            <ul className="act-task-list">
              {todayTasks.map((t) => renderTaskRow(t, { showPlanBadge: true }))}
            </ul>
          )}

          {upcomingDayTasks.length > 0 && (
            <details className="act-fold-section">
              <summary>已排程的未來日常／日任務（{upcomingDayTasks.length}）</summary>
              <ul className="act-task-list">
                {upcomingDayTasks.map((t) =>
                  renderTaskRow(t, { showPlanBadge: true, showPeriodBadge: true }),
                )}
              </ul>
            </details>
          )}

          {(currentWeekTasks.length > 0 || currentMonthTasks.length > 0) && (
            <details className="act-fold-section">
              <summary>
                本週（{data.current_week}：{currentWeekTasks.length}）／本月（{data.current_month}：
                {currentMonthTasks.length}）任務參考
              </summary>
              <div className="act-ref-groups">
                {currentWeekTasks.length > 0 && (
                  <div className="act-ref-group">
                    <div className="act-sub-label">本週任務（{data.current_week}）</div>
                    <ul className="act-task-list">
                      {currentWeekTasks.map((t) => renderTaskRow(t, { showPlanBadge: true }))}
                    </ul>
                  </div>
                )}
                {currentMonthTasks.length > 0 && (
                  <div className="act-ref-group">
                    <div className="act-sub-label">本月任務（{data.current_month}）</div>
                    <ul className="act-task-list">
                      {currentMonthTasks.map((t) => renderTaskRow(t, { showPlanBadge: true }))}
                    </ul>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      )}

      {data && tab === "master" && (
        <div className="act-master-window">
          {/* 新增短／中／長期計畫 */}
          <form className="act-quick-form" onSubmit={(e) => void handleCreatePlan(e)}>
            <select
              className="act-horizon-select"
              value={newPlanHorizon}
              aria-label="計畫尺度"
              onChange={(e) => setNewPlanHorizon(e.target.value as PlanHorizon)}
            >
              <option value="short">短期</option>
              <option value="mid">中期</option>
              <option value="long">長期</option>
            </select>
            <input
              className="act-quick-input"
              value={newPlanTitle}
              placeholder="新增短／中／長期計畫名稱…"
              aria-label="新計畫名稱"
              onChange={(e) => setNewPlanTitle(e.target.value)}
            />
            <input
              type="date"
              className="act-date-input"
              value={newPlanTargetDay}
              title="目標日期（選填）"
              aria-label="目標日期（選填）"
              onChange={(e) => setNewPlanTargetDay(e.target.value)}
            />
            <button
              type="submit"
              className="primary act-submit-btn"
              disabled={busyKey === "add-plan" || !newPlanTitle.trim()}
            >
              <PlusIcon size={13} />
              新增計畫
            </button>
          </form>

          {activePlans.length === 0 ? (
            <div className="muted act-empty-hint">
              尚無進行中的短／中／長期計畫，在上方建立第一個方向即可拆分月／週／日任務。
            </div>
          ) : (
            <div className="act-horizon-groups">
              {HORIZON_ORDER.map((horizon) => {
                const groupPlans = activePlans.filter((p) => p.horizon === horizon);
                if (groupPlans.length === 0) return null;
                return (
                  <div key={horizon} className="act-horizon-group">
                    <div className="act-sub-label">
                      {HORIZON_LABELS[horizon]}（{groupPlans.length}）
                    </div>
                    <div className="act-plan-cards">
                      {groupPlans.map((plan) => {
                        const open = expandedPlans.has(plan.id);
                        const isBusy = busyKey === `plan-${plan.id}`;
                        const pct = progressPct(plan.done_count, plan.todo_count);
                        const planTasks = tasksByPlan.get(plan.id) ?? [];
                        const activePlanTasks = planTasks.filter((t) => t.status !== "dropped");
                        const droppedPlanTasks = planTasks.filter((t) => t.status === "dropped");
                        const draft = getPlanDraft(plan.id);
                        const isResetting = resetDraft?.planId === plan.id;

                        return (
                          <div key={plan.id} className="act-plan-card">
                            <div className="act-plan-row">
                              <button
                                type="button"
                                className="act-plan-toggle"
                                aria-expanded={open}
                                onClick={() => togglePlanExpand(plan.id)}
                              >
                                <ChevronIcon open={open} size={13} />
                                <strong className="act-plan-name">{plan.title}</strong>
                                {plan.target_day && (
                                  <span className="muted act-plan-target">目標 {plan.target_day}</span>
                                )}
                              </button>

                              <div className="act-plan-progress-wrap">
                                <div className="act-progress-track" aria-hidden="true">
                                  <div className="act-progress-fill" style={{ width: `${pct}%` }} />
                                </div>
                                <span className="act-progress-text">
                                  {plan.done_count}/{plan.done_count + plan.todo_count}（{pct}%）
                                </span>
                              </div>

                              <div className="act-plan-actions">
                                <button
                                  type="button"
                                  className="act-mini-text-btn"
                                  disabled={isBusy}
                                  title="標記計畫已達成（記入 L3 熱力圖）"
                                  onClick={() => void handleCompletePlan(plan)}
                                >
                                  <CheckIcon size={12} />
                                  達成
                                </button>
                                <button
                                  type="button"
                                  className="act-mini-text-btn"
                                  disabled={isBusy}
                                  title="封存目前計畫並重設為新計畫（保留舊進度快照）"
                                  onClick={() =>
                                    setResetDraft(
                                      isResetting
                                        ? null
                                        : {
                                            planId: plan.id,
                                            title: plan.title,
                                            horizon: plan.horizon,
                                            targetDay: plan.target_day,
                                            carryOver: plan.todo_count > 0,
                                          },
                                    )
                                  }
                                >
                                  <RotateIcon size={12} />
                                  重設
                                </button>
                                <button
                                  type="button"
                                  className="act-mini-btn"
                                  disabled={isBusy}
                                  title="封存計畫"
                                  onClick={() => void handleArchivePlan(plan)}
                                >
                                  <ArchiveIcon size={12} />
                                </button>
                              </div>
                            </div>

                            {/* 單一計畫封存並重設表單（分岔 2 選項 A） */}
                            {isResetting && resetDraft && (
                              <form className="act-reset-box" onSubmit={(e) => void handleConfirmResetPlan(e)}>
                                <div className="act-reset-title">
                                  封存舊計畫（保留 {plan.done_count} 項完成紀錄）並開立新計畫：
                                </div>
                                <div className="act-quick-form">
                                  <select
                                    className="act-horizon-select"
                                    value={resetDraft.horizon}
                                    onChange={(e) =>
                                      setResetDraft({ ...resetDraft, horizon: e.target.value as PlanHorizon })
                                    }
                                  >
                                    <option value="short">短期</option>
                                    <option value="mid">中期</option>
                                    <option value="long">長期</option>
                                  </select>
                                  <input
                                    className="act-quick-input"
                                    value={resetDraft.title}
                                    onChange={(e) => setResetDraft({ ...resetDraft, title: e.target.value })}
                                    placeholder="新計畫名稱"
                                  />
                                  <input
                                    type="date"
                                    className="act-date-input"
                                    value={resetDraft.targetDay}
                                    onChange={(e) => setResetDraft({ ...resetDraft, targetDay: e.target.value })}
                                  />
                                </div>
                                <div className="act-reset-footer">
                                  <label className="act-check-label">
                                    <input
                                      type="checkbox"
                                      checked={resetDraft.carryOver}
                                      disabled={plan.todo_count === 0}
                                      onChange={(e) =>
                                        setResetDraft({ ...resetDraft, carryOver: e.target.checked })
                                      }
                                    />
                                    帶走舊計畫底下 {plan.todo_count} 項未完成待辦（未勾選則歸入已放棄）
                                  </label>
                                  <div className="act-reset-btns">
                                    <button type="button" onClick={() => setResetDraft(null)}>
                                      取消
                                    </button>
                                    <button
                                      type="submit"
                                      className="primary"
                                      disabled={isBusy || !resetDraft.title.trim()}
                                    >
                                      確認封存並重設
                                    </button>
                                  </div>
                                </div>
                              </form>
                            )}

                            {/* 展開後：中／長期維持項 ＋ 月／週／日分層任務與新增表單 */}
                            {open && (
                              <div className="act-plan-body">
                                {(plan.horizon === "mid" || plan.horizon === "long") && (() => {
                                  const allPlanRoutines = routinesByPlan.get(plan.id) ?? [];
                                  const liveRoutines = allPlanRoutines.filter((r) => r.archived_at === null);
                                  const pausedRoutines = allPlanRoutines.filter((r) => r.archived_at !== null);
                                  const rtDraft = routineDrafts[plan.id] ?? "";
                                  return (
                                    <div className="act-plan-routines">
                                      <div className="act-cadence-lbl">
                                        每日維持項（重複維持・不計入結案進度・以本週 N/7 天衡量）
                                      </div>
                                      <form
                                        className="act-quick-form"
                                        onSubmit={(e) => void handleAddRoutine(e, plan.id)}
                                      >
                                        <input
                                          className="act-quick-input"
                                          value={rtDraft}
                                          placeholder={`為「${plan.title}」新增每日維持項（例：每日練習 10 分鐘）…`}
                                          aria-label="新增每日維持項"
                                          onChange={(e) =>
                                            setRoutineDrafts((prev) => ({ ...prev, [plan.id]: e.target.value }))
                                          }
                                        />
                                        <input
                                          type="time"
                                          className="act-time-input"
                                          value={routineRemindDrafts[plan.id] ?? ""}
                                          title="每日提醒時刻（選填）"
                                          aria-label="每日提醒時刻（選填）"
                                          onChange={(e) =>
                                            setRoutineRemindDrafts((prev) => ({ ...prev, [plan.id]: e.target.value }))
                                          }
                                        />
                                        <button
                                          type="submit"
                                          disabled={busyKey === `add-rt-${plan.id}` || !rtDraft.trim()}
                                        >
                                          加入維持項
                                        </button>
                                      </form>
                                      {liveRoutines.length > 0 && (
                                        <ul className="act-task-list">
                                          {liveRoutines.map((r) => {
                                            const isBusy = busyKey === `rt-${r.id}`;
                                            const isReminding = remindEdit?.kind === "routine" && remindEdit.id === r.id;
                                            return (
                                              <li
                                                key={r.id}
                                                className={`act-task-row${r.done_today ? " done" : ""}`}
                                              >
                                                <button
                                                  type="button"
                                                  className={`act-check-btn${r.done_today ? " checked" : ""}`}
                                                  disabled={isBusy}
                                                  aria-pressed={r.done_today}
                                                  aria-label={r.done_today ? `取消今日維持 ${r.title}` : `完成今日維持 ${r.title}`}
                                                  onClick={() => void handleToggleRoutine(r)}
                                                >
                                                  {r.done_today && <CheckIcon size={11}/>}
                                                </button>
                                                <div className="act-task-main">
                                                  <div className="act-task-title-line">
                                                    <span className="act-task-title">{r.title}</span>
                                                    <span className="act-routine-week-chip">
                                                      本週 {r.week_done_days}/7 天
                                                    </span>
                                                    {r.remind_time && (
                                                      <span
                                                        className="act-remind-chip"
                                                        title={`每日 ${r.remind_time} 提醒`}
                                                      >
                                                        <BellIcon size={10}/>
                                                        每日 {r.remind_time}
                                                      </span>
                                                    )}
                                                  </div>
                                                  {isReminding && (
                                                    <div className="act-reschedule-bar">
                                                      <input
                                                        type="time"
                                                        value={remindEdit.value}
                                                        aria-label="每日提醒時刻"
                                                        onChange={(e) =>
                                                          setRemindEdit({ kind: "routine", id: r.id, value: e.target.value })
                                                        }
                                                      />
                                                      <button
                                                        type="button"
                                                        className="primary"
                                                        disabled={isBusy || !remindEdit.value}
                                                        onClick={() => void handleSaveRoutineRemind(r, remindEdit.value)}
                                                      >
                                                        儲存
                                                      </button>
                                                      {r.remind_time && (
                                                        <button
                                                          type="button"
                                                          disabled={isBusy}
                                                          onClick={() => void handleClearRoutineRemind(r)}
                                                        >
                                                          清除提醒
                                                        </button>
                                                      )}
                                                      <button
                                                        type="button"
                                                        onClick={() => setRemindEdit(null)}
                                                      >
                                                        取消
                                                      </button>
                                                    </div>
                                                  )}
                                                </div>
                                                <div className="act-task-actions">
                                                  <button
                                                    type="button"
                                                    className={`act-mini-btn${r.remind_time ? " active" : ""}`}
                                                    disabled={isBusy}
                                                    title={r.remind_time ? "調整或清除每日提醒" : "設定每日提醒時刻"}
                                                    aria-label={r.remind_time ? `調整每日提醒 ${r.title}` : `設定每日提醒 ${r.title}`}
                                                    onClick={() =>
                                                      setRemindEdit(
                                                        isReminding
                                                          ? null
                                                          : { kind: "routine", id: r.id, value: r.remind_time ?? "21:00" },
                                                      )
                                                    }
                                                  >
                                                    <BellIcon size={12}/>
                                                  </button>
                                                  <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => void handleArchiveRoutine(r, true)}
                                                  >
                                                    停用
                                                  </button>
                                                  <button
                                                    type="button"
                                                    className="act-mini-btn danger-ghost"
                                                    disabled={isBusy}
                                                    aria-label={`刪除維持項 ${r.title}`}
                                                    onClick={() => void handleDeleteRoutine(r)}
                                                  >
                                                    <TrashIcon size={12}/>
                                                  </button>
                                                </div>
                                              </li>
                                            );
                                          })}
                                        </ul>
                                      )}
                                      {pausedRoutines.length > 0 && (
                                        <details className="act-fold-section">
                                          <summary>已停用維持項（{pausedRoutines.length}）</summary>
                                          <ul className="act-task-list">
                                            {pausedRoutines.map((r) => (
                                              <li key={r.id} className="act-task-row dropped">
                                                <div className="act-task-main">
                                                  <span className="act-task-title">{r.title}</span>
                                                </div>
                                                <div className="act-task-actions">
                                                  <button
                                                    type="button"
                                                    disabled={busyKey === `rt-${r.id}`}
                                                    onClick={() => void handleArchiveRoutine(r, false)}
                                                  >
                                                    恢復
                                                  </button>
                                                  <button
                                                    type="button"
                                                    className="act-mini-btn danger-ghost"
                                                    disabled={busyKey === `rt-${r.id}`}
                                                    aria-label={`刪除維持項 ${r.title}`}
                                                    onClick={() => void handleDeleteRoutine(r)}
                                                  >
                                                    <TrashIcon size={12}/>
                                                  </button>
                                                </div>
                                              </li>
                                            ))}
                                          </ul>
                                        </details>
                                      )}
                                    </div>
                                  );
                                })()}
                                <form
                                  className="act-quick-form act-plan-task-form"
                                  onSubmit={(e) => void handleAddPlanTask(e, plan.id)}
                                >
                                  <select
                                    className="act-cadence-select"
                                    value={draft.cadence}
                                    aria-label="任務粒度"
                                    onChange={(e) =>
                                      updatePlanDraft(plan.id, { cadence: e.target.value as TaskCadence })
                                    }
                                  >
                                    <option value="month">月任務</option>
                                    <option value="week">週任務</option>
                                    <option value="day">日任務</option>
                                  </select>
                                  {draft.cadence === "day" ? (
                                    <input
                                      type="date"
                                      className="act-date-input"
                                      value={draft.period}
                                      aria-label="任務日期"
                                      onChange={(e) => updatePlanDraft(plan.id, { period: e.target.value })}
                                    />
                                  ) : (
                                    <span className="act-period-input-wrap">
                                      <input
                                        type="text"
                                        className="act-period-input"
                                        value={draft.period}
                                        placeholder={draft.cadence === "week" ? "YYYY-Www" : "YYYY-MM"}
                                        aria-label="任務週期"
                                        onChange={(e) => updatePlanDraft(plan.id, { period: e.target.value })}
                                      />
                                      <button
                                        type="button"
                                        className="act-step-btn"
                                        title={draft.cadence === "week" ? "順移下週" : "順移下月"}
                                        onClick={() =>
                                          updatePlanDraft(plan.id, {
                                            period: nextPeriodOf(draft.cadence, draft.period),
                                          })
                                        }
                                      >
                                        +1
                                      </button>
                                    </span>
                                  )}
                                  {draft.cadence === "day" ? (
                                    <input
                                      type="time"
                                      className="act-time-input"
                                      value={draft.remind}
                                      title="預約提醒時刻（選填，搭配任務日期）"
                                      aria-label="預約提醒時刻（選填）"
                                      onChange={(e) => updatePlanDraft(plan.id, { remind: e.target.value })}
                                    />
                                  ) : (
                                    <input
                                      type="datetime-local"
                                      className="act-time-input"
                                      value={draft.remind}
                                      title="預約提醒日期與時間（選填）"
                                      aria-label="預約提醒日期與時間（選填）"
                                      onChange={(e) => updatePlanDraft(plan.id, { remind: e.target.value })}
                                    />
                                  )}
                                  <input
                                    className="act-quick-input"
                                    value={draft.title}
                                    placeholder={`在「${plan.title}」新增${CADENCE_LABELS[draft.cadence]}…`}
                                    onChange={(e) => updatePlanDraft(plan.id, { title: e.target.value })}
                                  />
                                  <button
                                    type="submit"
                                    disabled={busyKey === `add-pt-${plan.id}` || !draft.title.trim() || !draft.period.trim()}
                                  >
                                    加入
                                  </button>
                                </form>

                                {activePlanTasks.length === 0 ? (
                                  <div className="muted act-empty-hint">此計畫尚未拆出月／週／日任務。</div>
                                ) : (
                                  <div className="act-cadence-groups">
                                    {CADENCE_ORDER.map((cad) => {
                                      const list = activePlanTasks.filter((t) => t.cadence === cad);
                                      if (list.length === 0) return null;
                                      return (
                                        <div key={cad} className="act-cadence-group">
                                          <div className="act-cadence-lbl">{CADENCE_LABELS[cad]}</div>
                                          <ul className="act-task-list">
                                            {list.map((t) => renderTaskRow(t, { showPeriodBadge: true }))}
                                          </ul>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                {droppedPlanTasks.length > 0 && (
                                  <details className="act-fold-section">
                                    <summary>已放棄紀錄（{droppedPlanTasks.length}）</summary>
                                    <ul className="act-task-list">
                                      {droppedPlanTasks.map((t) => (
                                        <li key={t.id} className="act-task-row dropped">
                                          <div className="act-task-main">
                                            <div className="act-task-title-line">
                                              <span className="act-task-title">{t.title}</span>
                                              <span className="act-period-chip">{t.period_key}</span>
                                            </div>
                                          </div>
                                          <div className="act-task-actions">
                                            <button
                                              type="button"
                                              disabled={busyKey === `task-${t.id}`}
                                              onClick={() => void handleRestoreTask(t)}
                                            >
                                              恢復
                                            </button>
                                            <button
                                              type="button"
                                              className="act-mini-btn danger-ghost"
                                              disabled={busyKey === `task-${t.id}`}
                                              onClick={() => void handleDeleteTask(t)}
                                              aria-label={`刪除任務 ${t.title}`}
                                            >
                                              <TrashIcon size={12} />
                                            </button>
                                          </div>
                                        </li>
                                      ))}
                                    </ul>
                                  </details>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {standaloneTasks.length > 0 && (
            <details className="act-fold-section">
              <summary>未歸屬計畫的臨時任務（{standaloneTasks.length}）</summary>
              <ul className="act-task-list">
                {standaloneTasks.map((t) => renderTaskRow(t, { showPeriodBadge: true }))}
              </ul>
            </details>
          )}

          {closedPlans.length > 0 && (
            <details className="act-fold-section">
              <summary>歷史計畫（已達成／已封存：{closedPlans.length}）</summary>
              <ul className="act-closed-plan-list">
                {closedPlans.map((p) => (
                  <li key={p.id} className="act-closed-plan-row">
                    <span className={`act-status-pill ${p.status}`}>
                      {p.status === "completed" ? "已達成" : "已封存"}
                    </span>
                    <span className="act-plan-chip">{HORIZON_SHORT[p.horizon]}</span>
                    <span className="act-closed-name">{p.title}</span>
                    <span className="muted act-closed-stat">
                      完成 {p.done_count} / {p.done_count + p.todo_count}
                      {p.dropped_count > 0 ? `（放棄 ${p.dropped_count}）` : ""}
                      {p.closed_at ? `・${p.closed_at.slice(0, 10)}` : ""}
                    </span>
                    <button
                      type="button"
                      className="act-mini-btn danger-ghost"
                      disabled={busyKey === `plan-${p.id}`}
                      onClick={() => void handleDeletePlan(p)}
                      title="永久刪除歷史計畫"
                      aria-label={`刪除歷史計畫 ${p.title}`}
                    >
                      <TrashIcon size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}