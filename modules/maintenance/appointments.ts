import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { enqueueEvent } from "@/server/outbox/enqueue";
import { APPOINTMENT_RESPONSES, APPOINTMENT_STATUSES, appointmentEvents } from "@/modules/maintenance/schema";
import { requestBasis } from "@/modules/maintenance/requests";
import { linkedRequestIds, notifyAboutRequest, notifyJobContractor } from "@/modules/notifications/service";
import { formatWindow } from "@/components/maintenance/format";
import { ACTIVE_ASSIGNMENT_STATUSES, applyWorkOrderStatus, lockForManage, type LockedWorkOrder, type WorkOrderStatus } from "@/modules/maintenance/work-orders";

/**
 * Appointments (spec 5, 9): contractor visits for a work order, booked by
 * staff who may manage the work order. Booking a visit moves an Assigned job
 * to Scheduled; cancelling the last visit moves it back. Tenants of a linked
 * request see the visit window and may confirm it or ask for another time;
 * owners see the window only. Times are entered and shown in the
 * organization's time zone and stored as instants.
 */

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export type AppointmentResponse = (typeof APPOINTMENT_RESPONSES)[number];

/** Work order statuses in which a visit can be booked. */
export const SCHEDULABLE_STATUSES: readonly WorkOrderStatus[] = ["assigned", "scheduled", "in_progress", "reopened"];

export class OverlapError extends AppError {
  constructor(contractorName: string) {
    super("conflict", `${contractorName} already has a visit then.`, { overlap: true });
  }
}

const textArray = (values: readonly string[]) => `{${values.join(",")}}`;
const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const versionConflict = () => new AppError("version_conflict", "This visit changed. Refresh the page.");

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface AppointmentView {
  id: string;
  rowVersion: number;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  tenantResponse: AppointmentResponse;
  tenantNote: string | null;
  /** The contractor's own reply (contractor portal). */
  contractorResponse: AppointmentResponse;
  contractorNote: string | null;
  contractorName: string;
  /** The window in the organization's time zone, for editing. */
  localDate: string;
  localStart: string;
  localEnd: string;
}

type AppointmentRow = {
  id: string;
  row_version: number;
  starts_at: Date | string;
  ends_at: Date | string;
  status: AppointmentStatus;
  tenant_response: AppointmentResponse;
  tenant_note: string | null;
  contractor_response: AppointmentResponse;
  contractor_note: string | null;
  contractor_name: string;
  local_date: string;
  local_start: string;
  local_end: string;
};

const appointmentColumns = (timezone: string) => sql`
  a.id, a.row_version, a.starts_at, a.ends_at, a.status, a.tenant_response, c.name as contractor_name,
  (select e.body from maintenance.appointment_events e where e.appointment_id = a.id and e.event_type = 'reschedule_requested'
    and a.tenant_response = 'reschedule_requested' order by e.created_at desc limit 1) as tenant_note,
  a.contractor_response,
  (select e.body from maintenance.appointment_events e where e.appointment_id = a.id and e.event_type = 'contractor_reschedule_requested'
    and a.contractor_response = 'reschedule_requested' order by e.created_at desc limit 1) as contractor_note,
  to_char(a.starts_at at time zone ${timezone}, 'YYYY-MM-DD') as local_date,
  to_char(a.starts_at at time zone ${timezone}, 'HH24:MI') as local_start,
  to_char(a.ends_at at time zone ${timezone}, 'HH24:MI') as local_end`;

const toView = (row: AppointmentRow): AppointmentView => ({
  id: row.id,
  rowVersion: Number(row.row_version),
  startsAt: new Date(row.starts_at),
  endsAt: new Date(row.ends_at),
  status: row.status,
  tenantResponse: row.tenant_response,
  tenantNote: row.tenant_note,
  contractorResponse: row.contractor_response,
  contractorNote: row.contractor_note,
  contractorName: row.contractor_name,
  localDate: row.local_date,
  // An all-day visit (midnight to midnight) has no times to show in the move form.
  localStart: row.local_start === "00:00" && row.local_end === "00:00" ? "" : row.local_start,
  localEnd: row.local_start === "00:00" && row.local_end === "00:00" ? "" : row.local_end,
});

function staffOn(context: AccessContext, permission: "work_order.view" | "work_order.manage", propertyId: string): boolean {
  return accessBasis(context, permission, { kind: "property", propertyId }) === "staff";
}

/** Every visit on one work order, for staff who may see the work order. */
export async function appointmentsForWorkOrder(tx: Transaction, context: AccessContext, workOrder: { id: string; propertyId: string }): Promise<AppointmentView[]> {
  if (!staffOn(context, "work_order.view", workOrder.propertyId)) return [];
  const result = await tx.execute<AppointmentRow>(sql`
    select ${appointmentColumns(context.organization.timezone)}
    from maintenance.appointments a join contractors.contractors c on c.id = a.contractor_id
    where a.work_order_id = ${workOrder.id}::uuid
    order by (a.status = 'scheduled') desc, case when a.status = 'scheduled' then a.starts_at end, a.starts_at desc`);
  return result.rows.map(toView);
}

export interface RequestAppointmentView {
  id: string;
  startsAt: Date;
  endsAt: Date;
  tenantResponse: AppointmentResponse;
  contractorName: string;
  canRespond: boolean;
}

/** Upcoming visits for a request, for its tenant or owner: the window and who is coming. */
export async function appointmentsForRequest(tx: Transaction, context: AccessContext, requestId: string): Promise<RequestAppointmentView[]> {
  if (!z.uuid().safeParse(requestId).success) return [];
  const found = await tx.execute<{ property_id: string; unit_id: string | null; occupancy_id: string | null }>(sql`
    select r.property_id, r.unit_id, r.occupancy_id from maintenance.requests r where r.id = ${requestId}::uuid`);
  const request = found.rows[0];
  if (!request) return [];
  const ref = { propertyId: request.property_id, unitId: request.unit_id, occupancyId: request.occupancy_id };
  const basis = requestBasis(context, "request.view", ref);
  if (basis !== "occupant" && basis !== "owner") return [];
  const canRespond = requestBasis(context, "appointment.respond", ref) === "occupant";
  const result = await tx.execute<{ id: string; starts_at: Date | string; ends_at: Date | string; tenant_response: AppointmentResponse; contractor_name: string; future: boolean }>(sql`
    select a.id, a.starts_at, a.ends_at, a.tenant_response, c.name as contractor_name, a.starts_at > now() as future
    from maintenance.work_order_requests l
    join maintenance.work_orders w on w.id = l.work_order_id
    join maintenance.appointments a on a.work_order_id = w.id
    join contractors.contractors c on c.id = a.contractor_id
    where l.request_id = ${requestId}::uuid and a.status = 'scheduled' and a.ends_at > now()
      and w.status = any(${textArray(ACTIVE_ASSIGNMENT_STATUSES)}::text[])
    order by a.starts_at`);
  return result.rows.map((row) => ({
    id: row.id,
    startsAt: new Date(row.starts_at),
    endsAt: new Date(row.ends_at),
    tenantResponse: row.tenant_response,
    contractorName: row.contractor_name,
    canRespond: canRespond && row.future,
  }));
}

export interface ScheduleItem {
  id: string;
  startsAt: Date;
  endsAt: Date;
  tenantResponse: AppointmentResponse;
  contractorResponse: AppointmentResponse;
  contractorName: string;
  workOrderId: string;
  workOrderReference: string;
  workOrderTitle: string;
  propertyId: string;
  propertyName: string;
  unitNumber: string | null;
  localDate: string;
}

/** SQL condition on alias w: work orders on properties the caller may see as staff, or null when none. */
function staffWorkOrderScope(context: AccessContext) {
  const staffOnly = { ...context, grants: context.grants.filter((grant) => grant.relationship === null) };
  const filter = propertyFilter(staffOnly, "work_order.view");
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return null;
  return sql`w.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`;
}

/** Upcoming visits whose tenant or contractor asked for another time (staff nav count). */
export async function rescheduleRequestCount(tx: Transaction, context: AccessContext): Promise<number> {
  const scope = staffWorkOrderScope(context);
  if (!scope) return 0;
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from maintenance.appointments a join maintenance.work_orders w on w.id = a.work_order_id
    where ${scope} and a.status = 'scheduled' and a.ends_at > now()
      and (a.tenant_response = 'reschedule_requested' or a.contractor_response = 'reschedule_requested')`);
  return result.rows[0]?.count ?? 0;
}

/** Staff agenda: scheduled visits from today on, on properties the caller may see as staff. */
export async function upcomingAppointments(tx: Transaction, context: AccessContext, options: { days?: number; limit?: number } = {}): Promise<ScheduleItem[]> {
  const scope = staffWorkOrderScope(context);
  if (!scope) return [];
  const days = Math.min(Math.max(options.days ?? 60, 1), 366);
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const timezone = context.organization.timezone;
  const result = await tx.execute<{
    id: string;
    starts_at: Date | string;
    ends_at: Date | string;
    tenant_response: AppointmentResponse;
    contractor_response: AppointmentResponse;
    contractor_name: string;
    work_order_id: string;
    reference: string;
    title: string;
    property_id: string;
    property_name: string;
    unit_number: string | null;
    local_date: string;
  }>(sql`
    select a.id, a.starts_at, a.ends_at, a.tenant_response, a.contractor_response, c.name as contractor_name, w.id as work_order_id, w.reference, w.title,
      w.property_id, p.name as property_name, u.unit_number, to_char(a.starts_at at time zone ${timezone}, 'YYYY-MM-DD') as local_date
    from maintenance.appointments a
    join maintenance.work_orders w on w.id = a.work_order_id
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    join contractors.contractors c on c.id = a.contractor_id
    where ${scope} and a.status = 'scheduled'
      and a.starts_at >= ((now() at time zone ${timezone})::date)::timestamp at time zone ${timezone}
      and a.starts_at < (((now() at time zone ${timezone})::date + ${days}::int)::timestamp at time zone ${timezone})
    order by a.starts_at
    limit ${limit}`);
  return result.rows.map((row) => ({
    id: row.id,
    startsAt: new Date(row.starts_at),
    endsAt: new Date(row.ends_at),
    tenantResponse: row.tenant_response,
    contractorResponse: row.contractor_response,
    contractorName: row.contractor_name,
    workOrderId: row.work_order_id,
    workOrderReference: row.reference,
    workOrderTitle: row.title,
    propertyId: row.property_id,
    propertyName: row.property_name,
    unitNumber: row.unit_number,
    localDate: row.local_date,
  }));
}

/** Visits for scheduled work that the caller follows as an occupant (tenant home). */
export async function myUpcomingVisits(
  tx: Transaction,
  context: AccessContext,
): Promise<(RequestAppointmentView & { requestId: string; requestTitle: string; propertyId: string; unitId: string | null })[]> {
  const occupancyIds = [...context.occupancies.keys()];
  if (occupancyIds.length === 0) return [];
  const result = await tx.execute<{
    id: string;
    starts_at: Date | string;
    ends_at: Date | string;
    tenant_response: AppointmentResponse;
    contractor_name: string;
    future: boolean;
    request_id: string;
    request_title: string;
    property_id: string;
    unit_id: string | null;
    occupancy_id: string | null;
  }>(sql`
    select distinct on (a.id) a.id, a.starts_at, a.ends_at, a.tenant_response, c.name as contractor_name, a.starts_at > now() as future,
      r.id as request_id, r.title as request_title, r.property_id, r.unit_id, r.occupancy_id
    from maintenance.requests r
    join maintenance.work_order_requests l on l.request_id = r.id
    join maintenance.work_orders w on w.id = l.work_order_id
    join maintenance.appointments a on a.work_order_id = w.id
    join contractors.contractors c on c.id = a.contractor_id
    where r.occupancy_id = any(${uuidArray(occupancyIds)}::uuid[]) and a.status = 'scheduled' and a.ends_at > now()
      and w.status = any(${textArray(ACTIVE_ASSIGNMENT_STATUSES)}::text[])
    order by a.id, r.created_at`);
  return result.rows
    .filter((row) => requestBasis(context, "request.view", { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id }) === "occupant")
    .map((row) => ({
      id: row.id,
      startsAt: new Date(row.starts_at),
      endsAt: new Date(row.ends_at),
      tenantResponse: row.tenant_response,
      contractorName: row.contractor_name,
      canRespond:
        row.future &&
        requestBasis(context, "appointment.respond", { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id }) === "occupant",
      requestId: row.request_id,
      requestTitle: row.request_title,
      propertyId: row.property_id,
      unitId: row.unit_id,
    }))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

// Times are optional: a visit booked with neither runs all day.
const optionalTime = z
  .union([z.literal(""), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)])
  .optional()
  .transform((value) => value || null);

const windowInput = z.object({
  date: z.iso.date(),
  startTime: optionalTime,
  endTime: optionalTime,
  allowOverlap: z.boolean().optional(),
});

const WINDOW_MESSAGES: Record<string, string> = {
  date: "Enter a date.",
  startTime: "Enter a start time.",
  endTime: "Enter an end time.",
};

function parseWindow<T extends z.ZodRawShape>(shape: T, raw: unknown) {
  const parsed = windowInput.extend(shape).safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(WINDOW_MESSAGES[field] ?? "Check the visit details.", { field });
  }
  return parsed.data;
}

/**
 * The window as instants in the organization's time zone, checked for order.
 * Past days are allowed, so visits that already happened can be recorded.
 * With no times the visit runs from local midnight to the next.
 */
async function resolveWindow(
  tx: Transaction,
  context: AccessContext,
  input: { date: string; startTime: string | null; endTime: string | null },
): Promise<{ startsAt: string; endsAt: string }> {
  const timezone = context.organization.timezone;
  if (input.startTime === null && input.endTime === null) {
    const result = await tx.execute<{ starts_at: string; ends_at: string }>(sql`
      select (${input.date}::date::timestamp at time zone ${timezone})::text as starts_at,
        ((${input.date}::date + 1)::timestamp at time zone ${timezone})::text as ends_at`);
    const row = result.rows[0]!;
    return { startsAt: row.starts_at, endsAt: row.ends_at };
  }
  if (input.startTime === null) throw validationFailed("Enter a start time.", { field: "startTime" });
  if (input.endTime === null) throw validationFailed("Enter an end time.", { field: "endTime" });
  const result = await tx.execute<{ starts_at: string; ends_at: string; ordered: boolean }>(sql`
    select s.starts_at::text, e.ends_at::text, e.ends_at > s.starts_at as ordered
    from (select (${`${input.date} ${input.startTime}`}::timestamp at time zone ${timezone}) as starts_at) s,
      lateral (select (${`${input.date} ${input.endTime}`}::timestamp at time zone ${timezone}) as ends_at) e`);
  const row = result.rows[0]!;
  if (!row.ordered) throw validationFailed("End must be after start.", { field: "endTime" });
  return { startsAt: row.starts_at, endsAt: row.ends_at };
}

async function checkOverlap(tx: Transaction, contractorId: string, window: { startsAt: string; endsAt: string }, exceptId: string | null): Promise<void> {
  const result = await tx.execute<{ name: string }>(sql`
    select c.name from maintenance.appointments a join contractors.contractors c on c.id = a.contractor_id
    where a.contractor_id = ${contractorId}::uuid and a.status = 'scheduled'
      and a.starts_at < ${window.endsAt}::timestamptz and a.ends_at > ${window.startsAt}::timestamptz
      ${exceptId ? sql`and a.id <> ${exceptId}::uuid` : sql``}
    limit 1`);
  if (result.rows[0]) throw new OverlapError(result.rows[0].name);
}

async function appointmentEvent(
  tx: Transaction,
  context: AccessContext,
  appointmentId: string,
  values: { eventType: (typeof appointmentEvents.$inferInsert)["eventType"]; body?: string | null; startsAt?: string; endsAt?: string },
) {
  await tx.execute(sql`
    insert into maintenance.appointment_events (organization_id, appointment_id, event_type, body, starts_at, ends_at, actor_user_id, created_at)
    values (${context.organization.id}::uuid, ${appointmentId}::uuid, ${values.eventType}, ${values.body ?? null},
      ${values.startsAt ?? null}::timestamptz, ${values.endsAt ?? null}::timestamptz, ${context.userId}::uuid, clock_timestamp())`);
}

async function audit(tx: Transaction, context: AccessContext, action: string, appointmentId: string, details: Record<string, unknown>) {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action,
    resourceType: "appointment",
    resourceId: appointmentId,
    outcome: "success",
    details,
  });
}

async function outbox(tx: Transaction, context: AccessContext, eventType: string, appointmentId: string, payload: Record<string, unknown>) {
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType,
    aggregateType: "appointment",
    aggregateId: appointmentId,
    actorUserId: context.userId,
    payload,
  });
}

/** Tells the households on a job's requests, and the job's contractor logins, about a change to one of its visits. */
async function notifyVisitChange(
  tx: Transaction,
  context: AccessContext,
  workOrderId: string,
  eventType: string,
  title: string,
  window?: { startsAt: string | Date; endsAt: string | Date },
): Promise<void> {
  const extra = window ? formatWindow(new Date(window.startsAt), new Date(window.endsAt), context.organization.timezone) : undefined;
  for (const requestId of await linkedRequestIds(tx, workOrderId)) {
    await notifyAboutRequest(tx, context, { eventType, requestId, occupant: { title }, extra });
  }
  await notifyJobContractor(tx, context, { eventType, workOrderId, title, extra });
}

/** Books a visit with the work order's contractor. */
export async function scheduleAppointment(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const input = parseWindow({ workOrderId: z.uuid() }, raw);
  const workOrder = await lockForManage(tx, context, input.workOrderId);
  if (!workOrder.contractorId) throw new AppError("conflict", "Assign a contractor first.");
  if (!SCHEDULABLE_STATUSES.includes(workOrder.status)) throw new AppError("conflict", "This work order can't be scheduled now.");
  const window = await resolveWindow(tx, context, input);
  if (!input.allowOverlap) await checkOverlap(tx, workOrder.contractorId, window, null);

  const inserted = await tx.execute<{ id: string }>(sql`
    insert into maintenance.appointments (organization_id, work_order_id, contractor_id, starts_at, ends_at, created_by, updated_by)
    values (${context.organization.id}::uuid, ${workOrder.id}::uuid, ${workOrder.contractorId}::uuid, ${window.startsAt}::timestamptz,
      ${window.endsAt}::timestamptz, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await appointmentEvent(tx, context, id, { eventType: "scheduled", ...window });
  await audit(tx, context, "appointment.scheduled", id, { workOrderId: workOrder.id, overlapAllowed: Boolean(input.allowOverlap) });
  await outbox(tx, context, "maintenance.appointment.scheduled", id, { workOrderId: workOrder.id });
  await notifyVisitChange(tx, context, workOrder.id, "appointment.scheduled", "Visit Booked", window);
  if (workOrder.status === "assigned" || workOrder.status === "reopened") await applyWorkOrderStatus(tx, context, workOrder, "scheduled");
  return { id };
}

type LockedAppointment = { id: string; workOrderId: string; contractorId: string; status: AppointmentStatus; rowVersion: number };

/** Locks the visit's work order first (same order as work order changes), then the visit. */
async function lockAppointment(tx: Transaction, context: AccessContext, appointmentId: string): Promise<{ appointment: LockedAppointment; workOrder: LockedWorkOrder }> {
  if (!z.uuid().safeParse(appointmentId).success) throw notFoundError();
  const owner = await tx.execute<{ work_order_id: string }>(sql`select a.work_order_id from maintenance.appointments a where a.id = ${appointmentId}::uuid`);
  if (!owner.rows[0]) throw notFoundError();
  const workOrder = await lockForManage(tx, context, owner.rows[0].work_order_id);
  const result = await tx.execute<{ id: string; work_order_id: string; contractor_id: string; status: AppointmentStatus; row_version: number }>(sql`
    select a.id, a.work_order_id, a.contractor_id, a.status, a.row_version from maintenance.appointments a where a.id = ${appointmentId}::uuid for update`);
  const row = result.rows[0];
  if (!row) throw notFoundError();
  return { appointment: { id: row.id, workOrderId: row.work_order_id, contractorId: row.contractor_id, status: row.status, rowVersion: Number(row.row_version) }, workOrder };
}

/** Moves a visit; the tenant is asked to confirm again. */
export async function rescheduleAppointment(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const input = parseWindow({ appointmentId: z.uuid(), rowVersion: z.number().int().positive() }, raw);
  const { appointment } = await lockAppointment(tx, context, input.appointmentId);
  if (appointment.rowVersion !== input.rowVersion) throw versionConflict();
  if (appointment.status !== "scheduled") throw new AppError("conflict", "This visit can't be moved now.");
  const window = await resolveWindow(tx, context, input);
  if (!input.allowOverlap) await checkOverlap(tx, appointment.contractorId, window, appointment.id);
  await tx.execute(sql`
    update maintenance.appointments set starts_at = ${window.startsAt}::timestamptz, ends_at = ${window.endsAt}::timestamptz,
      tenant_response = 'pending', responded_at = null, responded_by = null,
      contractor_response = 'pending', contractor_responded_at = null, contractor_responded_by = null, updated_by = ${context.userId}::uuid
    where id = ${appointment.id}::uuid`);
  await appointmentEvent(tx, context, appointment.id, { eventType: "rescheduled", ...window });
  await audit(tx, context, "appointment.rescheduled", appointment.id, { workOrderId: appointment.workOrderId });
  await outbox(tx, context, "maintenance.appointment.rescheduled", appointment.id, { workOrderId: appointment.workOrderId });
  await notifyVisitChange(tx, context, appointment.workOrderId, "appointment.rescheduled", "Visit Moved", window);
}

const outcomeInput = z.object({ appointmentId: z.uuid(), outcome: z.enum(["completed", "missed", "cancelled"]), rowVersion: z.number().int().positive() });

/** Records how a visit ended, or cancels it. */
export async function setAppointmentOutcome(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = outcomeInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the visit details.");
  const input = parsed.data;
  const { appointment, workOrder } = await lockAppointment(tx, context, input.appointmentId);
  if (appointment.rowVersion !== input.rowVersion) throw versionConflict();
  if (appointment.status !== "scheduled") throw new AppError("conflict", "This visit is already closed.");
  await tx.execute(sql`update maintenance.appointments set status = ${input.outcome}, updated_by = ${context.userId}::uuid where id = ${appointment.id}::uuid`);
  await appointmentEvent(tx, context, appointment.id, { eventType: input.outcome });
  await audit(tx, context, `appointment.${input.outcome}`, appointment.id, { workOrderId: workOrder.id });
  if (input.outcome === "cancelled") {
    await outbox(tx, context, "maintenance.appointment.cancelled", appointment.id, { workOrderId: workOrder.id });
    await notifyVisitChange(tx, context, workOrder.id, "appointment.cancelled", "Visit Cancelled");
  }

  if (input.outcome === "completed" && workOrder.status === "scheduled") {
    await applyWorkOrderStatus(tx, context, workOrder, "in_progress");
  } else if (input.outcome !== "completed" && workOrder.status === "scheduled") {
    const remaining = await tx.execute(sql`
      select 1 from maintenance.appointments where work_order_id = ${workOrder.id}::uuid and status = 'scheduled' limit 1`);
    if (remaining.rows.length === 0) await applyWorkOrderStatus(tx, context, workOrder, "assigned");
  }
}

const responseInput = z.object({
  requestId: z.uuid(),
  appointmentId: z.uuid(),
  response: z.enum(["confirmed", "reschedule_requested"]),
  note: z.string().trim().max(1000).optional(),
});

/** A tenant confirms a visit to their home or asks for another time. */
export async function respondToAppointment(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = responseInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check your reply.");
  const input = parsed.data;
  const found = await tx.execute<{ property_id: string; unit_id: string | null; occupancy_id: string | null }>(sql`
    select r.property_id, r.unit_id, r.occupancy_id from maintenance.requests r where r.id = ${input.requestId}::uuid`);
  const request = found.rows[0];
  if (!request) throw notFoundError();
  const ref = { propertyId: request.property_id, unitId: request.unit_id, occupancyId: request.occupancy_id };
  if (requestBasis(context, "appointment.respond", ref) !== "occupant") {
    if (!requestBasis(context, "request.view", ref)) throw notFoundError();
    throw forbidden();
  }
  // The visit must belong to work linked to this request.
  const linked = await tx.execute<{ id: string; work_order_id: string; future: boolean; status: AppointmentStatus; starts_at: string | Date; ends_at: string | Date }>(sql`
    select a.id, a.work_order_id, a.starts_at > now() as future, a.status, a.starts_at, a.ends_at
    from maintenance.appointments a
    join maintenance.work_order_requests l on l.work_order_id = a.work_order_id and l.request_id = ${input.requestId}::uuid
    join maintenance.work_orders w on w.id = a.work_order_id
    where a.id = ${input.appointmentId}::uuid and w.status = any(${textArray(ACTIVE_ASSIGNMENT_STATUSES)}::text[])
    for update of a`);
  const appointment = linked.rows[0];
  if (!appointment) throw notFoundError();
  if (appointment.status !== "scheduled" || !appointment.future) throw new AppError("conflict", "This visit can't be changed now.");

  await tx.execute(sql`
    update maintenance.appointments set tenant_response = ${input.response}, responded_at = now(), responded_by = ${context.userId}::uuid,
      updated_by = ${context.userId}::uuid
    where id = ${appointment.id}::uuid`);
  await appointmentEvent(tx, context, appointment.id, { eventType: input.response, body: input.note || null });
  await audit(tx, context, `appointment.${input.response}`, appointment.id, { workOrderId: appointment.work_order_id, requestId: input.requestId });
  const eventType = input.response === "confirmed" ? "maintenance.appointment.confirmed" : "maintenance.appointment.reschedule_requested";
  await outbox(tx, context, eventType, appointment.id, { workOrderId: appointment.work_order_id });
  await notifyAboutRequest(tx, context, {
    eventType: input.response === "confirmed" ? "appointment.confirmed" : "appointment.reschedule_requested",
    requestId: input.requestId,
    staff: {
      permission: "work_order.manage",
      title: input.response === "confirmed" ? "Visit Confirmed" : "New Time Requested",
      workOrderId: appointment.work_order_id,
    },
    extra: formatWindow(new Date(appointment.starts_at), new Date(appointment.ends_at), context.organization.timezone),
  });
}
