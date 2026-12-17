import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { centsToDecimal, decimalToCents, parseCents } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import { REQUEST_CATEGORIES, REQUEST_PRIORITIES } from "@/modules/maintenance/schema";
import { createWorkOrder } from "@/modules/maintenance/work-orders";
import { canManageAssetsAt, linkAsset } from "@/modules/assets/service";
import { INTERVAL_UNITS, MAX_LEAD_DAYS, RECURRENCE_KINDS, type OCCURRENCE_STATUSES, type SCHEDULE_STATUSES } from "@/modules/preventive/schema";
import { nextDue, type IntervalUnit, type LastOccurrence, type Recurrence, type RecurrenceKind } from "@/modules/preventive/recurrence";

/**
 * Preventive maintenance (spec 10). Staff with preventive.view see the
 * schedules of the properties their grants cover; preventive.manage adds and
 * changes them and acts on what is due. Owners see (never change) the
 * schedules of the properties they own. The daily run creates each due date
 * once (unique per schedule and date), as a member who manages the property,
 * and creates the work order when the schedule asks for it and that member
 * may manage work orders there.
 */

export type PreventivePortal = "manager" | "landlord";
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];
export type OccurrenceStatus = (typeof OCCURRENCE_STATUSES)[number];
/** What an occurrence means now: its own status, or its work order's. */
export type OccurrenceState = "open" | "in_progress" | "done" | "skipped";

const COMPLETED_WORK = ["completed", "verified", "closed"];
const DUE_WINDOW_DAYS = 30;
const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const isUuid = (value: unknown): value is string => typeof value === "string" && z.uuid().safeParse(value).success;
const property = (propertyId: string) => ({ kind: "property" as const, propertyId });

function viewScope(context: AccessContext, portal: PreventivePortal): "all" | ReadonlySet<string> | null {
  if (portal === "manager") {
    const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "preventive.view");
    if (filter.all) return "all";
    return filter.propertyIds.size > 0 ? filter.propertyIds : null;
  }
  const owns = context.grants.some((grant) => grant.relationship === "ownership" && grant.permissions.has("preventive.view"));
  return owns && context.ownedPropertyIds.size > 0 ? context.ownedPropertyIds : null;
}

const scopeCondition = (scope: "all" | ReadonlySet<string>, column: SQL): SQL => (scope === "all" ? sql`true` : sql`${column} = any(${uuidArray(scope)}::uuid[])`);

export function canViewPreventive(context: AccessContext, portal: PreventivePortal): boolean {
  return viewScope(context, portal) !== null;
}

export function canManagePreventiveAt(context: AccessContext, propertyId: string): boolean {
  return accessBasis(context, "preventive.manage", property(propertyId)) === "staff";
}

export function canAddSchedules(context: AccessContext): boolean {
  return context.grants.some((grant) => grant.relationship === null && grant.permissions.has("preventive.manage"));
}

function viewBasis(context: AccessContext, portal: PreventivePortal, propertyId: string): boolean {
  const basis = accessBasis(context, "preventive.view", property(propertyId));
  return portal === "manager" ? basis === "staff" : basis === "owner";
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

type ScheduleRow = {
  id: string;
  property_id: string;
  property_name: string;
  unit_id: string | null;
  unit_number: string | null;
  asset_id: string | null;
  asset_reference: string | null;
  asset_name: string | null;
  name: string;
  category: string;
  priority: string;
  recurrence: RecurrenceKind;
  interval_count: number;
  interval_unit: IntervalUnit;
  season_months: number[] | null;
  starts_on: string;
  ends_on: string | null;
  lead_days: number;
  status: ScheduleStatus;
  last_due_on: string | null;
  last_status: OccurrenceStatus | null;
  last_closed_on: string | null;
  last_work_status: string | null;
  last_work_completed_on: string | null;
};

const SCHEDULE_COLUMNS = (timezone: string) => sql`
  s.id, s.property_id, p.name as property_name, s.unit_id, u.unit_number, s.asset_id, a.reference as asset_reference, a.name as asset_name,
  s.name, s.category, s.priority, s.recurrence, s.interval_count, s.interval_unit, s.season_months, s.starts_on::text as starts_on,
  s.ends_on::text as ends_on, s.lead_days, s.status,
  lo.due_on::text as last_due_on, lo.status as last_status, lo.closed_on::text as last_closed_on, lw.status as last_work_status,
  (lw.completed_at at time zone ${timezone})::date::text as last_work_completed_on`;

const SCHEDULE_JOINS = sql`
  join portfolio.properties p on p.id = s.property_id
  left join portfolio.units u on u.id = s.unit_id
  left join assets.assets a on a.id = s.asset_id
  left join lateral (select o.due_on, o.status, o.closed_on, o.work_order_id from preventive.service_occurrences o
    where o.schedule_id = s.id order by o.due_on desc limit 1) lo on true
  left join maintenance.work_orders lw on lw.id = lo.work_order_id`;

/** An occurrence's meaning now, from its own status and its work order's. */
export function occurrenceState(status: OccurrenceStatus, workStatus: string | null): OccurrenceState {
  if (status === "done" || status === "skipped") return status;
  if (status === "work_order") {
    if (workStatus && COMPLETED_WORK.includes(workStatus)) return "done";
    if (workStatus === "cancelled") return "open";
    return "in_progress";
  }
  return "open";
}

function lastOccurrence(row: ScheduleRow): LastOccurrence | null {
  if (!row.last_due_on || !row.last_status) return null;
  const state = occurrenceState(row.last_status, row.last_work_status);
  return {
    dueOn: row.last_due_on,
    state: state === "in_progress" ? "open" : state,
    closedOn: row.last_status === "work_order" ? row.last_work_completed_on : row.last_closed_on,
  };
}

const recurrenceOf = (row: ScheduleRow): Recurrence => ({
  recurrence: row.recurrence,
  intervalCount: row.interval_count,
  intervalUnit: row.interval_unit,
  seasonMonths: row.season_months,
  startsOn: row.starts_on,
  endsOn: row.ends_on,
});

export interface ScheduleListItem {
  id: string;
  name: string;
  propertyId: string;
  propertyName: string;
  unitNumber: string | null;
  asset: { id: string; reference: string; name: string } | null;
  category: string;
  recurrence: Recurrence;
  status: ScheduleStatus;
  /** The date the next occurrence falls due; null when none is coming (ended, or waiting for the last one). */
  nextDueOn: string | null;
}

function toListItem(row: ScheduleRow, today: string): ScheduleListItem {
  const last = lastOccurrence(row);
  const recurrence = recurrenceOf(row);
  // An open last occurrence is what is due; otherwise the next one.
  const upcoming = last && last.state === "open" ? last.dueOn : row.status === "active" ? nextDue(recurrence, last, today) : null;
  return {
    id: row.id,
    name: row.name,
    propertyId: row.property_id,
    propertyName: row.property_name,
    unitNumber: row.unit_number,
    asset: row.asset_id && row.asset_reference && row.asset_name ? { id: row.asset_id, reference: row.asset_reference, name: row.asset_name } : null,
    category: row.category,
    recurrence,
    status: row.status,
    nextDueOn: upcoming,
  };
}

export async function listSchedules(
  tx: Transaction,
  context: AccessContext,
  portal: PreventivePortal,
  filter: { propertyId?: string; assetId?: string; view?: "active" | "all" } = {},
): Promise<ScheduleListItem[]> {
  const scope = viewScope(context, portal);
  if (!scope) return [];
  const conditions: SQL[] = [scopeCondition(scope, sql`s.property_id`)];
  if (isUuid(filter.propertyId)) conditions.push(sql`s.property_id = ${filter.propertyId}::uuid`);
  if (isUuid(filter.assetId)) conditions.push(sql`s.asset_id = ${filter.assetId}::uuid`);
  if ((filter.view ?? "active") === "active") conditions.push(sql`s.status <> 'ended'`);
  const result = await tx.execute<ScheduleRow>(sql`
    select ${SCHEDULE_COLUMNS(context.organization.timezone)} from preventive.service_schedules s ${SCHEDULE_JOINS}
    where ${sql.join(conditions, sql` and `)}
    order by p.name, s.name limit 500`);
  const today = localToday(context.organization.timezone);
  return result.rows.map((row) => toListItem(row, today)).sort((a, b) => (a.nextDueOn ?? "9999").localeCompare(b.nextDueOn ?? "9999") || a.name.localeCompare(b.name));
}

export interface DueItem {
  id: string;
  scheduleId: string;
  name: string;
  propertyName: string;
  unitNumber: string | null;
  assetName: string | null;
  dueOn: string;
  state: OccurrenceState;
  workOrder: { id: string; reference: string; title: string; status: string } | null;
  canManage: boolean;
}

/** Occurrences still to do: overdue, or due within 30 days. */
export async function dueOccurrences(tx: Transaction, context: AccessContext, portal: PreventivePortal, filter: { propertyId?: string } = {}): Promise<DueItem[]> {
  const scope = viewScope(context, portal);
  if (!scope) return [];
  const today = localToday(context.organization.timezone);
  const result = await tx.execute<{
    id: string;
    schedule_id: string;
    name: string;
    property_id: string;
    property_name: string;
    unit_number: string | null;
    asset_name: string | null;
    due_on: string;
    status: OccurrenceStatus;
    work_order_id: string | null;
    work_order_reference: string | null;
    work_order_title: string | null;
    work_order_status: string | null;
  }>(sql`
    select o.id, s.id as schedule_id, s.name, s.property_id, p.name as property_name, u.unit_number, a.name as asset_name, o.due_on::text as due_on, o.status,
      w.id as work_order_id, w.reference as work_order_reference, w.title as work_order_title, w.status as work_order_status
    from preventive.service_occurrences o
    join preventive.service_schedules s on s.id = o.schedule_id
    join portfolio.properties p on p.id = s.property_id
    left join portfolio.units u on u.id = s.unit_id
    left join assets.assets a on a.id = s.asset_id
    left join maintenance.work_orders w on w.id = o.work_order_id
    where ${scopeCondition(scope, sql`s.property_id`)} ${isUuid(filter.propertyId) ? sql`and s.property_id = ${filter.propertyId}::uuid` : sql``}
      and o.status in ('open', 'work_order') and o.due_on <= ${today}::date + ${DUE_WINDOW_DAYS}::int
      and (w.id is null or w.status <> all(${`{${COMPLETED_WORK.join(",")}}`}::text[]))
    order by o.due_on, s.name limit 500`);
  const staff = portal === "manager";
  return result.rows.map((row) => ({
    id: row.id,
    scheduleId: row.schedule_id,
    name: row.name,
    propertyName: row.property_name,
    unitNumber: row.unit_number,
    assetName: row.asset_name,
    dueOn: row.due_on,
    state: occurrenceState(row.status, row.work_order_status),
    // Owners don't see draft work orders anywhere.
    workOrder:
      row.work_order_id && row.work_order_reference && row.work_order_status && (staff || row.work_order_status !== "draft")
        ? { id: row.work_order_id, reference: row.work_order_reference, title: row.work_order_title ?? row.work_order_reference, status: row.work_order_status }
        : null,
    canManage: staff && canManagePreventiveAt(context, row.property_id),
  }));
}

export interface OccurrenceView {
  id: string;
  dueOn: string;
  state: OccurrenceState;
  closedOn: string | null;
  note: string | null;
  workOrder: { id: string; reference: string; title: string; status: string } | null;
}

export interface ScheduleDetail extends ScheduleListItem {
  unitId: string | null;
  priority: string;
  checklist: string | null;
  leadDays: number;
  contractor: { id: string; name: string } | null;
  estimate: number | null;
  currency: string;
  autoWorkOrder: boolean;
  rowVersion: number;
  occurrences: OccurrenceView[];
  canManage: boolean;
}

export async function getSchedule(tx: Transaction, context: AccessContext, portal: PreventivePortal, scheduleId: string): Promise<ScheduleDetail | null> {
  if (!isUuid(scheduleId)) return null;
  const timezone = context.organization.timezone;
  const found = await tx.execute<
    ScheduleRow & { checklist: string | null; contractor_id: string | null; contractor_name: string | null; estimate: string | null; currency: string; auto_work_order: boolean; row_version: number }
  >(sql`
    select ${SCHEDULE_COLUMNS(timezone)}, s.checklist, s.contractor_id, c.name as contractor_name, s.estimate::text as estimate, s.currency, s.auto_work_order, s.row_version
    from preventive.service_schedules s ${SCHEDULE_JOINS}
    left join contractors.contractors c on c.id = s.contractor_id
    where s.id = ${scheduleId}::uuid`);
  const row = found.rows[0];
  if (!row || !viewBasis(context, portal, row.property_id)) return null;
  const staff = portal === "manager";
  const occurrences = await tx.execute<{
    id: string;
    due_on: string;
    status: OccurrenceStatus;
    closed_on: string | null;
    note: string | null;
    work_order_id: string | null;
    work_order_reference: string | null;
    work_order_title: string | null;
    work_order_status: string | null;
    work_completed_on: string | null;
  }>(sql`
    select o.id, o.due_on::text as due_on, o.status, o.closed_on::text as closed_on, o.note, w.id as work_order_id, w.reference as work_order_reference, w.title as work_order_title,
      w.status as work_order_status, (w.completed_at at time zone ${timezone})::date::text as work_completed_on
    from preventive.service_occurrences o left join maintenance.work_orders w on w.id = o.work_order_id
    where o.schedule_id = ${scheduleId}::uuid order by o.due_on desc limit 50`);
  const today = localToday(timezone);
  return {
    ...toListItem(row, today),
    unitId: row.unit_id,
    priority: row.priority,
    checklist: row.checklist,
    leadDays: row.lead_days,
    contractor: row.contractor_id && row.contractor_name ? { id: row.contractor_id, name: row.contractor_name } : null,
    estimate: row.estimate === null ? null : decimalToCents(row.estimate),
    currency: row.currency,
    autoWorkOrder: row.auto_work_order,
    rowVersion: row.row_version,
    occurrences: occurrences.rows.map((item) => {
      const state = occurrenceState(item.status, item.work_order_status);
      return {
        id: item.id,
        dueOn: item.due_on,
        state,
        closedOn: item.status === "work_order" ? (state === "done" ? item.work_completed_on : null) : item.closed_on,
        note: staff ? item.note : null,
        workOrder:
          item.work_order_id && item.work_order_reference && item.work_order_status && (staff || item.work_order_status !== "draft")
            ? { id: item.work_order_id, reference: item.work_order_reference, title: item.work_order_title ?? item.work_order_reference, status: item.work_order_status }
            : null,
      };
    }),
    canManage: staff && canManagePreventiveAt(context, row.property_id),
  };
}

/** Properties in the caller's scope, for the property filter. */
export async function preventiveProperties(tx: Transaction, context: AccessContext, portal: PreventivePortal): Promise<{ id: string; name: string }[]> {
  const scope = viewScope(context, portal);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; name: string }>(sql`
    select p.id, p.name from portfolio.properties p where p.archived_at is null and ${scopeCondition(scope, sql`p.id`)} order by p.name`);
  return result.rows;
}

export interface ScheduleOptions {
  locations: { value: string; label: string; propertyId: string }[];
  assets: { id: string; label: string; propertyId: string; unitId: string | null }[];
  contractors: { id: string; name: string }[];
}

/** Places, assets and contractors for the schedule form: only properties the caller manages schedules at. */
export async function scheduleOptions(tx: Transaction, context: AccessContext): Promise<ScheduleOptions> {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "preventive.manage");
  if (!filter.all && filter.propertyIds.size === 0) return { locations: [], assets: [], contractors: [] };
  const within = (column: SQL) => (filter.all ? sql`true` : sql`${column} = any(${uuidArray(filter.propertyIds)}::uuid[])`);
  const places = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number
    from portfolio.properties p left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null and ${within(sql`p.id`)} order by p.name, u.unit_number nulls first`);
  const locations: ScheduleOptions["locations"] = [];
  const seen = new Set<string>();
  for (const row of places.rows) {
    if (!seen.has(row.property_id)) {
      seen.add(row.property_id);
      locations.push({ value: `p:${row.property_id}`, label: row.property_name, propertyId: row.property_id });
    }
    if (row.unit_id) locations.push({ value: `u:${row.unit_id}`, label: `${row.property_name} · ${row.unit_number}`, propertyId: row.property_id });
  }
  const assets = holdsAssetView(context)
    ? (
        await tx.execute<{ id: string; name: string; location: string | null; property_id: string; unit_id: string | null }>(sql`
          select a.id, a.name, a.location, a.property_id, a.unit_id from assets.assets a
          where a.status <> 'retired' and ${within(sql`a.property_id`)} order by a.name limit 500`)
      ).rows
        .filter((row) => accessBasis(context, "asset.view", property(row.property_id)) === "staff")
        .map((row) => ({ id: row.id, label: [row.name, row.location].filter(Boolean).join(" · "), propertyId: row.property_id, unitId: row.unit_id }))
    : [];
  const contractors = context.grants.some((grant) => grant.relationship === null && grant.permissions.has("contractor.view"))
    ? (await tx.execute<{ id: string; name: string }>(sql`select c.id, c.name from contractors.contractors c where c.status = 'active' order by c.name limit 500`)).rows
    : [];
  return { locations, assets, contractors };
}

const holdsAssetView = (context: AccessContext) => context.grants.some((grant) => grant.relationship === null && grant.permissions.has("asset.view"));

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : null));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
const optionalUuid = z
  .string()
  .optional()
  .transform((value) => (value ? value : null))
  .pipe(z.uuid().nullable());

export const scheduleInput = z.object({
  location: z.string().trim().regex(/^[pu]:[0-9a-f-]{36}$/i),
  assetId: optionalUuid,
  name: z.string().trim().min(1).max(120),
  category: z.enum(REQUEST_CATEGORIES),
  priority: z.enum(REQUEST_PRIORITIES),
  recurrence: z.enum(RECURRENCE_KINDS),
  intervalCount: z.coerce.number().int().min(1).max(120),
  intervalUnit: z.enum(INTERVAL_UNITS),
  seasonMonths: z.array(z.coerce.number().int().min(1).max(12)).max(12),
  startsOn: isoDate,
  endsOn: z
    .string()
    .optional()
    .transform((value) => (value ? value : null))
    .pipe(isoDate.nullable()),
  leadDays: z.coerce.number().int().min(0).max(MAX_LEAD_DAYS),
  contractorId: optionalUuid,
  estimate: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? (parseCents(value) ?? -1) : null))
    .pipe(z.number().int().nonnegative().nullable()),
  autoWorkOrder: z.boolean(),
  checklist: optionalText(4000),
});

const SCHEDULE_MESSAGES: Record<string, string> = {
  location: "Choose where it is.",
  assetId: "Choose an asset at that place.",
  name: "Enter a name.",
  category: "Choose a category.",
  priority: "Choose a priority.",
  intervalCount: "Enter 1 to 120.",
  seasonMonths: "Choose at least one month.",
  startsOn: "Enter the start date.",
  endsOn: "Enter a valid end date.",
  leadDays: `Enter 0 to ${MAX_LEAD_DAYS} days.`,
  contractorId: "Choose a contractor.",
  estimate: "Enter amounts like 1250.00.",
};

type ScheduleInput = z.infer<typeof scheduleInput>;

function parseSchedule(raw: unknown): ScheduleInput {
  const parsed = scheduleInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(SCHEDULE_MESSAGES[field] ?? "Check the schedule details.", { field });
  }
  const input = parsed.data;
  if (input.recurrence === "seasonal" && input.seasonMonths.length === 0) throw validationFailed(SCHEDULE_MESSAGES.seasonMonths!, { field: "seasonMonths" });
  if (input.endsOn && input.endsOn < input.startsOn) throw validationFailed("The end date can't be before the start.", { field: "endsOn" });
  return input;
}

/** Resolves the place, asset and contractor, checking each against the caller's scope. */
async function resolveTarget(tx: Transaction, context: AccessContext, input: ScheduleInput): Promise<{ propertyId: string; unitId: string | null }> {
  const [kind, id] = input.location.split(":") as ["p" | "u", string];
  const found =
    kind === "u"
      ? await tx.execute<{ property_id: string; unit_id: string | null }>(sql`
          select u.property_id, u.id as unit_id from portfolio.units u join portfolio.properties p on p.id = u.property_id
          where u.id = ${id}::uuid and u.archived_at is null and p.archived_at is null`)
      : await tx.execute<{ property_id: string; unit_id: string | null }>(sql`
          select p.id as property_id, null::uuid as unit_id from portfolio.properties p where p.id = ${id}::uuid and p.archived_at is null`);
  const place = found.rows[0];
  if (!place || !canManagePreventiveAt(context, place.property_id)) throw validationFailed("Choose where it is.", { field: "location" });
  if (input.assetId) {
    const asset = await tx.execute<{ property_id: string; unit_id: string | null; status: string }>(sql`
      select property_id, unit_id, status from assets.assets where id = ${input.assetId}::uuid`);
    const row = asset.rows[0];
    if (
      !row ||
      row.status === "retired" ||
      row.property_id !== place.property_id ||
      (place.unit_id && row.unit_id && row.unit_id !== place.unit_id) ||
      accessBasis(context, "asset.view", property(row.property_id)) !== "staff"
    )
      throw validationFailed(SCHEDULE_MESSAGES.assetId!, { field: "assetId" });
  }
  if (input.contractorId) {
    const contractor = await tx.execute(sql`select 1 from contractors.contractors where id = ${input.contractorId}::uuid and status = 'active'`);
    if (contractor.rows.length === 0) throw validationFailed(SCHEDULE_MESSAGES.contractorId!, { field: "contractorId" });
  }
  return { propertyId: place.property_id, unitId: place.unit_id };
}

async function audit(tx: Transaction, context: AccessContext, action: string, resourceId: string, details: Record<string, unknown> = {}): Promise<void> {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType: "service_schedule", resourceId, outcome: "success", details });
}

const money = (cents: number | null) => (cents === null ? null : centsToDecimal(cents));
const months = (input: ScheduleInput) => (input.recurrence === "seasonal" ? `{${[...new Set(input.seasonMonths)].sort((a, b) => a - b).join(",")}}` : null);

export async function createSchedule(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  if (!canAddSchedules(context)) throw forbidden();
  const input = parseSchedule(raw);
  const target = await resolveTarget(tx, context, input);
  const created = await tx.execute<{ id: string }>(sql`
    insert into preventive.service_schedules (organization_id, property_id, unit_id, asset_id, name, category, priority, checklist, recurrence, interval_count,
      interval_unit, season_months, starts_on, ends_on, lead_days, contractor_id, estimate, currency, auto_work_order, created_by, updated_by)
    values (${context.organization.id}::uuid, ${target.propertyId}::uuid, ${target.unitId}::uuid, ${input.assetId}::uuid, ${input.name}, ${input.category},
      ${input.priority}, ${input.checklist}, ${input.recurrence}, ${input.intervalCount}, ${input.intervalUnit}, ${months(input)}::smallint[], ${input.startsOn}::date,
      ${input.endsOn}::date, ${input.leadDays}, ${input.contractorId}::uuid, ${money(input.estimate)}::numeric, ${context.organization.currency}, ${input.autoWorkOrder},
      ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = created.rows[0]!.id;
  await audit(tx, context, "service_schedule.created", id, { name: input.name });
  return { id };
}

async function lockSchedule(tx: Transaction, context: AccessContext, scheduleId: string, rowVersion?: number) {
  if (!isUuid(scheduleId)) throw notFoundError();
  const found = await tx.execute<{ id: string; property_id: string; status: ScheduleStatus; row_version: number }>(sql`
    select id, property_id, status, row_version from preventive.service_schedules where id = ${scheduleId}::uuid for update`);
  const row = found.rows[0];
  if (!row || accessBasis(context, "preventive.view", property(row.property_id)) !== "staff") throw notFoundError();
  if (!canManagePreventiveAt(context, row.property_id)) throw forbidden();
  if (rowVersion !== undefined && row.row_version !== rowVersion) throw new AppError("version_conflict", "This schedule changed. Refresh the page.");
  return row;
}

export async function updateSchedule(tx: Transaction, context: AccessContext, scheduleId: string, raw: unknown, rowVersion: number): Promise<void> {
  const current = await lockSchedule(tx, context, scheduleId, rowVersion);
  if (current.status === "ended") throw new AppError("conflict", "This schedule has ended.");
  const input = parseSchedule(raw);
  const target = await resolveTarget(tx, context, input);
  if (target.propertyId !== current.property_id) throw validationFailed("Schedules can't move to another property.", { field: "location" });
  await tx.execute(sql`
    update preventive.service_schedules set unit_id = ${target.unitId}::uuid, asset_id = ${input.assetId}::uuid, name = ${input.name}, category = ${input.category},
      priority = ${input.priority}, checklist = ${input.checklist}, recurrence = ${input.recurrence}, interval_count = ${input.intervalCount},
      interval_unit = ${input.intervalUnit}, season_months = ${months(input)}::smallint[], starts_on = ${input.startsOn}::date, ends_on = ${input.endsOn}::date,
      lead_days = ${input.leadDays}, contractor_id = ${input.contractorId}::uuid, estimate = ${money(input.estimate)}::numeric,
      auto_work_order = ${input.autoWorkOrder}, updated_by = ${context.userId}::uuid
    where id = ${scheduleId}::uuid`);
  await audit(tx, context, "service_schedule.updated", scheduleId);
}

const STATUS_CHANGES: Record<"pause" | "resume" | "end", { from: ScheduleStatus[]; to: ScheduleStatus }> = {
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  end: { from: ["active", "paused"], to: "ended" },
};

/** Pauses, resumes or ends a schedule. Ending also skips anything still open that has no work order. */
export async function setScheduleStatus(tx: Transaction, context: AccessContext, scheduleId: string, change: string, rowVersion: number): Promise<void> {
  if (!(change in STATUS_CHANGES)) throw validationFailed("Choose an action.");
  const rule = STATUS_CHANGES[change as keyof typeof STATUS_CHANGES];
  const current = await lockSchedule(tx, context, scheduleId, rowVersion);
  if (!rule.from.includes(current.status)) throw new AppError("conflict", "This schedule changed. Refresh the page.");
  await tx.execute(sql`update preventive.service_schedules set status = ${rule.to}, updated_by = ${context.userId}::uuid where id = ${scheduleId}::uuid`);
  if (rule.to === "ended") {
    await tx.execute(sql`
      update preventive.service_occurrences set status = 'skipped', closed_on = ${localToday(context.organization.timezone)}::date, updated_at = now(),
        updated_by = ${context.userId}::uuid
      where schedule_id = ${scheduleId}::uuid and status = 'open'`);
  }
  await audit(tx, context, `service_schedule.${rule.to}`, scheduleId);
}

type LockedOccurrence = {
  id: string;
  schedule_id: string;
  due_on: string;
  status: OccurrenceStatus;
  work_order_id: string | null;
  work_status: string | null;
  property_id: string;
  unit_id: string | null;
  asset_id: string | null;
  name: string;
  category: string;
  priority: string;
  checklist: string | null;
  contractor_id: string | null;
  contractor_active: boolean | null;
};

async function lockOccurrence(tx: Transaction, context: AccessContext, occurrenceId: string): Promise<LockedOccurrence> {
  if (!isUuid(occurrenceId)) throw notFoundError();
  const found = await tx.execute<LockedOccurrence>(sql`
    select o.id, o.schedule_id, o.due_on::text as due_on, o.status, o.work_order_id, w.status as work_status, s.property_id, s.unit_id, s.asset_id, s.name,
      s.category, s.priority, s.checklist, s.contractor_id, c.status = 'active' as contractor_active
    from preventive.service_occurrences o
    join preventive.service_schedules s on s.id = o.schedule_id
    left join maintenance.work_orders w on w.id = o.work_order_id
    left join contractors.contractors c on c.id = s.contractor_id
    where o.id = ${occurrenceId}::uuid for update of o`);
  const row = found.rows[0];
  if (!row || accessBasis(context, "preventive.view", property(row.property_id)) !== "staff") throw notFoundError();
  if (!canManagePreventiveAt(context, row.property_id)) throw forbidden();
  return row;
}

async function startWorkOrder(tx: Transaction, context: AccessContext, occurrence: LockedOccurrence): Promise<{ id: string; reference: string }> {
  const lines = occurrence.checklist ? occurrence.checklist : occurrence.name;
  const created = await createWorkOrder(tx, context, {
    propertyId: occurrence.property_id,
    unitId: occurrence.unit_id ?? undefined,
    category: occurrence.category,
    title: occurrence.name,
    description: lines,
    priority: occurrence.priority,
    targetDate: occurrence.due_on,
    contractorId: occurrence.contractor_id && occurrence.contractor_active ? occurrence.contractor_id : undefined,
  });
  await tx.execute(sql`
    update preventive.service_occurrences set status = 'work_order', work_order_id = ${created.id}::uuid, closed_on = null, note = null, updated_at = now(),
      updated_by = ${context.userId}::uuid
    where id = ${occurrence.id}::uuid`);
  if (occurrence.asset_id && canManageAssetsAt(context, occurrence.property_id)) {
    await linkAsset(tx, context, { workOrderId: created.id, assetId: occurrence.asset_id }).catch((error: unknown) => {
      // A retired asset can't be linked; the work order stands without it.
      if (!(error instanceof AppError)) throw error;
    });
  }
  await audit(tx, context, "service_schedule.work_order_created", occurrence.schedule_id, { occurrenceId: occurrence.id, workOrderId: created.id });
  return created;
}

/** Creates the work order for a due occurrence (or a fresh one when the last was cancelled). */
export async function createOccurrenceWorkOrder(tx: Transaction, context: AccessContext, occurrenceId: string): Promise<{ id: string; reference: string }> {
  const occurrence = await lockOccurrence(tx, context, occurrenceId);
  if (occurrenceState(occurrence.status, occurrence.work_status) !== "open") throw new AppError("conflict", "This service already has a work order.");
  return startWorkOrder(tx, context, occurrence);
}

const closeInput = z.object({ occurrenceId: z.uuid(), action: z.enum(["done", "skip"]), note: optionalText(2000) });

/** Marks an occurrence done (without a work order) or skipped. */
export async function closeOccurrence(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = closeInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Choose an action.");
  const input = parsed.data;
  const occurrence = await lockOccurrence(tx, context, input.occurrenceId);
  if (occurrenceState(occurrence.status, occurrence.work_status) !== "open") throw new AppError("conflict", "This service has a work order.");
  const status = input.action === "done" ? "done" : "skipped";
  await tx.execute(sql`
    update preventive.service_occurrences set status = ${status}, work_order_id = null, closed_on = ${localToday(context.organization.timezone)}::date,
      note = ${input.note}, updated_at = now(), updated_by = ${context.userId}::uuid
    where id = ${occurrence.id}::uuid`);
  await audit(tx, context, `service_schedule.occurrence_${status}`, occurrence.schedule_id, { occurrenceId: occurrence.id });
}

// ---------------------------------------------------------------------------
// Daily run
// ---------------------------------------------------------------------------

/** At most this many occurrences per schedule per run (a short interval catching up is spread over days). */
const PER_SCHEDULE = 5;

/**
 * Creates the occurrences that have come within their lead time, for every
 * active schedule the caller manages, and their work orders when the
 * schedule asks and the caller may manage work orders there. Runs in the
 * caller's own scope; returns how many occurrences were created.
 */
export async function generateOccurrences(tx: Transaction, context: AccessContext, now: Date = new Date()): Promise<number> {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "preventive.manage");
  if (!filter.all && filter.propertyIds.size === 0) return 0;
  const today = localToday(context.organization.timezone, now);
  const schedules = await tx.execute<ScheduleRow & { auto_work_order: boolean }>(sql`
    select ${SCHEDULE_COLUMNS(context.organization.timezone)}, s.auto_work_order from preventive.service_schedules s ${SCHEDULE_JOINS}
    where s.status = 'active' and ${filter.all ? sql`true` : sql`s.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`}
    order by s.created_at limit 1000`);
  let created = 0;
  for (const schedule of schedules.rows) {
    let row = schedule;
    for (let step = 0; step < PER_SCHEDULE; step += 1) {
      const due = nextDue(recurrenceOf(row), lastOccurrence(row), today);
      if (!due || addDaysIso(due, -row.lead_days) > today) break;
      // A savepoint per occurrence: a work order that can't be created (say, a blocked contractor)
      // leaves the occurrence open for staff, and never stops the rest of the run.
      const occurrenceId = await tx.transaction(async (savepoint) => {
        const inserted = await savepoint.execute<{ id: string }>(sql`
          insert into preventive.service_occurrences (organization_id, schedule_id, due_on, created_by, updated_by)
          values (${context.organization.id}::uuid, ${row.id}::uuid, ${due}::date, ${context.userId}::uuid, ${context.userId}::uuid)
          on conflict do nothing returning id`);
        return inserted.rows[0]?.id ?? null;
      });
      if (!occurrenceId) break;
      created += 1;
      if (row.auto_work_order && accessBasis(context, "work_order.manage", property(row.property_id)) === "staff") {
        try {
          await tx.transaction(async (savepoint) => startWorkOrder(savepoint, context, await lockOccurrence(savepoint, context, occurrenceId)));
        } catch (error) {
          console.error("preventive: work order not created", { scheduleId: row.id, error: error instanceof Error ? error.message : "unknown" });
        }
      }
      row = { ...row, last_due_on: due, last_status: "open", last_closed_on: null, last_work_status: null, last_work_completed_on: null };
      // Only fixed and seasonal schedules can have another occurrence before this one is done.
      if (row.recurrence === "after_completion") break;
    }
  }
  return created;
}

function addDaysIso(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
