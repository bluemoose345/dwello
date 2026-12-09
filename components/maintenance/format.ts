/** A visit window in the organization's time zone, e.g. "Thu, Dec 10 · 9:00 AM – 12:00 PM". */
export function formatWindow(startsAt: Date, endsAt: Date, timezone: string): string {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: timezone }).format(startsAt);
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  return `${day} · ${time.format(startsAt)} – ${time.format(endsAt)}`;
}

/** Just the times of a window, for lists already grouped by day. */
export function formatTimes(startsAt: Date, endsAt: Date, timezone: string): string {
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  return `${time.format(startsAt)} – ${time.format(endsAt)}`;
}

/** A local calendar day (YYYY-MM-DD) as a heading, e.g. "Thursday, Dec 10". */
export function formatLocalDay(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}
