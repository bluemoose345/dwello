/**
 * Due dates for preventive schedules (spec 10): a fixed interval from the
 * start date, chosen months each year, or a set time after the last one was
 * done. Pure date arithmetic on ISO dates (YYYY-MM-DD), so it is the same on
 * every server and easy to test.
 */

export type RecurrenceKind = "interval" | "seasonal" | "after_completion";
export type IntervalUnit = "day" | "week" | "month" | "year";

export interface Recurrence {
  recurrence: RecurrenceKind;
  intervalCount: number;
  intervalUnit: IntervalUnit;
  seasonMonths: number[] | null;
  startsOn: string;
  endsOn: string | null;
}

/** The latest occurrence as far as the next due date is concerned. */
export interface LastOccurrence {
  dueOn: string;
  /** done (with the date it was done), skipped, or still open (incl. a work order in progress). */
  state: "done" | "skipped" | "open";
  closedOn: string | null;
}

/** Most periods stepped through in one calculation; beyond this a schedule is treated as having no next date. */
const MAX_STEPS = 10_000;

function parts(iso: string): [number, number, number] {
  return [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad = (value: number, width = 2) => String(value).padStart(width, "0");
const iso = (year: number, month: number, day: number) => `${pad(year, 4)}-${pad(month)}-${pad(day)}`;

export function addDays(date: string, days: number): string {
  const [year, month, day] = parts(date);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return iso(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
}

/** Months later on the same day, or the month's last day when it is shorter (Jan 31 + 1 month = Feb 28). */
export function addMonths(date: string, months: number, anchorDay?: number): string {
  const [year, month, day] = parts(date);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  return iso(targetYear, targetMonth, Math.min(anchorDay ?? day, daysInMonth(targetYear, targetMonth)));
}

/** `date` plus `count` units; `anchorDay` keeps month steps on the original day. */
export function addInterval(date: string, count: number, unit: IntervalUnit, anchorDay?: number): string {
  switch (unit) {
    case "day":
      return addDays(date, count);
    case "week":
      return addDays(date, count * 7);
    case "month":
      return addMonths(date, count, anchorDay);
    case "year":
      return addMonths(date, count * 12, anchorDay);
  }
}

/** The n-th due date of a fixed schedule (n = 0 is the start date), always measured from the start. */
function nthDue(schedule: Recurrence, n: number): string {
  return addInterval(schedule.startsOn, schedule.intervalCount * n, schedule.intervalUnit, parts(schedule.startsOn)[2]);
}

/** Seasonal due dates on or after `from`, in order: each chosen month, on the start date's day. */
function seasonalFrom(schedule: Recurrence, from: string): string | null {
  const months = [...new Set(schedule.seasonMonths ?? [])].filter((month) => month >= 1 && month <= 12).sort((a, b) => a - b);
  if (months.length === 0) return null;
  const day = parts(schedule.startsOn)[2];
  const [fromYear] = parts(from);
  for (let year = fromYear; year <= fromYear + 1; year += 1) {
    for (const month of months) {
      const candidate = iso(year, month, Math.min(day, daysInMonth(year, month)));
      if (candidate >= from) return candidate;
    }
  }
  return null;
}

/**
 * The next due date after `last`, or null when there is none (ended, or waiting
 * for the last one to be done). Missed periods are not back-filled: when several
 * have passed, the latest one that is already due is returned, so a schedule
 * started in the past yields one overdue occurrence, not a backlog.
 */
export function nextDue(schedule: Recurrence, last: LastOccurrence | null, today: string): string | null {
  let next: string | null = null;
  if (schedule.recurrence === "after_completion") {
    if (!last) next = schedule.startsOn;
    else if (last.state === "done") next = addInterval(last.closedOn ?? last.dueOn, schedule.intervalCount, schedule.intervalUnit);
    else if (last.state === "skipped") next = addInterval(last.dueOn, schedule.intervalCount, schedule.intervalUnit);
    else return null;
  } else if (schedule.recurrence === "interval") {
    let n = 0;
    let candidate = nthDue(schedule, 0);
    while (last && candidate <= last.dueOn) {
      if (++n > MAX_STEPS) return null;
      candidate = nthDue(schedule, n);
    }
    while (nthDue(schedule, n + 1) <= today) {
      if (++n > MAX_STEPS) return null;
      candidate = nthDue(schedule, n);
    }
    next = candidate;
  } else {
    let candidate = seasonalFrom(schedule, last ? addDays(last.dueOn, 1) : schedule.startsOn);
    for (let steps = 0; candidate !== null; steps += 1) {
      const following = seasonalFrom(schedule, addDays(candidate, 1));
      if (!following || following > today || steps > MAX_STEPS) break;
      candidate = following;
    }
    next = candidate;
  }
  if (next === null || (schedule.endsOn && next > schedule.endsOn)) return null;
  return next;
}
