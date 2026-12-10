import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { actsForContractor, holdsAsContractor, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { enqueueEvent } from "@/server/outbox/enqueue";
import { formatWindow } from "@/components/maintenance/format";
import { appointmentEvents } from "@/modules/maintenance/schema";
import type { RequestPriority } from "@/modules/maintenance/requests";
import { OPEN_WORK_ORDER_STATUSES, applyWorkOrderStatus, type LockedWorkOrder, type WorkOrderStatus } from "@/modules/maintenance/work-orders";
import type { AppointmentResponse, AppointmentStatus } from "@/modules/maintenance/appointments";
import { notifyWorkOrderStaff } from "@/modules/notifications/service";

/**
 * Contractor portal (spec 3, Phase 6): a contractor login sees only work
 * orders assigned to its own company (context.contractorIds), never drafts,
 * and only what the job needs: place, access instructions, scope and its own
 * visits. No costs, quotes, notes, tenants or other contractors.
 */

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const textArray = (values: readonly string[]) => `{${values.join(",")}}`;

/** Open jobs as the contractor sees them: everything still open except drafts. */
const OPEN_JOB_STATUSES = OPEN_WORK_ORDER_STATUSES.filter((status) => status !== "draft");

export function canViewJobs(context: AccessContext): boolean {
  return holdsAsContractor(context, "job.view");
}

export interface JobListItem {
  id: string;
  reference: string;
  title: string;
  priority: RequestPriority;
  status: WorkOrderStatus;
  propertyName: string;
  unitNumber: string | null;
  targetDate: string | null;
  overdue: boolean;
  nextVisitStartsAt: Date | null;
  nextVisitEndsAt: Date | null;
}

type JobRow = {
  id: string;
  reference: string;
  title: string;
  category: string;
  priority: RequestPriority;
  status: WorkOrderStatus;
  contractor_id: string;
  property_name: string;
  address_line1: string;
  address_line2: string | null;
  city: string;
  region: string | null;
  postal_code: string | null;
  unit_number: string | null;
  target_date: string | null;
  overdue: boolean;
  next_starts_at: Date | string | null;
  next_ends_at: Date | string | null;
};

const jobColumns = (context: AccessContext) => sql`
  w.id, w.reference, w.title, w.category, w.priority, w.status, w.contractor_id,
  p.name as property_name, p.address_line1, p.address_line2, p.city, p.region, p.postal_code, u.unit_number,
  to_char(w.target_date, 'YYYY-MM-DD') as target_date,
  (w.target_date < (now() at time zone ${context.organization.timezone})::date
    and w.status = any(${textArray(OPEN_JOB_STATUSES)}::text[])) as overdue,
  nv.starts_at as next_starts_at, nv.ends_at as next_ends_at`;

/** The job's next scheduled visit for the same company (the one the contractor attends). */
const nextVisitJoin = sql`
  left join lateral (
    select a.starts_at, a.ends_at from maintenance.appointments a
    where a.work_order_id = w.id and a.contractor_id = w.contractor_id and a.status = 'scheduled' and a.ends_at > now()
    order by a.starts_at limit 1
  ) nv on true`;

function mine(context: AccessContext) {
  return sql`w.contractor_id = any(${uuidArray(context.contractorIds)}::uuid[]) and w.status <> 'draft'`;
}

const listItem = (row: JobRow): JobListItem => ({
  id: row.id,
  reference: row.reference,
  title: row.title,
  priority: row.priority,
  status: row.status,
  propertyName: row.property_name,
  unitNumber: row.unit_number,
  targetDate: row.target_date,
  overdue: row.overdue,
  nextVisitStartsAt: row.next_starts_at ? new Date(row.next_starts_at) : null,
  nextVisitEndsAt: row.next_ends_at ? new Date(row.next_ends_at) : null,
});

/** The company's jobs: open ones by default, soonest visit and most urgent first. */
export async function listJobs(tx: Transaction, context: AccessContext, view: "open" | "all" = "open"): Promise<JobListItem[]> {
  if (!canViewJobs(context)) return [];
  const status = view === "all" ? sql`true` : sql`w.status = any(${textArray(OPEN_JOB_STATUSES)}::text[])`;
  const result = await tx.execute<JobRow>(sql`
    select ${jobColumns(context)}
    from maintenance.work_orders w
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    ${nextVisitJoin}
    where ${mine(context)} and ${status}
    order by (w.priority = 'emergency' and w.status = any(${textArray(OPEN_JOB_STATUSES)}::text[])) desc,
      nv.starts_at nulls last, w.target_date nulls last, w.created_at desc
    limit 300`);
  return result.rows.map(listItem);
}

export interface JobVisit {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  response: AppointmentResponse;
  /** A future scheduled visit the login may confirm or ask to move. */
  canRespond: boolean;
}

/** Statuses from which the contractor may start work, and the one from which they may finish it. */
const START_FROM: readonly WorkOrderStatus[] = ["assigned", "scheduled", "reopened"];
/** Visits can be answered while the job is being worked on. */
const RESPOND_WHILE: readonly WorkOrderStatus[] = ["assigned", "scheduled", "in_progress", "reopened"];

export interface JobDetail extends JobListItem {
  contractorId: string;
  rowVersion: number;
  canStart: boolean;
  canComplete: boolean;
  category: string;
  address: string;
  addressLine1: string;
  accessNotes: string | null;
  description: string;
  visits: JobVisit[];
}

/** One job of the company, or null (unknown, someone else's, or still a draft). */
export async function getJob(tx: Transaction, context: AccessContext, workOrderId: string): Promise<JobDetail | null> {
  if (!canViewJobs(context) || !z.uuid().safeParse(workOrderId).success) return null;
  const result = await tx.execute<JobRow & { description: string; access_notes: string | null; row_version: number }>(sql`
    select ${jobColumns(context)}, w.description, w.access_notes, w.row_version
    from maintenance.work_orders w
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    ${nextVisitJoin}
    where w.id = ${workOrderId}::uuid and ${mine(context)}`);
  const row = result.rows[0];
  if (!row || !actsForContractor(context, "job.view", row.contractor_id)) return null;
  const visits = await tx.execute<{ id: string; starts_at: Date | string; ends_at: Date | string; status: AppointmentStatus; contractor_response: AppointmentResponse; future: boolean }>(sql`
    select a.id, a.starts_at, a.ends_at, a.status, a.contractor_response, a.starts_at > now() as future from maintenance.appointments a
    where a.work_order_id = ${row.id}::uuid and a.contractor_id = ${row.contractor_id}::uuid
    order by a.starts_at desc
    limit 100`);
  const cityLine = [row.city, [row.region, row.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const canUpdate = actsForContractor(context, "job.update", row.contractor_id);
  return {
    ...listItem(row),
    contractorId: row.contractor_id,
    rowVersion: Number(row.row_version),
    canStart: canUpdate && START_FROM.includes(row.status),
    canComplete: canUpdate && row.status === "in_progress",
    category: row.category,
    address: [row.address_line1, row.address_line2, cityLine].filter(Boolean).join(", "),
    addressLine1: row.address_line1,
    accessNotes: row.access_notes,
    description: row.description,
    visits: visits.rows.map((visit) => ({
      id: visit.id,
      startsAt: new Date(visit.starts_at),
      endsAt: new Date(visit.ends_at),
      status: visit.status,
      response: visit.contractor_response,
      canRespond: canUpdate && visit.status === "scheduled" && visit.future && RESPOND_WHILE.includes(row.status),
    })),
  };
}

// ---------------------------------------------------------------------------
// What a contractor login does on its own jobs
// ---------------------------------------------------------------------------

const versionConflict = () => new AppError("version_conflict", "This job changed. Refresh the page.");

/** Locks one of the company's jobs for a change (not found when it isn't theirs or is a draft). */
async function lockJob(tx: Transaction, context: AccessContext, workOrderId: string, rowVersion?: number): Promise<LockedWorkOrder> {
  if (!z.uuid().safeParse(workOrderId).success) throw notFoundError();
  const result = await tx.execute<{ id: string; property_id: string; status: WorkOrderStatus; priority: string; contractor_id: string | null; row_version: number }>(sql`
    select w.id, w.property_id, w.status, w.priority, w.contractor_id, w.row_version from maintenance.work_orders w where w.id = ${workOrderId}::uuid for update`);
  const row = result.rows[0];
  if (!row || row.status === "draft" || !actsForContractor(context, "job.view", row.contractor_id)) throw notFoundError();
  if (!actsForContractor(context, "job.update", row.contractor_id)) throw forbidden();
  if (rowVersion !== undefined && Number(row.row_version) !== rowVersion) throw versionConflict();
  return { id: row.id, propertyId: row.property_id, status: row.status, priority: row.priority, contractorId: row.contractor_id, rowVersion: Number(row.row_version) };
}

async function audit(tx: Transaction, context: AccessContext, action: string, resourceType: string, resourceId: string, details: Record<string, unknown>): Promise<void> {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action,
    resourceType,
    resourceId,
    outcome: "success",
    details: { ...details, via: "contractor_portal" },
  });
}

const visitReplyInput = z.object({
  workOrderId: z.uuid(),
  appointmentId: z.uuid(),
  response: z.enum(["confirmed", "reschedule_requested"]),
  note: z.string().trim().max(1000).optional(),
});

/** The contractor confirms one of its visits, or asks for another time (staff are told). */
export async function replyToVisit(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = visitReplyInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check your reply.");
  const input = parsed.data;
  if (input.response === "reschedule_requested" && !input.note) throw validationFailed("Give better times.", { field: "note" });
  const job = await lockJob(tx, context, input.workOrderId);
  const found = await tx.execute<{ id: string; status: AppointmentStatus; future: boolean; starts_at: Date | string; ends_at: Date | string }>(sql`
    select a.id, a.status, a.starts_at > now() as future, a.starts_at, a.ends_at from maintenance.appointments a
    where a.id = ${input.appointmentId}::uuid and a.work_order_id = ${job.id}::uuid and a.contractor_id = ${job.contractorId}::uuid
    for update`);
  const visit = found.rows[0];
  if (!visit) throw notFoundError();
  if (visit.status !== "scheduled" || !visit.future || !RESPOND_WHILE.includes(job.status)) throw new AppError("conflict", "This visit can't be changed now.");

  await tx.execute(sql`
    update maintenance.appointments set contractor_response = ${input.response}, contractor_responded_at = now(),
      contractor_responded_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${visit.id}::uuid`);
  await tx.insert(appointmentEvents).values({
    createdAt: sql`clock_timestamp()`,
    organizationId: context.organization.id,
    appointmentId: visit.id,
    eventType: input.response === "confirmed" ? "contractor_confirmed" : "contractor_reschedule_requested",
    body: input.note || null,
    actorUserId: context.userId,
  });
  await audit(tx, context, `appointment.contractor_${input.response}`, "appointment", visit.id, { workOrderId: job.id });
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType: input.response === "confirmed" ? "maintenance.appointment.contractor_confirmed" : "maintenance.appointment.contractor_reschedule_requested",
    aggregateType: "appointment",
    aggregateId: visit.id,
    actorUserId: context.userId,
    payload: { workOrderId: job.id },
  });
  await notifyWorkOrderStaff(tx, context, {
    eventType: input.response === "confirmed" ? "appointment.contractor_confirmed" : "appointment.contractor_reschedule_requested",
    workOrderId: job.id,
    title: input.response === "confirmed" ? "Contractor Confirmed" : "Contractor Needs New Time",
    extra: formatWindow(new Date(visit.starts_at), new Date(visit.ends_at), context.organization.timezone),
  });
}

const progressInput = z.object({ workOrderId: z.uuid(), rowVersion: z.number().int().positive(), note: z.string().trim().max(4000).optional() });

/** The contractor starts work on an assigned or scheduled job. */
export async function startJob(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = progressInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the details and try again.");
  const job = await lockJob(tx, context, parsed.data.workOrderId, parsed.data.rowVersion);
  if (!START_FROM.includes(job.status)) throw new AppError("conflict", "This job can't be started now.");
  await applyWorkOrderStatus(tx, context, job, "in_progress");
  await notifyWorkOrderStaff(tx, context, { eventType: "work_order.contractor_started", workOrderId: job.id, title: "Work Started" });
}

/** The contractor reports the work done; staff then verify it. */
export async function completeJob(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = progressInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the details and try again.");
  const note = parsed.data.note;
  if (!note) throw validationFailed("Describe the work done.", { field: "note" });
  const job = await lockJob(tx, context, parsed.data.workOrderId, parsed.data.rowVersion);
  if (job.status !== "in_progress") throw new AppError("conflict", "Start the job first.");
  await applyWorkOrderStatus(tx, context, job, "completed", note);
  await notifyWorkOrderStaff(tx, context, { eventType: "work_order.contractor_completed", workOrderId: job.id, title: "Work Completed" });
}
