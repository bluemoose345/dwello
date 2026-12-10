import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AccessContext } from "@/server/authz/policy";
import type { Portal } from "@/server/authz/catalog";
import type { Transaction } from "@/server/db/scope";
import type { CalendarEventBody } from "@/server/google/api";
import type { CALENDAR_SOURCE_TYPES } from "@/modules/identity/schema";
import { myUpcomingVisits, upcomingAppointments } from "@/modules/maintenance/appointments";
import { canViewInspections, listInspections } from "@/modules/inspections/service";
import { canViewPreventive, listSchedules } from "@/modules/preventive/service";
import { localToday } from "@/modules/finance/quotes";
import { APP_NAME } from "@/server/config/brand";
import { allDayDate } from "@/components/maintenance/format";

/**
 * What goes on a person's Dwello calendar in one workspace: the same visits,
 * inspections and preventive service they see in each of their portals there,
 * from today to HORIZON_DAYS ahead. Every list comes from the module's own
 * scoped query, so the calendar never shows more than the screens do. Events
 * carry no prices, notes or entry instructions: a title, the address and a
 * link back to Dwello.
 */

export type CalendarSourceType = (typeof CALENDAR_SOURCE_TYPES)[number];

export const HORIZON_DAYS = 180;

export interface CalendarItem {
  organizationId: string;
  sourceType: CalendarSourceType;
  sourceId: string;
  /** Google event id: base32hex (0-9, a-v), fixed per item (per due date for service). */
  eventId: string;
  startsAt: Date;
  body: CalendarEventBody;
  hash: string;
}

const PORTAL_ORDER = ["manager", "landlord", "tenant"] as const satisfies readonly Portal[];

const hex = (uuid: string) => uuid.replace(/-/gu, "").toLowerCase();

export function eventIdFor(sourceType: CalendarSourceType, sourceId: string, dueOn?: string): string {
  const prefix = sourceType === "visit" ? "v" : sourceType === "inspection" ? "i" : "s";
  return `${prefix}${hex(sourceId)}${dueOn ? dueOn.replace(/-/gu, "") : ""}`;
}

function nextDay(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Midnight of a local date in the time zone, as an instant. */
function localMidnight(date: string, timeZone: string): Date {
  const utc = new Date(`${date}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(utc)
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(utc.getTime() - (shown - utc.getTime()));
}

export function contentHash(eventId: string, body: CalendarEventBody): string {
  return createHash("sha256").update(JSON.stringify([eventId, body])).digest("base64url").slice(0, 32);
}

type Address = { line: string; place: string };

async function addresses(tx: Transaction, propertyIds: string[]): Promise<Map<string, Address>> {
  if (propertyIds.length === 0) return new Map();
  const result = await tx.execute<{ id: string; name: string; address_line1: string; address_line2: string | null; city: string; region: string | null; postal_code: string | null }>(sql`
    select id, name, address_line1, address_line2, city, region, postal_code from portfolio.properties
    where id = any(${`{${propertyIds.join(",")}}`}::uuid[])`);
  return new Map(
    result.rows.map((row) => {
      const regionLine = [row.region, row.postal_code].filter(Boolean).join(" ");
      const place = [row.address_line1, row.address_line2, row.city, regionLine].filter(Boolean).join(", ");
      return [row.id, { line: row.name, place }];
    }),
  );
}

function describe(lines: (string | null | undefined)[]): string {
  return lines.filter((line): line is string => Boolean(line && line.trim())).join("\n");
}

interface Draft {
  sourceType: CalendarSourceType;
  sourceId: string;
  eventId: string;
  propertyId: string;
  unit: string | null;
  summary: string;
  detail: string | null;
  link: string | null;
  when: { kind: "timed"; startsAt: Date; endsAt: Date } | { kind: "day"; date: string };
}

/** A visit booked without times becomes an all-day event. */
function visitWhen(startsAt: Date, endsAt: Date, timeZone: string): Draft["when"] {
  const day = allDayDate(startsAt, endsAt, timeZone);
  return day ? { kind: "day", date: day } : { kind: "timed", startsAt, endsAt };
}

/**
 * Calendar items for one person in one workspace. Runs inside that person's
 * withScope() with their own access context; portals are the ones they hold.
 */
export async function calendarItems(tx: Transaction, context: AccessContext, portals: Portal[], appUrl: string | null): Promise<CalendarItem[]> {
  const timeZone = context.organization.timezone;
  const today = localToday(timeZone);
  const until = addDays(today, HORIZON_DAYS);
  const base = appUrl ? `${appUrl}/o/${context.organization.slug}` : null;
  const link = (path: string) => (base ? `${base}${path}` : null);
  const drafts = new Map<string, Draft>();
  const add = (draft: Draft) => {
    const key = `${draft.sourceType}:${draft.sourceId}`;
    if (!drafts.has(key)) drafts.set(key, draft);
  };
  const ordered = PORTAL_ORDER.filter((portal) => portals.includes(portal));

  for (const portal of ordered) {
    if (portal === "manager") {
      for (const visit of await upcomingAppointments(tx, context, { days: HORIZON_DAYS, limit: 500 })) {
        add({
          sourceType: "visit",
          sourceId: visit.id,
          eventId: eventIdFor("visit", visit.id),
          propertyId: visit.propertyId,
          unit: visit.unitNumber,
          summary: `Visit: ${visit.workOrderTitle}`,
          detail: visit.contractorName,
          link: link(`/manager/work-orders/${visit.workOrderId}`),
          when: visitWhen(visit.startsAt, visit.endsAt, timeZone),
        });
      }
    }
    if (portal === "tenant") {
      for (const visit of await myUpcomingVisits(tx, context)) {
        add({
          sourceType: "visit",
          sourceId: visit.id,
          eventId: eventIdFor("visit", visit.id),
          propertyId: visit.propertyId,
          unit: null,
          summary: `Visit: ${visit.requestTitle}`,
          detail: visit.contractorName,
          link: link(`/tenant/requests/${visit.requestId}`),
          when: visitWhen(visit.startsAt, visit.endsAt, timeZone),
        });
      }
    }
    if (canViewInspections(context, portal)) {
      for (const inspection of await listInspections(tx, context, portal, { view: "open" })) {
        if (inspection.scheduledOn < today || inspection.scheduledOn > until) continue;
        add({
          sourceType: "inspection",
          sourceId: inspection.id,
          eventId: eventIdFor("inspection", inspection.id),
          propertyId: inspection.propertyId,
          unit: inspection.unitNumber,
          summary: `Inspection: ${inspection.name}`,
          detail: null,
          link: link(`/${portal}/inspections/${inspection.id}`),
          when: { kind: "day", date: inspection.scheduledOn },
        });
      }
    }
    if (portal !== "tenant" && canViewPreventive(context, portal)) {
      for (const schedule of await listSchedules(tx, context, portal)) {
        const due = schedule.nextDueOn;
        if (!due || due < today || due > until) continue;
        add({
          sourceType: "service",
          sourceId: schedule.id,
          eventId: eventIdFor("service", schedule.id, due),
          propertyId: schedule.propertyId,
          unit: schedule.unitNumber,
          summary: `Service: ${schedule.name}`,
          detail: schedule.asset?.name ?? null,
          link: link(`/${portal}/preventive/${schedule.id}`),
          when: { kind: "day", date: due },
        });
      }
    }
  }

  const places = await addresses(tx, [...new Set([...drafts.values()].map((draft) => draft.propertyId))]);
  return [...drafts.values()].map((draft) => {
    const address = places.get(draft.propertyId);
    const where = address ? (draft.unit ? `${address.line} · ${draft.unit}` : address.line) : null;
    const body: CalendarEventBody = {
      summary: draft.summary.slice(0, 200),
      ...(address?.place ? { location: address.place } : {}),
      description: describe([where, draft.detail, draft.link]),
      start: draft.when.kind === "timed" ? { dateTime: draft.when.startsAt.toISOString(), timeZone } : { date: draft.when.date },
      end: draft.when.kind === "timed" ? { dateTime: draft.when.endsAt.toISOString(), timeZone } : { date: nextDay(draft.when.date) },
      transparency: draft.when.kind === "timed" ? "opaque" : "transparent",
      ...(draft.link ? { source: { title: APP_NAME, url: draft.link } } : {}),
    };
    return {
      organizationId: context.organization.id,
      sourceType: draft.sourceType,
      sourceId: draft.sourceId,
      eventId: draft.eventId,
      startsAt: draft.when.kind === "timed" ? draft.when.startsAt : localMidnight(draft.when.date, timeZone),
      body,
      hash: contentHash(draft.eventId, body),
    };
  });
}
