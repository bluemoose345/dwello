import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { ensureAuthorized, withdrawOpenApproval } from "@/modules/finance/authority";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { PermissionCode } from "@/server/authz/catalog";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { enqueueEvent } from "@/server/outbox/enqueue";
import { centsToDecimal, decimalToCents, parseCents } from "@/modules/finance/money";
import { linkedRequestIds, notifyAboutRequest, notifyJobContractor } from "@/modules/notifications/service";
import {
  REQUEST_CATEGORIES,
  REQUEST_PRIORITIES,
  WORK_ORDER_STATUSES,
  requestEvents,
  workOrderEvents,
  workOrderRequests,
  workOrders,
} from "@/modules/maintenance/schema";
import type { RequestPriority } from "@/modules/maintenance/requests";

/**
 * Work orders (spec 5): the repair assignment, staff only. Status changes
 * follow WORK_ORDER_TRANSITIONS on the server. Assigning a contractor needs
 * authorization: until approval limits arrive (Phase 3), the person who
 * assigns records a delegated authorization, which is audited.
 */

export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

export const OPEN_WORK_ORDER_STATUSES: readonly WorkOrderStatus[] = [
  "draft",
  "awaiting_quote",
  "awaiting_authorization",
  "authorized",
  "assigned",
  "scheduled",
  "in_progress",
  "on_hold",
  "reopened",
];

/** Statuses in which the contractor is authorized and working; tenants see the contractor then. */
export const ACTIVE_ASSIGNMENT_STATUSES: readonly WorkOrderStatus[] = ["assigned", "scheduled", "in_progress"];

const NEEDS_CONTRACTOR: readonly WorkOrderStatus[] = ["assigned", "scheduled", "in_progress", "completed", "verified"];

export const WORK_ORDER_TRANSITIONS: Record<WorkOrderStatus, readonly WorkOrderStatus[]> = {
  draft: ["awaiting_quote", "awaiting_authorization", "authorized", "assigned", "on_hold", "cancelled"],
  awaiting_quote: ["awaiting_authorization", "authorized", "assigned", "on_hold", "cancelled"],
  awaiting_authorization: ["authorized", "awaiting_quote", "assigned", "on_hold", "cancelled"],
  authorized: ["assigned", "on_hold", "cancelled"],
  assigned: ["scheduled", "in_progress", "on_hold", "cancelled"],
  scheduled: ["in_progress", "assigned", "on_hold", "cancelled"],
  in_progress: ["completed", "on_hold"],
  completed: ["verified", "reopened"],
  verified: ["closed", "reopened"],
  closed: ["reopened"],
  on_hold: ["draft", "assigned", "scheduled", "in_progress", "cancelled"],
  cancelled: ["reopened"],
  reopened: ["assigned", "scheduled", "in_progress", "on_hold", "cancelled"],
};

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const textArray = (values: readonly string[]) => `{${values.join(",")}}`;
const versionConflict = () => new AppError("version_conflict", "This work order changed. Refresh the page.");

/** Timeline entries that carry amounts; shown only to staff who may see approvals. */
const FINANCIAL_EVENT_TYPES = ["authorized", "approval_requested", "approval_approved", "approval_declined", "approval_info_requested", "approval_withdrawn", "change_order_added", "invoice_recorded"] as const;

function staffBasis(context: AccessContext, permission: PermissionCode, propertyId: string): boolean {
  return accessBasis(context, permission, { kind: "property", propertyId }) === "staff";
}

/** Property ids (or all) that the given grants open for work_order.view, as SQL on alias w. */
function propertyCondition(context: AccessContext, grants: AccessContext["grants"]): SQL {
  const filter = propertyFilter({ ...context, grants }, "work_order.view");
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return sql`false`;
  return sql`w.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`;
}

/**
 * SQL condition on alias w: work orders on properties the caller may see as
 * staff, and with owners: true also those on properties they own (landlord
 * portal), except drafts. Occupants never see work orders.
 */
function visibleWorkOrders(context: AccessContext, owners = false): SQL {
  const staff = propertyCondition(context, context.grants.filter((grant) => grant.relationship === null));
  if (!owners) return staff;
  const owned = propertyCondition(context, context.grants.filter((grant) => grant.relationship === "ownership"));
  return sql`(${staff} or (${owned} and w.status <> 'draft'))`;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface WorkOrderListItem {
  id: string;
  reference: string;
  title: string;
  category: string;
  priority: RequestPriority;
  status: WorkOrderStatus;
  propertyId: string;
  propertyName: string;
  unitNumber: string | null;
  contractorName: string | null;
  targetDate: string | null;
  overdue: boolean;
  createdAt: Date;
}

type ListRow = {
  id: string;
  reference: string;
  title: string;
  category: string;
  priority: RequestPriority;
  status: WorkOrderStatus;
  property_id: string;
  property_name: string;
  unit_number: string | null;
  contractor_name: string | null;
  target_date: string | null;
  overdue: boolean;
  created_at: Date | string;
};

const listColumns = (context: AccessContext) => sql`
  w.id, w.reference, w.title, w.category, w.priority, w.status, w.property_id, p.name as property_name,
  u.unit_number, c.name as contractor_name, to_char(w.target_date, 'YYYY-MM-DD') as target_date,
  (w.target_date < (now() at time zone ${context.organization.timezone})::date
    and w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[])) as overdue,
  w.created_at`;

const listItem = (row: ListRow): WorkOrderListItem => ({
  id: row.id,
  reference: row.reference,
  title: row.title,
  category: row.category,
  priority: row.priority,
  status: row.status,
  propertyId: row.property_id,
  propertyName: row.property_name,
  unitNumber: row.unit_number,
  contractorName: row.contractor_name,
  targetDate: row.target_date,
  overdue: row.overdue,
  createdAt: new Date(row.created_at),
});

export async function listWorkOrders(
  tx: Transaction,
  context: AccessContext,
  filter: { view?: "open" | "all"; contractorId?: string; limit?: number; owners?: boolean } = {},
): Promise<WorkOrderListItem[]> {
  const status = filter.view === "all" ? sql`true` : sql`w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[])`;
  const contractor = filter.contractorId && z.uuid().safeParse(filter.contractorId).success ? sql`w.contractor_id = ${filter.contractorId}::uuid` : sql`true`;
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 500);
  const result = await tx.execute<ListRow>(sql`
    select ${listColumns(context)}
    from maintenance.work_orders w
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    left join contractors.contractors c on c.id = w.contractor_id
    where ${visibleWorkOrders(context, filter.owners)} and ${status} and ${contractor}
    order by (w.priority = 'emergency' and w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[])) desc,
      w.target_date nulls last, w.created_at desc
    limit ${limit}`);
  return result.rows.map(listItem);
}

/** completedWithTarget: completed this calendar year with a target date; completedOnTime: of those, done by it. */
export type WorkOrderSummary = { open: number; overdue: number; unassigned: number; completedWithTarget: number; completedOnTime: number };

export async function workOrderSummary(tx: Transaction, context: AccessContext, options: { owners?: boolean } = {}): Promise<WorkOrderSummary> {
  const today = sql`(now() at time zone ${context.organization.timezone})::date`;
  const completedThisYear = sql`w.completed_at is not null and w.target_date is not null
    and date_trunc('year', w.completed_at at time zone ${context.organization.timezone}) = date_trunc('year', ${today}::timestamp)`;
  const result = await tx.execute<WorkOrderSummary>(sql`
    select
      count(*) filter (where w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[]))::int as open,
      count(*) filter (where w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[])
        and w.target_date < ${today})::int as overdue,
      count(*) filter (where w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[]) and w.contractor_id is null)::int as unassigned,
      count(*) filter (where ${completedThisYear})::int as "completedWithTarget",
      count(*) filter (where ${completedThisYear} and (w.completed_at at time zone ${context.organization.timezone})::date <= w.target_date)::int as "completedOnTime"
    from maintenance.work_orders w where ${visibleWorkOrders(context, options.owners)}`);
  return result.rows[0] ?? { open: 0, overdue: 0, unassigned: 0, completedWithTarget: 0, completedOnTime: 0 };
}

export interface WorkOrderEventView {
  id: string;
  eventType: string;
  body: string | null;
  fromValue: string | null;
  toValue: string | null;
  actorName: string | null;
  createdAt: Date;
}

export interface LinkedRequestView {
  id: string;
  reference: string;
  title: string;
  status: string;
}

export interface WorkOrderDetail extends WorkOrderListItem {
  rowVersion: number;
  unitId: string | null;
  description: string;
  accessNotes: string | null;
  contractorId: string | null;
  contractorStatus: string | null;
  contractorPhone: string | null;
  contractorEmail: string | null;
  contractorExpired: number;
  contactId: string | null;
  contactName: string | null;
  authorizedAt: Date | null;
  authorizedByName: string | null;
  startedOn: string | null;
  /** Cents; shown to staff who see approvals. */
  estimatedCost: number | null;
  actualCost: number | null;
  showCosts: boolean;
  requests: LinkedRequestView[];
  events: WorkOrderEventView[];
  canManage: boolean;
  nextStatuses: readonly WorkOrderStatus[];
}

export async function getWorkOrder(tx: Transaction, context: AccessContext, workOrderId: string): Promise<WorkOrderDetail | null> {
  if (!z.uuid().safeParse(workOrderId).success) return null;
  const result = await tx.execute<
    ListRow & {
      row_version: number;
      unit_id: string | null;
      description: string;
      access_notes: string | null;
      contractor_id: string | null;
      contractor_status: string | null;
      contractor_phone: string | null;
      contractor_email: string | null;
      contractor_expired: number;
      contact_id: string | null;
      contact_name: string | null;
      authorized_at: Date | string | null;
      authorized_by_name: string | null;
      started_on: string | null;
      estimated_cost: string | null;
      actual_cost: string | null;
    }
  >(sql`
    select ${listColumns(context)}, w.row_version, w.unit_id, w.description, w.access_notes, w.contractor_id,
      c.status as contractor_status, coalesce(k.phone, c.phone) as contractor_phone, coalesce(k.email, c.email) as contractor_email,
      (select count(*)::int from contractors.compliance_items ci where ci.contractor_id = c.id and ci.active
        and ci.expires_on < (now() at time zone ${context.organization.timezone})::date) as contractor_expired,
      k.id as contact_id, k.name as contact_name, w.authorized_at, ap.display_name as authorized_by_name,
      w.started_on::text as started_on, w.estimated_cost, w.actual_cost
    from maintenance.work_orders w
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    left join contractors.contractors c on c.id = w.contractor_id
    left join contractors.contacts k on k.id = w.contractor_contact_id
    left join identity.user_profiles ap on ap.user_id = w.authorized_by
    where w.id = ${workOrderId}::uuid and ${visibleWorkOrders(context)}`);
  const row = result.rows[0];
  if (!row) return null;

  const linked = await tx.execute<{ id: string; reference: string; title: string; status: string }>(sql`
    select r.id, r.reference, r.title, r.status
    from maintenance.work_order_requests l join maintenance.requests r on r.id = l.request_id
    where l.work_order_id = ${workOrderId}::uuid order by r.created_at`);
  const events = await tx.execute<{
    id: string;
    event_type: string;
    body: string | null;
    from_value: string | null;
    to_value: string | null;
    actor_name: string | null;
    created_at: Date | string;
  }>(sql`
    select e.id, e.event_type, e.body, e.from_value, e.to_value, up.display_name as actor_name, e.created_at
    from maintenance.work_order_events e left join identity.user_profiles up on up.user_id = e.actor_user_id
    where e.work_order_id = ${workOrderId}::uuid ${
      staffBasis(context, "approval.view", row.property_id) ? sql`` : sql`and e.event_type not in (${sql.join(FINANCIAL_EVENT_TYPES.map((type) => sql`${type}`), sql`, `)})`
    }
    order by e.created_at, e.id`);

  const canManage = staffBasis(context, "work_order.manage", row.property_id);
  return {
    ...listItem(row),
    rowVersion: Number(row.row_version),
    unitId: row.unit_id,
    description: row.description,
    accessNotes: row.access_notes,
    contractorId: row.contractor_id,
    contractorStatus: row.contractor_status,
    contractorPhone: row.contractor_phone,
    contractorEmail: row.contractor_email,
    contractorExpired: row.contractor_expired ?? 0,
    contactId: row.contact_id,
    contactName: row.contact_name,
    authorizedAt: row.authorized_at ? new Date(row.authorized_at) : null,
    authorizedByName: row.authorized_by_name,
    ...costsOf(row, staffBasis(context, "approval.view", row.property_id)),
    requests: linked.rows,
    events: events.rows.map((event) => ({
      id: event.id,
      eventType: event.event_type,
      body: event.body,
      fromValue: event.from_value,
      toValue: event.to_value,
      actorName: event.actor_name,
      createdAt: new Date(event.created_at),
    })),
    canManage,
    nextStatuses: canManage ? WORK_ORDER_TRANSITIONS[row.status] : [],
  };
}

/** Timeline entries an owner sees: progress and money, never internal notes or edits. */
const OWNER_EVENT_TYPES = [
  "created",
  "status_changed",
  "priority_changed",
  "assigned",
  "quote_selected",
  "authorized",
  "approval_requested",
  "approval_approved",
  "approval_declined",
  "approval_info_requested",
  "approval_withdrawn",
  "change_order_added",
  "invoice_recorded",
] as const;

export interface OwnerWorkOrderDetail extends WorkOrderListItem {
  description: string;
  authorizedAt: Date | null;
  completedAt: Date | null;
  events: WorkOrderEventView[];
}

/**
 * A work order on a property the caller owns (landlord portal): what is being
 * done, by whom and when, and its timeline without notes, note text, access
 * instructions or contractor contact details.
 */
export async function getOwnerWorkOrder(tx: Transaction, context: AccessContext, workOrderId: string): Promise<OwnerWorkOrderDetail | null> {
  if (!z.uuid().safeParse(workOrderId).success) return null;
  const result = await tx.execute<ListRow & { description: string; authorized_at: Date | string | null; completed_at: Date | string | null }>(sql`
    select ${listColumns(context)}, w.description, w.authorized_at, w.completed_at
    from maintenance.work_orders w
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    left join contractors.contractors c on c.id = w.contractor_id
    where w.id = ${workOrderId}::uuid and ${visibleWorkOrders(context, true)}`);
  const row = result.rows[0];
  if (!row || accessBasis(context, "work_order.view", { kind: "property", propertyId: row.property_id }) !== "owner") return null;
  const events = await tx.execute<{ id: string; event_type: string; from_value: string | null; to_value: string | null; actor_name: string | null; created_at: Date | string }>(sql`
    select e.id, e.event_type, e.from_value, e.to_value, up.display_name as actor_name, e.created_at
    from maintenance.work_order_events e left join identity.user_profiles up on up.user_id = e.actor_user_id
    where e.work_order_id = ${workOrderId}::uuid and e.event_type in (${sql.join(OWNER_EVENT_TYPES.map((type) => sql`${type}`), sql`, `)})
    order by e.created_at, e.id`);
  return {
    ...listItem(row),
    description: row.description,
    authorizedAt: row.authorized_at ? new Date(row.authorized_at) : null,
    completedAt: row.completed_at ? new Date(row.completed_at) : null,
    events: events.rows.map((event) => ({
      id: event.id,
      eventType: event.event_type,
      body: null,
      fromValue: event.from_value,
      toValue: event.to_value,
      actorName: event.actor_name,
      createdAt: new Date(event.created_at),
    })),
  };
}

/** Work orders for one request, as each kind of viewer may see them. */
export interface RequestWorkOrderView {
  id: string | null;
  reference: string | null;
  title: string | null;
  status: WorkOrderStatus;
  contractorName: string | null;
  contractorPhone: string | null;
}

export async function workOrdersForRequest(
  tx: Transaction,
  context: AccessContext,
  request: { id: string; propertyId: string; basis: "staff" | "owner" | "occupant" },
): Promise<RequestWorkOrderView[]> {
  const staff = request.basis === "staff" && staffBasis(context, "work_order.view", request.propertyId);
  const result = await tx.execute<{ id: string; reference: string; title: string; status: WorkOrderStatus; contractor_name: string | null; contractor_phone: string | null }>(sql`
    select w.id, w.reference, w.title, w.status, c.name as contractor_name, coalesce(k.phone, c.phone) as contractor_phone
    from maintenance.work_order_requests l
    join maintenance.work_orders w on w.id = l.work_order_id
    left join contractors.contractors c on c.id = w.contractor_id
    left join contractors.contacts k on k.id = w.contractor_contact_id
    where l.request_id = ${request.id}::uuid
    order by w.created_at`);
  if (staff) {
    return result.rows.map((row) => ({ id: row.id, reference: row.reference, title: row.title, status: row.status, contractorName: row.contractor_name, contractorPhone: row.contractor_phone }));
  }
  // Tenants and owners: only the authorized contractor and how to reach them, while the job is active.
  return result.rows
    .filter((row) => ACTIVE_ASSIGNMENT_STATUSES.includes(row.status) && row.contractor_name)
    .map((row) => ({ id: null, reference: null, title: null, status: row.status, contractorName: row.contractor_name, contractorPhone: row.contractor_phone }));
}

// ---------------------------------------------------------------------------
// Form options
// ---------------------------------------------------------------------------

export interface WorkOrderOptions {
  properties: { id: string; name: string; units: { id: string; unitNumber: string }[] }[];
  contractors: { id: string; name: string; trades: string[]; expired: number; contacts: { id: string; name: string; role: string }[] }[];
}

/** Properties the caller may create work orders for, and contractors that may be assigned. */
export async function workOrderOptions(tx: Transaction, context: AccessContext): Promise<WorkOrderOptions> {
  const places = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number
    from portfolio.properties p left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null order by p.name, u.unit_number`);
  const properties = new Map<string, WorkOrderOptions["properties"][number]>();
  for (const row of places.rows) {
    if (!staffBasis(context, "work_order.manage", row.property_id)) continue;
    const entry = properties.get(row.property_id) ?? { id: row.property_id, name: row.property_name, units: [] };
    if (row.unit_id && row.unit_number) entry.units.push({ id: row.unit_id, unitNumber: row.unit_number });
    properties.set(row.property_id, entry);
  }
  const people = await tx.execute<{ id: string; name: string; trades: string[]; expired: number; contact_id: string | null; contact_name: string | null; contact_role: string | null }>(sql`
    select c.id, c.name, c.trades,
      (select count(*)::int from contractors.compliance_items ci where ci.contractor_id = c.id and ci.active
        and ci.expires_on < (now() at time zone ${context.organization.timezone})::date) as expired,
      k.id as contact_id, k.name as contact_name, k.role as contact_role
    from contractors.contractors c left join contractors.contacts k on k.contractor_id = c.id and k.active
    where c.status = 'active' order by c.name, k.is_primary desc, k.name`);
  const contractorMap = new Map<string, WorkOrderOptions["contractors"][number]>();
  for (const row of people.rows) {
    const entry = contractorMap.get(row.id) ?? { id: row.id, name: row.name, trades: row.trades, expired: row.expired, contacts: [] };
    if (row.contact_id && row.contact_name && row.contact_role) entry.contacts.push({ id: row.contact_id, name: row.contact_name, role: row.contact_role });
    contractorMap.set(row.id, entry);
  }
  return { properties: [...properties.values()], contractors: [...contractorMap.values()] };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

const optionalUuid = z
  .string()
  .optional()
  .transform((value) => (value ? value : null))
  .refine((value) => value === null || z.uuid().safeParse(value).success);

const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : null))
  .refine((value) => value === null || z.iso.date().safeParse(value).success);

export const createWorkOrderInput = z.object({
  propertyId: z.uuid(),
  unitId: optionalUuid,
  category: z.enum(REQUEST_CATEGORIES),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(4000),
  priority: z.enum(REQUEST_PRIORITIES),
  targetDate: optionalDate,
  accessNotes: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .transform((value) => (value ? value : null)),
  contractorId: optionalUuid,
  contractorContactId: optionalUuid,
  requestId: optionalUuid,
});

const CREATE_MESSAGES: Record<string, string> = {
  propertyId: "Select a property.",
  unitId: "Select a unit.",
  category: "Select a category.",
  title: "Enter a title.",
  description: "Describe the work.",
  priority: "Select a priority.",
  targetDate: "Enter a valid target date.",
  accessNotes: "Access notes are too long.",
  contractorId: "Select a contractor.",
  contractorContactId: "Select a contact.",
};

/** Adds an entry to a work order's history. */
export async function workOrderEvent(
  tx: Transaction,
  context: AccessContext,
  workOrderId: string,
  values: { eventType: (typeof workOrderEvents.$inferInsert)["eventType"]; body?: string | null; fromValue?: string | null; toValue?: string | null },
) {
  // clock_timestamp, not now(): several events in one transaction keep their order.
  await tx.insert(workOrderEvents).values({ organizationId: context.organization.id, workOrderId, actorUserId: context.userId, createdAt: sql`clock_timestamp()`, ...values });
}

async function audit(tx: Transaction, context: AccessContext, action: string, workOrderId: string, details: Record<string, unknown>) {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action,
    resourceType: "work_order",
    resourceId: workOrderId,
    outcome: "success",
    details,
  });
}

/** An assignable contractor (active) and, optionally, one of its active contacts. Returns the contractor's name. */
async function checkContractor(tx: Transaction, contractorId: string, contactId: string | null): Promise<string> {
  const found = await tx.execute<{ name: string; status: string }>(sql`select c.name, c.status from contractors.contractors c where c.id = ${contractorId}::uuid`);
  const contractor = found.rows[0];
  if (!contractor) throw validationFailed("Select a contractor.", { field: "contractorId" });
  if (contractor.status !== "active") throw new AppError("conflict", `${contractor.name} isn't available for work.`);
  if (contactId) {
    const contact = await tx.execute(sql`select 1 from contractors.contacts k where k.id = ${contactId}::uuid and k.contractor_id = ${contractorId}::uuid and k.active`);
    if (contact.rows.length === 0) throw validationFailed("Select a contact.", { field: "contractorContactId" });
  }
  return contractor.name;
}

/**
 * Cancels the work order's scheduled visits (all, or only those booked with
 * contractors other than keepContractorId). Returns how many were cancelled.
 */
async function cancelOpenVisits(tx: Transaction, context: AccessContext, workOrderId: string, keepContractorId: string | null): Promise<number> {
  const cancelled = await tx.execute<{ id: string }>(sql`
    update maintenance.appointments set status = 'cancelled', updated_by = ${context.userId}::uuid
    where work_order_id = ${workOrderId}::uuid and status = 'scheduled'
      ${keepContractorId ? sql`and contractor_id <> ${keepContractorId}::uuid` : sql``}
    returning id`);
  for (const row of cancelled.rows) {
    await tx.execute(sql`
      insert into maintenance.appointment_events (organization_id, appointment_id, event_type, actor_user_id, created_at)
      values (${context.organization.id}::uuid, ${row.id}::uuid, 'cancelled', ${context.userId}::uuid, clock_timestamp())`);
    await enqueueEvent(tx, {
      organizationId: context.organization.id,
      eventType: "maintenance.appointment.cancelled",
      aggregateType: "appointment",
      aggregateId: row.id,
      actorUserId: context.userId,
      payload: { workOrderId },
    });
  }
  if (cancelled.rows.length > 0) {
    for (const requestId of await linkedRequestIds(tx, workOrderId)) {
      await notifyAboutRequest(tx, context, { eventType: "appointment.cancelled", requestId, occupant: { title: "Visit Cancelled" } });
    }
  }
  return cancelled.rows.length;
}

/** Moves linked requests along with the job: open requests go In Progress; finished jobs complete them. */
async function syncRequests(
  tx: Transaction,
  context: AccessContext,
  workOrderId: string,
  workOrderStatus: WorkOrderStatus,
  options: { notify?: boolean } = {},
): Promise<void> {
  let from: string[];
  let to: "in_progress" | "completed";
  if (["assigned", "scheduled", "in_progress"].includes(workOrderStatus)) {
    from = ["submitted", "reviewing"];
    to = "in_progress";
  } else if (workOrderStatus === "completed") {
    from = ["in_progress"];
    to = "completed";
  } else {
    return;
  }
  // A request completes only when none of its other work orders is still open.
  const result = await tx.execute<{ id: string; status: string }>(sql`
    select r.id, r.status from maintenance.work_order_requests l join maintenance.requests r on r.id = l.request_id
    where l.work_order_id = ${workOrderId}::uuid and r.status = any(${textArray(from)}::text[])
      ${
        to === "completed"
          ? sql`and not exists (select 1 from maintenance.work_order_requests l2 join maintenance.work_orders w2 on w2.id = l2.work_order_id
              where l2.request_id = r.id and w2.id <> ${workOrderId}::uuid and w2.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[]))`
          : sql``
      }
    for update of r`);
  for (const request of result.rows) {
    await tx.execute(sql`
      update maintenance.requests set status = ${to}, updated_by = ${context.userId}::uuid,
        triaged_at = coalesce(triaged_at, now()), triaged_by = coalesce(triaged_by, ${context.userId}::uuid),
        completed_at = case when ${to} = 'completed' then now() else completed_at end
      where id = ${request.id}::uuid`);
    await tx.insert(requestEvents).values({
      createdAt: sql`clock_timestamp()`,
      organizationId: context.organization.id,
      requestId: request.id,
      eventType: "status_changed",
      visibility: "shared",
      fromValue: request.status,
      toValue: to,
      actorUserId: context.userId,
    });
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "request.status_changed",
      resourceType: "maintenance_request",
      resourceId: request.id,
      outcome: "success",
      details: { from: request.status, to, workOrderId },
    });
    if (options.notify !== false) {
      await notifyAboutRequest(tx, context, {
        eventType: "request.status_changed",
        requestId: request.id,
        occupant: { title: to === "completed" ? "Request Completed" : "Request In Progress" },
      });
    }
  }
}

/** Tells the households on a job's requests that a contractor has it. */
async function notifyContractorAssigned(tx: Transaction, context: AccessContext, workOrderId: string): Promise<void> {
  for (const requestId of await linkedRequestIds(tx, workOrderId)) {
    await notifyAboutRequest(tx, context, { eventType: "request.contractor_assigned", requestId, occupant: { title: "Contractor Assigned" } });
  }
  await notifyJobContractor(tx, context, { eventType: "work_order.contractor_assigned", workOrderId, title: "New Job" });
}

export async function createWorkOrder(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  const parsed = createWorkOrderInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(CREATE_MESSAGES[field] ?? "Check the details and try again.", { field });
  }
  const input = parsed.data;
  if (!staffBasis(context, "work_order.manage", input.propertyId)) {
    if (!staffBasis(context, "work_order.view", input.propertyId)) throw notFoundError();
    throw forbidden();
  }
  if (input.unitId) {
    const unit = await tx.execute(sql`select 1 from portfolio.units u where u.id = ${input.unitId}::uuid and u.property_id = ${input.propertyId}::uuid and u.archived_at is null`);
    if (unit.rows.length === 0) throw validationFailed("Select a unit.", { field: "unitId" });
  }
  if (input.contractorContactId && !input.contractorId) throw validationFailed("Select a contractor.", { field: "contractorId" });
  const contractorName = input.contractorId ? await checkContractor(tx, input.contractorId, input.contractorContactId) : null;
  if (input.requestId) {
    const request = await tx.execute(sql`select 1 from maintenance.requests r where r.id = ${input.requestId}::uuid and r.property_id = ${input.propertyId}::uuid`);
    if (request.rows.length === 0 || !staffBasis(context, "request.view", input.propertyId)) throw validationFailed("That request isn't at this property.", { field: "requestId" });
  }

  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'WO') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate a work order reference");
  const status: WorkOrderStatus = input.contractorId ? "assigned" : "draft";
  const { requestId, ...values } = input;
  const [created] = await tx
    .insert(workOrders)
    .values({ organizationId: context.organization.id, reference, ...values, status, createdBy: context.userId, updatedBy: context.userId })
    .returning({ id: workOrders.id });
  if (!created) throw new Error("Work order insert returned no row");

  await workOrderEvent(tx, context, created.id, { eventType: "created", toValue: status });
  await audit(tx, context, "work_order.created", created.id, { reference, status, priority: input.priority });
  if (requestId) {
    await tx.insert(workOrderRequests).values({ organizationId: context.organization.id, workOrderId: created.id, requestId, linkedBy: context.userId });
    await workOrderEvent(tx, context, created.id, { eventType: "request_linked", toValue: requestId });
  }
  if (contractorName) {
    await workOrderEvent(tx, context, created.id, { eventType: "assigned", toValue: contractorName });
    await ensureAuthorized(tx, context, { id: created.id, propertyId: input.propertyId, priority: input.priority }, { contractorId: input.contractorId });
    await audit(tx, context, "work_order.assigned", created.id, { contractorId: input.contractorId });
    await syncRequests(tx, context, created.id, status, { notify: false });
    await notifyContractorAssigned(tx, context, created.id);
  }
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType: "maintenance.work_order.created",
    aggregateType: "work_order",
    aggregateId: created.id,
    actorUserId: context.userId,
    payload: { reference, status },
  });
  return { id: created.id, reference };
}

export type LockedWorkOrder = { id: string; propertyId: string; status: WorkOrderStatus; priority: string; contractorId: string | null; rowVersion: number };

/** Locks a work order the caller may manage (not found when they may not even see it). */
export async function lockForManage(tx: Transaction, context: AccessContext, workOrderId: string, rowVersion?: number): Promise<LockedWorkOrder> {
  if (!z.uuid().safeParse(workOrderId).success) throw notFoundError();
  const result = await tx.execute<{ id: string; property_id: string; status: WorkOrderStatus; priority: string; contractor_id: string | null; row_version: number }>(sql`
    select w.id, w.property_id, w.status, w.priority, w.contractor_id, w.row_version from maintenance.work_orders w where w.id = ${workOrderId}::uuid for update`);
  const row = result.rows[0];
  if (!row || !staffBasis(context, "work_order.view", row.property_id)) throw notFoundError();
  if (!staffBasis(context, "work_order.manage", row.property_id)) throw forbidden();
  if (rowVersion !== undefined && Number(row.row_version) !== rowVersion) throw versionConflict();
  return { id: row.id, propertyId: row.property_id, status: row.status, priority: row.priority, contractorId: row.contractor_id, rowVersion: Number(row.row_version) };
}

const statusInput = z.object({ workOrderId: z.uuid(), status: z.enum(WORK_ORDER_STATUSES), rowVersion: z.number().int().positive(), note: z.string().trim().max(4000).optional() });

export async function changeWorkOrderStatus(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = statusInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Select a status.", { field: "status" });
  const input = parsed.data;
  const current = await lockForManage(tx, context, input.workOrderId, input.rowVersion);
  if (current.status === input.status) return;
  if (!WORK_ORDER_TRANSITIONS[current.status].includes(input.status)) throw new AppError("conflict", "That status change isn't allowed.");
  if (NEEDS_CONTRACTOR.includes(input.status) && !current.contractorId) throw new AppError("conflict", "Assign a contractor first.");

  await applyWorkOrderStatus(tx, context, current, input.status, input.note || null);
  // The contractor hears when staff stop, reopen or pause their job.
  const notice = CONTRACTOR_STATUS_NOTICES[input.status];
  if (notice) await notifyJobContractor(tx, context, { eventType: `work_order.${input.status}`, workOrderId: current.id, title: notice });
}

const CONTRACTOR_STATUS_NOTICES: Partial<Record<WorkOrderStatus, string>> = { cancelled: "Job Cancelled", reopened: "Job Reopened", on_hold: "Job On Hold" };

/**
 * Moves a locked work order to a new status (already checked against the
 * rules): timestamps, history, audit, linked requests, open visits and the
 * outbox, in the caller's transaction.
 */
export async function applyWorkOrderStatus(tx: Transaction, context: AccessContext, current: LockedWorkOrder, to: WorkOrderStatus, note: string | null = null): Promise<void> {
  await tx.execute(sql`
    update maintenance.work_orders set
      status = ${to},
      completed_at = case when ${to} = 'completed' then now() when ${to} = 'reopened' then null else completed_at end,
      verified_at = case when ${to} = 'verified' then now() when ${to} = 'reopened' then null else verified_at end,
      verified_by = case when ${to} = 'verified' then ${context.userId}::uuid when ${to} = 'reopened' then null else verified_by end,
      closed_at = case when ${to} in ('closed', 'cancelled') then now() when ${to} = 'reopened' then null else closed_at end,
      updated_by = ${context.userId}::uuid
    where id = ${current.id}::uuid`);
  if (to === "authorized" || to === "assigned") await ensureAuthorized(tx, context, current, { contractorId: current.contractorId });
  await workOrderEvent(tx, context, current.id, { eventType: "status_changed", fromValue: current.status, toValue: to, body: note });
  await audit(tx, context, "work_order.status_changed", current.id, { from: current.status, to });
  await syncRequests(tx, context, current.id, to);
  if (to === "cancelled" || to === "closed") await cancelOpenVisits(tx, context, current.id, null);
  if (to === "cancelled") await withdrawOpenApproval(tx, context, current.id, "Work order cancelled.");
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType: "maintenance.work_order.status_changed",
    aggregateType: "work_order",
    aggregateId: current.id,
    actorUserId: context.userId,
    payload: { from: current.status, to },
  });
}

export const ASSIGNABLE_STATUSES: readonly WorkOrderStatus[] = ["draft", "awaiting_quote", "awaiting_authorization", "authorized", "assigned", "scheduled", "on_hold", "reopened"];
const assignInput = z.object({ workOrderId: z.uuid(), contractorId: z.uuid(), contractorContactId: optionalUuid, rowVersion: z.number().int().positive() });

/** Assigns (or changes) the contractor. A draft, authorized or reopened job becomes Assigned. */
export async function assignContractor(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = assignInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Select a contractor.", { field: "contractorId" });
  const input = parsed.data;
  const current = await lockForManage(tx, context, input.workOrderId, input.rowVersion);
  if (!ASSIGNABLE_STATUSES.includes(current.status)) throw new AppError("conflict", "This work order can't be reassigned now.");
  const name = await checkContractor(tx, input.contractorId, input.contractorContactId);
  // A new contractor doesn't inherit the old one's visits.
  const dropped = current.contractorId && current.contractorId !== input.contractorId ? await cancelOpenVisits(tx, context, current.id, input.contractorId) : 0;
  const nextStatus: WorkOrderStatus = ["draft", "awaiting_quote", "awaiting_authorization", "authorized", "reopened"].includes(current.status)
    ? "assigned"
    : current.status === "scheduled" && dropped > 0
      ? "assigned"
      : current.status;
  await tx.execute(sql`
    update maintenance.work_orders set contractor_id = ${input.contractorId}::uuid, contractor_contact_id = ${input.contractorContactId}::uuid,
      status = ${nextStatus}, updated_by = ${context.userId}::uuid
    where id = ${current.id}::uuid`);
  await workOrderEvent(tx, context, current.id, { eventType: "assigned", toValue: name });
  await ensureAuthorized(tx, context, current, { contractorId: input.contractorId });
  await audit(tx, context, "work_order.assigned", current.id, { contractorId: input.contractorId, previousContractorId: current.contractorId });
  if (nextStatus !== current.status) {
    await workOrderEvent(tx, context, current.id, { eventType: "status_changed", fromValue: current.status, toValue: nextStatus });
    await syncRequests(tx, context, current.id, nextStatus, { notify: false });
  }
  if (current.contractorId !== input.contractorId) await notifyContractorAssigned(tx, context, current.id);
}

const priorityInput = z.object({ workOrderId: z.uuid(), priority: z.enum(REQUEST_PRIORITIES), rowVersion: z.number().int().positive() });

export async function setWorkOrderPriority(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = priorityInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Select a priority.", { field: "priority" });
  const input = parsed.data;
  const current = await lockForManage(tx, context, input.workOrderId, input.rowVersion);
  if (current.priority === input.priority) return;
  await tx.execute(sql`update maintenance.work_orders set priority = ${input.priority}, updated_by = ${context.userId}::uuid where id = ${current.id}::uuid`);
  await workOrderEvent(tx, context, current.id, { eventType: "priority_changed", fromValue: current.priority, toValue: input.priority });
  await audit(tx, context, "work_order.priority_changed", current.id, { from: current.priority, to: input.priority });
}

const noteInput = z.object({ workOrderId: z.uuid(), body: z.string().trim().min(1).max(4000) });

export async function addWorkOrderNote(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = noteInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Enter a note.", { field: "body" });
  const current = await lockForManage(tx, context, parsed.data.workOrderId);
  await workOrderEvent(tx, context, current.id, { eventType: "note", body: parsed.data.body });
}

const linkInput = z.object({ workOrderId: z.uuid(), requestId: z.uuid() });

/** Links another request at the same property (one job can fix several reports). */
export async function linkRequest(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = linkInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Select a request.", { field: "requestId" });
  const current = await lockForManage(tx, context, parsed.data.workOrderId);
  const request = await tx.execute(sql`select 1 from maintenance.requests r where r.id = ${parsed.data.requestId}::uuid and r.property_id = ${current.propertyId}::uuid`);
  if (request.rows.length === 0 || !staffBasis(context, "request.view", current.propertyId)) throw validationFailed("That request isn't at this property.", { field: "requestId" });
  const inserted = await tx.execute(sql`
    insert into maintenance.work_order_requests (organization_id, work_order_id, request_id, linked_by)
    values (${context.organization.id}::uuid, ${current.id}::uuid, ${parsed.data.requestId}::uuid, ${context.userId}::uuid)
    on conflict (organization_id, work_order_id, request_id) do nothing returning id`);
  if (inserted.rows.length === 0) return;
  await workOrderEvent(tx, context, current.id, { eventType: "request_linked", toValue: parsed.data.requestId });
  await audit(tx, context, "work_order.request_linked", current.id, { requestId: parsed.data.requestId });
  await syncRequests(tx, context, current.id, current.status);
}

/** Open requests at the work order's property that aren't linked yet. */
export async function linkableRequests(tx: Transaction, context: AccessContext, workOrderId: string, propertyId: string): Promise<LinkedRequestView[]> {
  if (!staffBasis(context, "request.view", propertyId)) return [];
  const result = await tx.execute<{ id: string; reference: string; title: string; status: string }>(sql`
    select r.id, r.reference, r.title, r.status from maintenance.requests r
    where r.property_id = ${propertyId}::uuid and r.status in ('submitted', 'reviewing', 'in_progress', 'on_hold')
      and not exists (select 1 from maintenance.work_order_requests l where l.request_id = r.id and l.work_order_id = ${workOrderId}::uuid)
    order by r.created_at desc limit 50`);
  return result.rows;
}

function costsOf(row: { started_on: string | null; estimated_cost: string | null; actual_cost: string | null }, showCosts: boolean) {
  return {
    startedOn: row.started_on,
    estimatedCost: showCosts && row.estimated_cost !== null ? decimalToCents(row.estimated_cost) : null,
    actualCost: showCosts && row.actual_cost !== null ? decimalToCents(row.actual_cost) : null,
    showCosts,
  };
}

const costsInput = z.object({
  workOrderId: z.uuid(),
  startedOn: z.union([z.literal(""), z.iso.date()]),
  expected: z.string().max(20),
  actual: z.string().max(20),
});

/** Started date, expected and actual cost, as kept on an imported work list. Staff who manage the work order and see approvals. */
export async function updateWorkOrderCosts(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = costsInput.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error.issues[0]?.path[0] === "startedOn" ? "Enter a date." : "Check the details and try again.");
  const input = parsed.data;
  const current = await lockForManage(tx, context, input.workOrderId);
  if (!staffBasis(context, "approval.view", current.propertyId)) throw forbidden();
  const expected = parseCents(input.expected);
  if (expected === null) throw validationFailed("Enter an amount like 1250.00.", { field: "expected" });
  const actual = parseCents(input.actual);
  if (actual === null) throw validationFailed("Enter an amount like 1250.00.", { field: "actual" });
  await tx
    .update(workOrders)
    .set({
      startedOn: input.startedOn || null,
      estimatedCost: input.expected.trim() ? centsToDecimal(expected) : null,
      actualCost: input.actual.trim() ? centsToDecimal(actual) : null,
      updatedBy: context.userId,
    })
    .where(sql`${workOrders.id} = ${current.id}::uuid`);
  await audit(tx, context, "work_order.costs_updated", current.id, {});
}
