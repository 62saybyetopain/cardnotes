// @depends-on ../api.ts (listDueActivityReminders／patchActivityTask／patchActivityRoutine／toggleActivityRoutine)
// @depends-on ../App.tsx (掛載於桌面端頂層；onActivityChanged 透過 bump 通知行動軌跡重載)
// @depends-on ../styles.css (.modal／.modal-card／.act-remind-modal* 樣式)
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { ActivityDueReminder, TaskCadence } from "../types";

interface Props {
  onActivityChanged(): void;
  report(e: unknown, prefix?: string): void;
}

const POLL_INTERVAL_MS = 15_000;

const CADENCE_LABELS: Record<TaskCadence, string> = {
  month: "月任務",
  week: "週任務",
  day: "日任務",
};

const QUICK_SNOOZE_MINS = [
  [10, "+10 分"],
  [30, "+30 分"],
  [60, "+1 小時"],
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toDatetimeLocalValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatDueLabel(iso: string, logicalDay: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const datePart = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  const timePart = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  if (datePart === logicalDay) return timePart;
  return `${pad2(dt.getMonth() + 1)}/${pad2(dt.getDate())} ${timePart}`;
}

function itemKeyOf(item: ActivityDueReminder): string {
  return `${item.kind}:${item.id}`;
}

function notifyKeyOf(item: ActivityDueReminder): string {
  return `${item.kind}:${item.id}:${item.effective_due_at}`;
}

function BellIcon({ size = 14 }: { size?: number }) {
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
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function CheckIcon({ size = 12 }: { size?: number }) {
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
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ClockIcon({ size = 12 }: { size?: number }) {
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
      <circle
        cx="12"
        cy="12"
        r="9"
      />
      <polyline points="12 7 12 12 15 14" />
    </svg>
  );
}

export function ActivityReminderModal({ onActivityChanged, report }: Props) {
  const [items, setItems] = useState<ActivityDueReminder[]>([]);
  const [logicalDay, setLogicalDay] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [snoozeKey, setSnoozeKey] = useState<string | null>(null);
  const [customSnooze, setCustomSnooze] = useState("");

  const reqSeqRef = useRef(0);
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const failureReportedRef = useRef(false);

  const checkDue = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    try {
      const res = await api.listDueActivityReminders();
      if (seq !== reqSeqRef.current) return;
      failureReportedRef.current = false;
      setLogicalDay(res.current_logical_day);
      setItems(res.items);

      const activeNotifyKeys = new Set(res.items.map(notifyKeyOf));
      for (const oldKey of Array.from(notifiedKeysRef.current)) {
        if (!activeNotifyKeys.has(oldKey)) notifiedKeysRef.current.delete(oldKey);
      }

      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        for (const item of res.items) {
          const nKey = notifyKeyOf(item);
          if (notifiedKeysRef.current.has(nKey)) continue;
          notifiedKeysRef.current.add(nKey);
          const prefix = item.kind === "routine" ? "每日維持提醒" : "待辦提醒";
          const detailParts = [
            item.plan_title ? `[${item.plan_title}]` : null,
            `排定 ${formatDueLabel(item.scheduled_at, res.current_logical_day)}`,
          ].filter(Boolean);
          const n = new Notification(`${prefix}：${item.title}`, {
            body: detailParts.join(" · "),
            tag: nKey,
            silent: true,
          });
          n.onclick = () => {
            window.focus();
            n.close();
          };
        }
      }
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      if (!failureReportedRef.current) {
        failureReportedRef.current = true;
        report(e, "檢查待辦提醒失敗");
      }
    }
  }, [report]);

  useEffect(() => {
    void checkDue();
    const timer = window.setInterval(() => void checkDue(), POLL_INTERVAL_MS);
    const onWake = () => {
      if (document.visibilityState === "visible") void checkDue();
    };
    const onFocus = () => void checkDue();
    const onChanged = () => void checkDue();
    window.addEventListener("focus", onFocus);
    window.addEventListener("cardnote:reminders-changed", onChanged);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("cardnote:reminders-changed", onChanged);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [checkDue]);

  const finishAction = useCallback(
    (key: string) => {
      setItems((prev) => prev.filter((it) => itemKeyOf(it) !== key));
      setSnoozeKey((cur) => (cur === key ? null : cur));
      onActivityChanged();
      void checkDue();
    },
    [checkDue, onActivityChanged],
  );

  const handleComplete = async (item: ActivityDueReminder) => {
    const key = itemKeyOf(item);
    setBusyKey(key);
    try {
      if (item.kind === "task") {
        await api.patchActivityTask(item.id, { status: "done" });
      } else {
        await api.toggleActivityRoutine(item.id, { day: logicalDay || item.period_key, done: true });
      }
      finishAction(key);
    } catch (err) {
      report(err, "標記完成失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleAck = async (item: ActivityDueReminder) => {
    const key = itemKeyOf(item);
    setBusyKey(key);
    try {
      if (item.kind === "task") {
        await api.patchActivityTask(item.id, { remind_acked: true });
      } else {
        await api.patchActivityRoutine(item.id, { remind_acked_day: logicalDay || item.period_key });
      }
      finishAction(key);
    } catch (err) {
      report(err, "確認提醒失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSnoozeTo = async (item: ActivityDueReminder, targetIso: string) => {
    const key = itemKeyOf(item);
    setBusyKey(key);
    try {
      if (item.kind === "task") {
        await api.patchActivityTask(item.id, { remind_at: targetIso });
      } else {
        await api.patchActivityRoutine(item.id, { remind_snooze_until: targetIso });
      }
      finishAction(key);
    } catch (err) {
      report(err, "設定稍後提醒失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCustomSnooze = (item: ActivityDueReminder) => {
    if (!customSnooze) return;
    const dt = new Date(customSnooze);
    if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
      report(new Error("稍後提醒時間必須晚於目前時間"), "設定稍後提醒失敗");
      return;
    }
    void handleSnoozeTo(item, dt.toISOString());
  };

  if (items.length === 0) return null;

  return (
    <div
      className="modal act-remind-modal"
      role="dialog"
      aria-modal="true"
      aria-label="行動軌跡預約提醒"
    >
      <div className="modal-card act-remind-modal-card">
        <div className="act-remind-modal-head">
          <div className="act-remind-modal-title">
            <BellIcon size={15} />
            <strong>預約提醒（{items.length}）</strong>
          </div>
          {logicalDay && <span className="muted activity-card-sub">邏輯日 {logicalDay}</span>}
        </div>

        <ul className="act-remind-modal-list">
          {items.map((item) => {
            const key = itemKeyOf(item);
            const isBusy = busyKey === key;
            const isSnoozing = snoozeKey === key;
            return (
              <li
                key={key}
                className="act-remind-item"
              >
                <div className="act-remind-item-top">
                  <div className="act-remind-item-meta">
                    {item.kind === "routine" ? (
                      <span className="act-routine-week-chip">每日維持</span>
                    ) : (
                      <span className="act-period-chip">
                        {item.cadence ? CADENCE_LABELS[item.cadence] : "任務"}
                      </span>
                    )}
                    {item.plan_title && <span className="act-plan-chip">{item.plan_title}</span>}
                    <span className="act-remind-chip">
                      <ClockIcon size={10} />
                      {formatDueLabel(item.scheduled_at, logicalDay)}
                    </span>
                    {item.effective_due_at !== item.scheduled_at && (
                      <span className="act-period-chip">
                        延後至 {formatDueLabel(item.effective_due_at, logicalDay)}
                      </span>
                    )}
                  </div>
                  <div className="act-remind-item-title">{item.title}</div>
                </div>

                <div className="act-remind-item-actions">
                  <button
                    type="button"
                    className="primary act-mini-text-btn"
                    disabled={isBusy}
                    onClick={() => void handleComplete(item)}
                  >
                    <CheckIcon size={12} />
                    標記完成
                  </button>
                  <button
                    type="button"
                    className="act-mini-text-btn"
                    disabled={isBusy}
                    aria-expanded={isSnoozing}
                    onClick={() => {
                      if (isSnoozing) {
                        setSnoozeKey(null);
                      } else {
                        setSnoozeKey(key);
                        setCustomSnooze(toDatetimeLocalValue(new Date(Date.now() + 30 * 60_000)));
                      }
                    }}
                  >
                    <ClockIcon size={12} />
                    稍後提醒
                  </button>
                  <button
                    type="button"
                    className="act-mini-text-btn"
                    disabled={isBusy}
                    onClick={() => void handleAck(item)}
                  >
                    知道了
                  </button>
                </div>

                {isSnoozing && (
                  <div className="act-remind-snooze-row">
                    <div className="act-remind-snooze-presets">
                      {QUICK_SNOOZE_MINS.map(([mins, label]) => (
                        <button
                          key={mins}
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleSnoozeTo(item, new Date(Date.now() + mins * 60_000).toISOString())
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="act-remind-snooze-custom">
                      <input
                        type="datetime-local"
                        value={customSnooze}
                        aria-label="自訂稍後提醒時間"
                        onChange={(e) => setCustomSnooze(e.target.value)}
                      />
                      <button
                        type="button"
                        className="primary"
                        disabled={isBusy || !customSnooze}
                        onClick={() => handleCustomSnooze(item)}
                      >
                        套用
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}