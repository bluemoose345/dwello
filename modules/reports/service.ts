import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { PermissionCode } from "@/server/authz/catalog";
import { propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { creditedSql, paidSql } from "@/modules/finance/balances";
import { decimalToCents } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import { OPEN_REQUEST_STATUSES } from "@/modules/maintenance/requests";
import { OPEN_WORK_ORDER_STATUSES } from "@/modules/maintenance/work-orders";
import type { REQUEST_CATEGORIES } from "@/modules/maintenance/schema";

/**
 * Portfolio reports (spec 9, 12.3) for the manager and landlord portals.
 * Every figure is an aggregate over records the caller may see with the
 * permission that guards them: staff grants in the manager portal, owned
 * properties in the landlord portal. A section the caller has no permission
 * for is left out rather than shown as zero, and nothing is totalled across
 * properties the caller can't see.
 */

export type ReportPortal = "manager" | "landlord";
export const REPORT_PERIODS = ["this_month", "last_month", "this_year", "last_year", "last_12_months"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];
type Category = (typeof REQUEST_CATEGORIES)[number];

export interface PropertyRow {
  propertyId: string;
  propertyName: string;
  received: number | null;
  openRequests: number | null;
  completed: number | null;
  onTime: number | null;
  withTarget: number | null;
  invoiced: number | null;
  paid: number | null;
  outstanding: number | null;
}

export interface ContractorRow {
  contractorId: string;
  name: string;
  completed: number;
  onTime: number;
  withTarget: number;
  averageDays: number | null;
  reopened: number;
  invoiced: number | null;
}

export interface AgeRow {
  kind: "requests" | "work_orders";
  week: number;
  month: number;
  quarter: number;
  older: number;
}

export interface RepeatRow {
  propertyName: string;
  unitNumber: string | null;
  category: Category;
  count: number;
  lastReported: Date;
}

export interface PortfolioReport {
  period: ReportPeriod;
  from: string;
  to: string;
  properties: { id: string; name: string }[];
  propertyId: string | null;
  sections: { maintenance: boolean; work: boolean; money: boolean };
  summary: {
    received: number;
    responseHours: number | null;
    completed: number;
    onTimePercent: number | null;
    invoiced: number;
    paid: number;
    outstanding: number;
  };
  byProperty: PropertyRow[];
  contractors: ContractorRow[];
  backlog: AgeRow[];
  categories: { category: Category; count: number }[];
  repeats: RepeatRow[];
}

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const textArray = (values: readonly string[]) => `{${values.join(",")}}`;

/** First and last day of a period, as local calendar dates (inclusive). */
export function periodRange(period: ReportPeriod, timezone: string, now = new Date()): { from: string; to: string } {
  const today = localToday(timezone, now);
  const [year, month] = today.split("-").map(Number) as [number, number];
  const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  switch (period) {
    case "this_month":
      return { from: iso(year, month, 1), to: today };
    case "last_month":
      return { from: iso(year, month - 1, 1), to: iso(year, month, 0) };
    case "this_year":
      return { from: iso(year, 1, 1), to: today };
    case "last_year":
      return { from: iso(year - 1, 1, 1), to: iso(year - 1, 12, 31) };
    case "last_12_months": {
      const [, , day] = today.split("-").map(Number) as [number, number, number];
      return { from: iso(year - 1, month, day + 1), to: today };
    }
  }
}

/**
 * Properties on which the caller holds `permission` in this portal: staff
 * grants for the manager portal, ownership for the landlord portal. null when
 * none; "all" for an organization-wide staff grant.
 */
function scopeFor(context: AccessContext, portal: ReportPortal, permission: PermissionCode): "all" | ReadonlySet<string> | null {
  if (portal === "manager") {
    const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, permission);
    if (filter.all) return "all";
    return filter.propertyIds.size > 0 ? filter.propertyIds : null;
  }
  const owns = context.grants.some((grant) => grant.relationship === "ownership" && grant.permissions.has(permission));
  return owns && context.ownedPropertyIds.size > 0 ? context.ownedPropertyIds : null;
}

/** Whether the caller has anything to report on in this portal. */
export function canViewReports(context: AccessContext, portal: ReportPortal): boolean {
  return scopeFor(context, portal, "request.view") !== null || scopeFor(context, portal, "work_order.view") !== null || scopeFor(context, portal, "invoice.view") !== null;
}

function condition(scope: "all" | ReadonlySet<string>, column: SQL, propertyId: string | null): SQL {
  const parts: SQL[] = [];
  if (scope !== "all") parts.push(sql`${column} = any(${uuidArray(scope)}::uuid[])`);
  if (propertyId) parts.push(sql`${column} = ${propertyId}::uuid`);
  return parts.length === 0 ? sql`true` : sql.join(parts, sql` and `);
}

const inPeriod = (column: SQL, timezone: string, from: string, to: string) => sql`(${column} at time zone ${timezone})::date between ${from}::date and ${to}::date`;
const num = (value: number | string | null | undefined) => (value === null || value === undefined ? 0 : Number(value));

export const reportFilter = z.object({
  period: z.enum(REPORT_PERIODS).catch("this_year"),
  propertyId: z.uuid().nullable().catch(null),
});

export async function portfolioReport(
  tx: Transaction,
  context: AccessContext,
  portal: ReportPortal,
  raw: { period?: unknown; propertyId?: unknown },
  now = new Date(),
): Promise<PortfolioReport | null> {
  if (!canViewReports(context, portal)) return null;
  const filter = reportFilter.parse({ period: raw.period ?? "this_year", propertyId: raw.propertyId || null });
  const timezone = context.organization.timezone;
  const { from, to } = periodRange(filter.period, timezone, now);
  const requestScope = scopeFor(context, portal, "request.view");
  const workScope = scopeFor(context, portal, "work_order.view");
  const moneyScope = scopeFor(context, portal, "invoice.view");

  // The property list: anything the caller can report on here.
  const visible = [requestScope, workScope, moneyScope].filter((scope): scope is "all" | ReadonlySet<string> => scope !== null);
  const all = visible.includes("all");
  const ids = new Set<string>();
  for (const scope of visible) if (scope !== "all") for (const id of scope) ids.add(id);
  const listed = await tx.execute<{ id: string; name: string }>(sql`
    select p.id, p.name from portfolio.properties p
    where ${all ? sql`true` : sql`p.id = any(${uuidArray(ids)}::uuid[])`}
    order by p.name`);
  const properties = listed.rows;
  const propertyId = filter.propertyId && properties.some((property) => property.id === filter.propertyId) ? filter.propertyId : null;

  const rows = new Map<string, PropertyRow>();
  const row = (id: string): PropertyRow => {
    let found = rows.get(id);
    if (!found) {
      const name = properties.find((property) => property.id === id)?.name ?? "";
      found = { propertyId: id, propertyName: name, received: null, openRequests: null, completed: null, onTime: null, withTarget: null, invoiced: null, paid: null, outstanding: null };
      rows.set(id, found);
    }
    return found;
  };
  const summary = { received: 0, responseHours: null as number | null, completed: 0, onTimePercent: null as number | null, invoiced: 0, paid: 0, outstanding: 0 };
  const backlog: AgeRow[] = [];
  let categories: { category: Category; count: number }[] = [];
  let repeats: RepeatRow[] = [];
  const contractors = new Map<string, ContractorRow>();
  const age = (column: SQL) => sql`
    count(*) filter (where now() - ${column} < interval '7 days')::int as week,
    count(*) filter (where now() - ${column} >= interval '7 days' and now() - ${column} < interval '30 days')::int as month,
    count(*) filter (where now() - ${column} >= interval '30 days' and now() - ${column} < interval '90 days')::int as quarter,
    count(*) filter (where now() - ${column} >= interval '90 days')::int as older`;

  if (requestScope) {
    const where = condition(requestScope, sql`r.property_id`, propertyId);
    const received = inPeriod(sql`r.created_at`, timezone, from, to);
    const open = sql`r.status = any(${textArray(OPEN_REQUEST_STATUSES)}::text[])`;
    const perProperty = await tx.execute<{ property_id: string; received: number; open: number; response_seconds: string | null; responded: number }>(sql`
      select r.property_id, count(*) filter (where ${received})::int as received, count(*) filter (where ${open})::int as open,
        sum(extract(epoch from r.triaged_at - r.created_at)) filter (where ${received} and r.triaged_at is not null)::text as response_seconds,
        count(*) filter (where ${received} and r.triaged_at is not null)::int as responded
      from maintenance.requests r where ${where} group by r.property_id`);
    let seconds = 0;
    let responded = 0;
    for (const item of perProperty.rows) {
      Object.assign(row(item.property_id), { received: item.received, openRequests: item.open });
      summary.received += item.received;
      seconds += num(item.response_seconds);
      responded += item.responded;
    }
    summary.responseHours = responded > 0 ? seconds / responded / 3600 : null;

    const aging = await tx.execute<Omit<AgeRow, "kind">>(sql`select ${age(sql`r.created_at`)} from maintenance.requests r where ${where} and ${open}`);
    backlog.push({ kind: "requests", ...(aging.rows[0] ?? { week: 0, month: 0, quarter: 0, older: 0 }) });

    const byCategory = await tx.execute<{ category: Category; count: number }>(sql`
      select r.category, count(*)::int as count from maintenance.requests r where ${where} and ${received}
      group by r.category order by count(*) desc, r.category limit 8`);
    categories = byCategory.rows;

    const repeated = await tx.execute<{ property_name: string; unit_number: string | null; category: Category; count: number; last_reported: Date | string }>(sql`
      select p.name as property_name, u.unit_number, r.category, count(*)::int as count, max(r.created_at) as last_reported
      from maintenance.requests r
      join portfolio.properties p on p.id = r.property_id
      left join portfolio.units u on u.id = r.unit_id
      where ${where} and ${received} and r.status not in ('cancelled', 'declined')
      group by p.name, u.unit_number, r.category, r.property_id, r.unit_id
      having count(*) >= 2
      order by count(*) desc, max(r.created_at) desc
      limit 20`);
    repeats = repeated.rows.map((item) => ({
      propertyName: item.property_name,
      unitNumber: item.unit_number,
      category: item.category,
      count: item.count,
      lastReported: new Date(item.last_reported),
    }));
  }

  if (workScope) {
    // Owners never see drafts (as on their work order screens).
    const where = sql`${condition(workScope, sql`w.property_id`, propertyId)} ${portal === "landlord" ? sql`and w.status <> 'draft'` : sql``}`;
    const completed = sql`w.completed_at is not null and ${inPeriod(sql`w.completed_at`, timezone, from, to)}`;
    const onTime = sql`${completed} and w.target_date is not null and (w.completed_at at time zone ${timezone})::date <= w.target_date`;
    const open = sql`w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[])`;
    const perProperty = await tx.execute<{ property_id: string; completed: number; on_time: number; with_target: number }>(sql`
      select w.property_id, count(*) filter (where ${completed})::int as completed, count(*) filter (where ${onTime})::int as on_time,
        count(*) filter (where ${completed} and w.target_date is not null)::int as with_target
      from maintenance.work_orders w where ${where} group by w.property_id`);
    let onTimeTotal = 0;
    let withTarget = 0;
    for (const item of perProperty.rows) {
      Object.assign(row(item.property_id), { completed: item.completed, onTime: item.on_time, withTarget: item.with_target });
      summary.completed += item.completed;
      onTimeTotal += item.on_time;
      withTarget += item.with_target;
    }
    summary.onTimePercent = withTarget > 0 ? Math.round((onTimeTotal / withTarget) * 100) : null;

    const aging = await tx.execute<Omit<AgeRow, "kind">>(sql`select ${age(sql`w.created_at`)} from maintenance.work_orders w where ${where} and ${open}`);
    backlog.push({ kind: "work_orders", ...(aging.rows[0] ?? { week: 0, month: 0, quarter: 0, older: 0 }) });

    const byContractor = await tx.execute<{ id: string; name: string; completed: number; on_time: number; with_target: number; days: string | null; reopened: number }>(sql`
      select c.id, c.name,
        count(*) filter (where ${completed})::int as completed,
        count(*) filter (where ${onTime})::int as on_time,
        count(*) filter (where ${completed} and w.target_date is not null)::int as with_target,
        avg(extract(epoch from w.completed_at - w.created_at) / 86400) filter (where ${completed})::text as days,
        count(*) filter (where exists (
          select 1 from maintenance.work_order_events e
          where e.work_order_id = w.id and e.event_type = 'status_changed' and e.to_value = 'reopened'
            and ${inPeriod(sql`e.created_at`, timezone, from, to)}))::int as reopened
      from maintenance.work_orders w
      join contractors.contractors c on c.id = w.contractor_id
      where ${where}
      group by c.id, c.name`);
    for (const item of byContractor.rows) {
      if (item.completed === 0 && item.reopened === 0) continue;
      contractors.set(item.id, {
        contractorId: item.id,
        name: item.name,
        completed: item.completed,
        onTime: item.on_time,
        withTarget: item.with_target,
        averageDays: item.days === null ? null : Number(item.days),
        reopened: item.reopened,
        invoiced: null,
      });
    }
  }

  if (moneyScope) {
    const where = condition(moneyScope, sql`i.property_id`, propertyId);
    const invoiced = sql`i.status <> 'voided' and i.invoice_date between ${from}::date and ${to}::date`;
    const perProperty = await tx.execute<{ property_id: string; invoiced: string; outstanding: string }>(sql`
      select i.property_id, coalesce(sum(i.total) filter (where ${invoiced}), 0)::text as invoiced,
        coalesce(sum(i.total - b.paid - b.credited) filter (where i.status <> 'voided'), 0)::text as outstanding
      from finance.invoices i cross join lateral (select ${paidSql(sql`i.id`)} as paid, ${creditedSql(sql`i.id`)} as credited) b
      where ${where} group by i.property_id`);
    for (const item of perProperty.rows) {
      const target = row(item.property_id);
      target.invoiced = decimalToCents(item.invoiced);
      target.outstanding = decimalToCents(item.outstanding);
      summary.invoiced += target.invoiced;
      summary.outstanding += target.outstanding;
    }
    const payments = await tx.execute<{ property_id: string; paid: string }>(sql`
      select p.property_id, sum(p.amount)::text as paid from finance.payments p
      where ${condition(moneyScope, sql`p.property_id`, propertyId)} and p.kind = 'payment'
        and not exists (select 1 from finance.payments r where r.reverses_payment_id = p.id)
        and p.paid_on between ${from}::date and ${to}::date
      group by p.property_id`);
    for (const item of payments.rows) {
      const target = row(item.property_id);
      target.paid = decimalToCents(item.paid);
      summary.paid += target.paid;
    }

    const byContractor = await tx.execute<{ id: string; name: string; invoiced: string }>(sql`
      select c.id, c.name, sum(i.total)::text as invoiced from finance.invoices i join contractors.contractors c on c.id = i.contractor_id
      where ${where} and ${invoiced} group by c.id, c.name`);
    for (const item of byContractor.rows) {
      const existing = contractors.get(item.id);
      if (existing) existing.invoiced = decimalToCents(item.invoiced);
      else contractors.set(item.id, { contractorId: item.id, name: item.name, completed: 0, onTime: 0, withTarget: 0, averageDays: null, reopened: 0, invoiced: decimalToCents(item.invoiced) });
    }
    if (workScope) for (const item of contractors.values()) item.invoiced ??= 0;
  }

  // Every listed property gets a row; zeros where a section covers it, blanks where it doesn't.
  const covers = (scope: "all" | ReadonlySet<string> | null, id: string) => scope === "all" || (scope !== null && scope.has(id));
  for (const property of properties) {
    if (propertyId && property.id !== propertyId) continue;
    const item = row(property.id);
    if (covers(requestScope, property.id)) {
      item.received ??= 0;
      item.openRequests ??= 0;
    }
    if (covers(workScope, property.id)) {
      item.completed ??= 0;
      item.onTime ??= 0;
      item.withTarget ??= 0;
    }
    if (covers(moneyScope, property.id)) {
      item.invoiced ??= 0;
      item.paid ??= 0;
      item.outstanding ??= 0;
    }
  }
  const byProperty = [...rows.values()].filter((item) => item.propertyName !== "").sort((a, b) => a.propertyName.localeCompare(b.propertyName));

  return {
    period: filter.period,
    from,
    to,
    properties,
    propertyId,
    sections: { maintenance: requestScope !== null, work: workScope !== null, money: moneyScope !== null },
    summary,
    byProperty,
    contractors: [...contractors.values()].sort((a, b) => b.completed - a.completed || (b.invoiced ?? 0) - (a.invoiced ?? 0) || a.name.localeCompare(b.name)).slice(0, 50),
    backlog,
    categories,
    repeats,
  };
}
