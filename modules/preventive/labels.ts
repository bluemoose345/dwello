import type { BadgeTone } from "@/components/ui/Badge";
import type { IntervalUnit, Recurrence, RecurrenceKind } from "@/modules/preventive/recurrence";
import type { OccurrenceState, ScheduleStatus } from "@/modules/preventive/service";

export const RECURRENCE_LABELS: Record<RecurrenceKind, string> = { interval: "Fixed Interval", seasonal: "Seasonal", after_completion: "After Completion" };

export const UNIT_LABELS: Record<IntervalUnit, [string, string]> = { day: ["Day", "Days"], week: ["Week", "Weeks"], month: ["Month", "Months"], year: ["Year", "Years"] };

export const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const SCHEDULE_STATUS_LABELS: Record<ScheduleStatus, string> = { active: "Active", paused: "Paused", ended: "Ended" };
export const SCHEDULE_STATUS_TONES: Record<ScheduleStatus, BadgeTone> = { active: "success", paused: "warning", ended: "neutral" };

export const OCCURRENCE_STATE_LABELS: Record<OccurrenceState, string> = { open: "To Do", in_progress: "Work Order Open", done: "Done", skipped: "Skipped" };
export const OCCURRENCE_STATE_TONES: Record<OccurrenceState, BadgeTone> = { open: "info", in_progress: "neutral", done: "success", skipped: "outline" };

const span = (count: number, unit: IntervalUnit) => (count === 1 ? UNIT_LABELS[unit][0] : `${count} ${UNIT_LABELS[unit][1]}`);

/** "Every 3 Months", "Apr, Oct", "6 Months After Done". */
export function frequencyLabel(recurrence: Recurrence): string {
  if (recurrence.recurrence === "seasonal") {
    return [...(recurrence.seasonMonths ?? [])]
      .sort((a, b) => a - b)
      .map((month) => MONTH_LABELS[month - 1])
      .join(", ");
  }
  if (recurrence.recurrence === "after_completion") return `${span(recurrence.intervalCount, recurrence.intervalUnit)} After Done`;
  return `Every ${span(recurrence.intervalCount, recurrence.intervalUnit)}`;
}
