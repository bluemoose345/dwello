import { sql } from "drizzle-orm";
import { z } from "zod";
import { actsForContractor, holdsAsContractor, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import type { RequestPriority } from "@/modules/maintenance/requests";
import { OPEN_WORK_ORDER_STATUSES, type WorkOrderStatus } from "@/modules/maintenance/work-orders";
import type { AppointmentStatus } from "@/modules/maintenance/appointments";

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
}

export interface JobDetail extends JobListItem {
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
  const result = await tx.execute<JobRow & { description: string; access_notes: string | null }>(sql`
    select ${jobColumns(context)}, w.description, w.access_notes
    from maintenance.work_orders w
    join portfolio.properties p on p.id = w.property_id
    left join portfolio.units u on u.id = w.unit_id
    ${nextVisitJoin}
    where w.id = ${workOrderId}::uuid and ${mine(context)}`);
  const row = result.rows[0];
  if (!row || !actsForContractor(context, "job.view", row.contractor_id)) return null;
  const visits = await tx.execute<{ id: string; starts_at: Date | string; ends_at: Date | string; status: AppointmentStatus }>(sql`
    select a.id, a.starts_at, a.ends_at, a.status from maintenance.appointments a
    where a.work_order_id = ${row.id}::uuid and a.contractor_id = ${row.contractor_id}::uuid
    order by a.starts_at desc
    limit 100`);
  const cityLine = [row.city, [row.region, row.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return {
    ...listItem(row),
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
    })),
  };
}
