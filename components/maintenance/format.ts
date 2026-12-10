function localParts(instant: Date, timezone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: timezone,
  }).formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}` };
}

/**
 * The local day (YYYY-MM-DD) of a visit booked without times: it runs from
 * one local midnight to the next. Null for a visit with times.
 */
export function allDayDate(startsAt: Date, endsAt: Date, timezone: string): string | null {
  const start = localParts(startsAt, timezone);
  const end = localParts(endsAt, timezone);
  if (start.time !== "00:00" || end.time !== "00:00") return null;
  const next = new Date(`${start.date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return end.date === next.toISOString().slice(0, 10) ? start.date : null;
}

/** A visit window in the organization's time zone, e.g. "Thu, Dec 10 · 9:00 AM – 12:00 PM" or "Thu, Dec 10 · All Day". */
export function formatWindow(startsAt: Date, endsAt: Date, timezone: string): string {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: timezone }).format(startsAt);
  return `${day} · ${formatTimes(startsAt, endsAt, timezone)}`;
}

/** Just the times of a window, for lists already grouped by day. */
export function formatTimes(startsAt: Date, endsAt: Date, timezone: string): string {
  if (allDayDate(startsAt, endsAt, timezone)) return "All Day";
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  return `${time.format(startsAt)} – ${time.format(endsAt)}`;
}

/** A local calendar day (YYYY-MM-DD) as a heading, e.g. "Thursday, Dec 10". */
export function formatLocalDay(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}
