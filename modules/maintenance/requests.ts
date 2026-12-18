import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, can, propertyFilter, type AccessBasis, type AccessContext } from "@/server/authz/policy";
import type { PermissionCode } from "@/server/authz/catalog";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { enqueueEvent } from "@/server/outbox/enqueue";
import { notifyAboutRequest } from "@/modules/notifications/service";
import { STATUS_LABELS } from "@/modules/maintenance/labels";
import {
  REQUEST_CATEGORIES,
  REQUEST_PRIORITIES,
  REQUEST_SOURCES,
  REQUEST_STATUSES,
  requestEvents,
  requests,
} from "@/modules/maintenance/schema";

/**
 * Maintenance requests (spec 5, 7, 9).
 *
 * Who sees a request:
 * - staff with request.view for its property (organization, group or property grant);
 * - landlords with request.view for a property they currently own;
 * - tenants only for requests of their own current occupancy, so a new
 *   occupant never sees the previous occupant's requests.
 * Internal notes are staff only. Every query below names its tables and
 * columns in full SQL; see the note on Drizzle in modules/portfolio/service.ts.
 */

export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export type RequestPriority = (typeof REQUEST_PRIORITIES)[number];

export const OPEN_REQUEST_STATUSES: readonly RequestStatus[] = ["submitted", "reviewing", "in_progress", "on_hold"];
const OPEN_STATUSES = OPEN_REQUEST_STATUSES;
const DUPLICATE_WINDOW_DAYS = 30;

/** Status changes staff may make. Everything else is refused on the server. */
export const STATUS_TRANSITIONS: Record<RequestStatus, readonly RequestStatus[]> = {
  submitted: ["reviewing", "in_progress", "on_hold", "declined", "cancelled"],
  reviewing: ["in_progress", "on_hold", "declined", "cancelled"],
  in_progress: ["on_hold", "completed", "cancelled"],
  on_hold: ["reviewing", "in_progress", "cancelled"],
  completed: ["closed", "in_progress"],
  closed: ["in_progress"],
  cancelled: ["reviewing"],
  declined: ["reviewing"],
};

export function isOpenStatus(status: string): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status);
}

const conflict = (message: string) => new AppError("conflict", message);
const versionConflict = () => new AppError("version_conflict", "This request changed. Refresh the page.");

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

interface RequestRef {
  propertyId: string;
  unitId: string | null;
  occupancyId: string | null;
}

/** How the caller reaches this request for `permission`, or null when they don't. */
export function requestBasis(context: AccessContext, permission: PermissionCode, request: RequestRef): AccessBasis | null {
  const propertyBasis = accessBasis(context, permission, { kind: "property", propertyId: request.propertyId });
  if (propertyBasis === "staff" || propertyBasis === "owner") return propertyBasis;
  if (
    request.occupancyId &&
    request.unitId &&
    context.occupancies.get(request.occupancyId) === request.unitId &&
    can(context, permission, { kind: "unit", propertyId: request.propertyId, unitId: request.unitId })
  ) {
    return "occupant";
  }
  return null;
}

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;

/** SQL condition on alias r limiting rows to what the caller may see with `permission`. */
function visibleRequests(context: AccessContext, permission: PermissionCode): SQL {
  const staff = propertyFilter(
    { ...context, grants: context.grants.filter((grant) => grant.relationship === null) },
    permission,
  );
  if (staff.all) return sql`true`;
  const conditions: SQL[] = [];
  if (staff.propertyIds.size > 0) conditions.push(sql`r.property_id = any(${uuidArray(staff.propertyIds)}::uuid[])`);
  const ownsWith = context.grants.some((grant) => grant.relationship === "ownership" && grant.permissions.has(permission));
  if (ownsWith && context.ownedPropertyIds.size > 0) {
    conditions.push(sql`r.property_id = any(${uuidArray(context.ownedPropertyIds)}::uuid[])`);
  }
  const occupiesWith = context.grants.some((grant) => grant.relationship === "occupancy" && grant.permissions.has(permission));
  if (occupiesWith && context.occupancies.size > 0) {
    conditions.push(sql`r.occupancy_id = any(${uuidArray(context.occupancies.keys())}::uuid[])`);
  }
  if (conditions.length === 0) return sql`false`;
  return sql`(${sql.join(conditions, sql` or `)})`;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface RequestListItem {
  id: string;
  reference: string;
  title: string;
  category: string;
  priority: RequestPriority;
  reportedPriority: RequestPriority;
  status: RequestStatus;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitNumber: string | null;
  createdAt: Date;
  /** Staff only: another open request for the same place and category in the last 30 days. */
  possibleDuplicate: boolean;
}

export interface RequestEventView {
  id: string;
  eventType: string;
  visibility: "shared" | "internal";
  body: string | null;
  fromValue: string | null;
  toValue: string | null;
  actorName: string | null;
  createdAt: Date;
}

export interface RequestDetail extends RequestListItem {
  rowVersion: number;
  basis: AccessBasis;
  description: string;
  source: string;
  entryPermitted: boolean;
  petsPresent: boolean;
  preferredTimes: string | null;
  reporterName: string | null;
  events: RequestEventView[];
  canTriage: boolean;
  canComment: boolean;
  canCancel: boolean;
  nextStatuses: readonly RequestStatus[];
}

type ListRow = {
  id: string;
  reference: string;
  title: string;
  category: string;
  priority: RequestPriority;
  reported_priority: RequestPriority;
  status: RequestStatus;
  property_id: string;
  property_name: string;
  unit_id: string | null;
  unit_number: string | null;
  occupancy_id: string | null;
  created_at: Date | string;
  possible_duplicate: boolean;
};

const LIST_COLUMNS = sql`
  r.id, r.reference, r.title, r.category, r.priority, r.reported_priority, r.status,
  r.property_id, p.name as property_name, r.unit_id, u.unit_number, r.occupancy_id, r.created_at,
  exists (
    select 1 from maintenance.requests d
    where d.organization_id = r.organization_id
      and d.id <> r.id
      and d.category = r.category
      and d.property_id = r.property_id
      and d.unit_id is not distinct from r.unit_id
      and d.status = any(${`{${OPEN_STATUSES.join(",")}}`}::text[])
      and d.created_at > r.created_at - make_interval(days => ${DUPLICATE_WINDOW_DAYS})
      and d.created_at < r.created_at + make_interval(days => ${DUPLICATE_WINDOW_DAYS})
  ) as possible_duplicate`;

function listItem(row: ListRow, basis: AccessBasis | null): RequestListItem {
  return {
    id: row.id,
    reference: row.reference,
    title: row.title,
    category: row.category,
    priority: row.priority,
    reportedPriority: row.reported_priority,
    status: row.status,
    propertyId: row.property_id,
    propertyName: row.property_name,
    unitId: row.unit_id,
    unitNumber: row.unit_number,
    createdAt: new Date(row.created_at),
    possibleDuplicate: basis === "staff" ? row.possible_duplicate : false,
  };
}

export interface RequestListFilter {
  /** "open" (default) or "all". */
  view?: "open" | "all";
  propertyId?: string;
  limit?: number;
}

/** Requests the caller may see, emergencies and newest first. */
export async function listRequests(tx: Transaction, context: AccessContext, filter: RequestListFilter = {}): Promise<RequestListItem[]> {
  const visible = visibleRequests(context, "request.view");
  const statusCondition =
    filter.view === "all" ? sql`true` : sql`r.status = any(${`{${OPEN_STATUSES.join(",")}}`}::text[])`;
  const propertyCondition = filter.propertyId ? sql`r.property_id = ${filter.propertyId}::uuid` : sql`true`;
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 500);
  const result = await tx.execute<ListRow>(sql`
    select ${LIST_COLUMNS}
    from maintenance.requests r
    join portfolio.properties p on p.id = r.property_id
    left join portfolio.units u on u.id = r.unit_id
    where ${visible} and ${statusCondition} and ${propertyCondition}
    order by (r.priority = 'emergency' and r.status = any(${`{${OPEN_STATUSES.join(",")}}`}::text[])) desc, r.created_at desc
    limit ${limit}
  `);
  return result.rows.map((row) =>
    listItem(row, requestBasis(context, "request.view", { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id })),
  );
}

/** Counts for dashboards, over what the caller may see. */
export async function requestSummary(tx: Transaction, context: AccessContext): Promise<{ open: number; emergencies: number; unreviewed: number }> {
  const visible = visibleRequests(context, "request.view");
  const result = await tx.execute<{ open: number; emergencies: number; unreviewed: number }>(sql`
    select
      count(*) filter (where r.status = any(${`{${OPEN_STATUSES.join(",")}}`}::text[]))::int as open,
      count(*) filter (where r.priority = 'emergency' and r.status = any(${`{${OPEN_STATUSES.join(",")}}`}::text[]))::int as emergencies,
      count(*) filter (where r.status = 'submitted')::int as unreviewed
    from maintenance.requests r
    where ${visible}
  `);
  return result.rows[0] ?? { open: 0, emergencies: 0, unreviewed: 0 };
}

/** One request with its timeline, or null when it doesn't exist or the caller may not see it. */
export async function getRequest(tx: Transaction, context: AccessContext, requestId: string): Promise<RequestDetail | null> {
  if (!z.uuid().safeParse(requestId).success) return null;
  const result = await tx.execute<
    ListRow & {
      row_version: number;
      description: string;
      source: string;
      entry_permitted: boolean;
      pets_present: boolean;
      preferred_times: string | null;
      reporter_name: string | null;
    }
  >(sql`
    select ${LIST_COLUMNS}, r.row_version, r.description, r.source, r.entry_permitted, r.pets_present, r.preferred_times,
      coalesce(up.display_name, pa.display_name) as reporter_name
    from maintenance.requests r
    join portfolio.properties p on p.id = r.property_id
    left join portfolio.units u on u.id = r.unit_id
    left join identity.user_profiles up on up.user_id = r.reporter_user_id
    left join identity.parties pa on pa.id = r.reporter_party_id
    where r.id = ${requestId}::uuid
  `);
  const row = result.rows[0];
  if (!row) return null;
  const ref = { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id };
  const basis = requestBasis(context, "request.view", ref);
  if (!basis) return null;

  const staff = basis === "staff";
  const events = await tx.execute<{
    id: string;
    event_type: string;
    visibility: "shared" | "internal";
    body: string | null;
    from_value: string | null;
    to_value: string | null;
    actor_name: string | null;
    created_at: Date | string;
  }>(sql`
    select e.id, e.event_type, e.visibility, e.body, e.from_value, e.to_value, up.display_name as actor_name, e.created_at
    from maintenance.request_events e
    left join identity.user_profiles up on up.user_id = e.actor_user_id
    where e.request_id = ${requestId}::uuid ${staff ? sql`` : sql`and e.visibility = 'shared' and e.event_type <> 'priority_changed'`}
    order by e.created_at, e.id
  `);

  const canTriage = requestBasis(context, "request.triage", ref) === "staff";
  const status = row.status;
  return {
    ...listItem(row, basis),
    rowVersion: Number(row.row_version),
    basis,
    // Requests raised from an inspection used to open with its number (INS-000001).
    description: row.source === "inspection" ? row.description.replace(/^INS-\d+\n\n/, "") : row.description,
    source: row.source,
    entryPermitted: row.entry_permitted,
    petsPresent: row.pets_present,
    preferredTimes: row.preferred_times,
    reporterName: staff ? row.reporter_name : null,
    events: events.rows.map((event) => ({
      id: event.id,
      eventType: event.event_type,
      visibility: event.visibility,
      body: event.body,
      fromValue: event.from_value,
      toValue: event.to_value,
      actorName: event.actor_name,
      createdAt: new Date(event.created_at),
    })),
    canTriage,
    canComment: requestBasis(context, "request.comment", ref) !== null && basis !== "owner",
    canCancel: basis === "occupant" && status === "submitted" && requestBasis(context, "request.create", ref) === "occupant",
    nextStatuses: canTriage ? STATUS_TRANSITIONS[status] : [],
  };
}

// ---------------------------------------------------------------------------
// Where the caller may report
// ---------------------------------------------------------------------------

export interface RequestTarget {
  propertyId: string;
  propertyName: string;
  /** Staff may report for the whole property (common areas, exterior). */
  wholeProperty: boolean;
  units: { id: string; unitNumber: string }[];
}

/**
 * Properties and units the caller may report a problem for: as staff (any
 * unit of a property they manage, or the whole property) or as an occupant
 * (their own current home only).
 */
export async function requestTargets(tx: Transaction, context: AccessContext, as: "staff" | "occupant"): Promise<RequestTarget[]> {
  const result = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number
    from portfolio.properties p
    left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null
    order by p.name, u.unit_number`);
  const occupied = new Set(context.occupancies.values());
  const targets = new Map<string, RequestTarget>();
  for (const row of result.rows) {
    const staff = as === "staff" && accessBasis(context, "request.create", { kind: "property", propertyId: row.property_id }) === "staff";
    let target = targets.get(row.property_id);
    if (!target) {
      target = { propertyId: row.property_id, propertyName: row.property_name, wholeProperty: staff, units: [] };
      targets.set(row.property_id, target);
    }
    if (!row.unit_id || !row.unit_number) continue;
    const allowed =
      staff ||
      (as === "occupant" &&
        occupied.has(row.unit_id) &&
        accessBasis(context, "request.create", { kind: "unit", propertyId: row.property_id, unitId: row.unit_id }) === "occupant");
    if (allowed) target.units.push({ id: row.unit_id, unitNumber: row.unit_number });
  }
  return [...targets.values()].filter((target) => target.wholeProperty || target.units.length > 0);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

const trimmed = (max: number) => z.string().trim().min(1).max(max);

export const createRequestInput = z.object({
  propertyId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  category: z.enum(REQUEST_CATEGORIES),
  title: trimmed(120),
  description: trimmed(4000),
  priority: z.enum(REQUEST_PRIORITIES),
  entryPermitted: z.boolean().default(false),
  petsPresent: z.boolean().default(false),
  preferredTimes: z.string().trim().max(500).optional(),
  source: z.enum(REQUEST_SOURCES).optional(),
});
export type CreateRequestInput = z.input<typeof createRequestInput>;

const FIELD_MESSAGES: Record<string, string> = {
  category: "Select a category.",
  title: "Enter a title.",
  description: "Describe the problem.",
  priority: "Select an urgency.",
  unitId: "Select a unit.",
  propertyId: "Select a property.",
  preferredTimes: "Preferred times are too long.",
};

function parseCreate(raw: unknown): z.output<typeof createRequestInput> {
  const parsed = createRequestInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(FIELD_MESSAGES[field] ?? "Check the details and try again.", { field });
  }
  return parsed.data;
}

async function nextReference(tx: Transaction, organizationId: string): Promise<string> {
  const result = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${organizationId}::uuid, 'MR') as reference`);
  const reference = result.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate a request reference");
  return reference;
}

/**
 * Reports a problem. Tenants report for a unit in their current occupancy;
 * staff report for any property (and optionally unit) they may create
 * requests for, and the request is linked to that unit's current occupancy
 * so the household can follow it.
 */
export async function createRequest(
  tx: Transaction,
  context: AccessContext,
  raw: unknown,
  meta: { correlationId?: string } = {},
): Promise<{ id: string; reference: string }> {
  const input = parseCreate(raw);
  const organizationId = context.organization.id;

  let propertyId: string;
  const unitId: string | null = input.unitId ?? null;
  if (unitId) {
    const unit = await tx.execute<{ property_id: string }>(
      sql`select u.property_id from portfolio.units u where u.id = ${unitId}::uuid and u.archived_at is null`,
    );
    const unitProperty = unit.rows[0]?.property_id;
    if (!unitProperty || (input.propertyId && input.propertyId !== unitProperty)) {
      throw validationFailed("Select a unit.", { field: "unitId" });
    }
    propertyId = unitProperty;
  } else if (input.propertyId) {
    propertyId = input.propertyId;
  } else {
    throw validationFailed("Select a property.", { field: "propertyId" });
  }

  const target = unitId ? ({ kind: "unit", propertyId, unitId } as const) : ({ kind: "property", propertyId } as const);
  const basis = accessBasis(context, "request.create", target);
  if (basis !== "staff" && basis !== "occupant") throw forbidden("You can't report a problem here.");

  let occupancyId: string | null = null;
  if (basis === "occupant") {
    if (!unitId) throw validationFailed("Select a unit.", { field: "unitId" });
    occupancyId = [...context.occupancies].find(([, occupiedUnit]) => occupiedUnit === unitId)?.[0] ?? null;
    if (!occupancyId) throw forbidden("You can't report a problem here.");
  } else if (unitId) {
    const current = await tx.execute<{ id: string }>(sql`
      select o.id from portfolio.occupancies o
      where o.unit_id = ${unitId}::uuid and o.status = 'active'
        and o.starts_on <= (now() at time zone ${context.organization.timezone})::date
        and (o.ends_on is null or o.ends_on > (now() at time zone ${context.organization.timezone})::date)
      order by o.starts_on desc limit 1`);
    occupancyId = current.rows[0]?.id ?? null;
  }

  const source = basis === "occupant" ? "tenant_portal" : (input.source && input.source !== "tenant_portal" ? input.source : "staff");
  const reference = await nextReference(tx, organizationId);
  const [created] = await tx
    .insert(requests)
    .values({
      organizationId,
      reference,
      propertyId,
      unitId,
      occupancyId,
      reporterUserId: context.userId,
      reporterPartyId: basis === "occupant" ? context.partyId : null,
      source,
      category: input.category,
      title: input.title,
      description: input.description,
      reportedPriority: input.priority,
      priority: input.priority,
      entryPermitted: input.entryPermitted,
      petsPresent: input.petsPresent,
      preferredTimes: input.preferredTimes || null,
      createdBy: context.userId,
      updatedBy: context.userId,
    })
    .returning({ id: requests.id });
  if (!created) throw new Error("Request insert returned no row");

  await tx.insert(requestEvents).values({
    createdAt: sql`clock_timestamp()`,
    organizationId,
    requestId: created.id,
    eventType: "created",
    visibility: "shared",
    toValue: "submitted",
    actorUserId: context.userId,
  });
  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "request.created",
    resourceType: "maintenance_request",
    resourceId: created.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: { reference, priority: input.priority, source },
  });
  await enqueueEvent(tx, {
    organizationId,
    eventType: input.priority === "emergency" ? "maintenance.request.emergency" : "maintenance.request.created",
    aggregateType: "maintenance_request",
    aggregateId: created.id,
    actorUserId: context.userId,
    payload: { reference, priority: input.priority },
  });
  const emergency = input.priority === "emergency";
  await notifyAboutRequest(tx, context, {
    eventType: emergency ? "request.emergency" : "request.created",
    requestId: created.id,
    staff: { permission: "request.triage", title: emergency ? "Emergency Request" : "New Request" },
    ...(emergency ? { owner: { title: "Emergency Request" } } : {}),
  });
  return { id: created.id, reference };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

type LockedRequest = RequestRef & { id: string; status: RequestStatus; priority: RequestPriority; rowVersion: number };

async function lockRequest(tx: Transaction, requestId: string): Promise<LockedRequest> {
  if (!z.uuid().safeParse(requestId).success) throw notFoundError();
  const result = await tx.execute<{
    id: string;
    property_id: string;
    unit_id: string | null;
    occupancy_id: string | null;
    status: RequestStatus;
    priority: RequestPriority;
    row_version: number;
  }>(sql`
    select r.id, r.property_id, r.unit_id, r.occupancy_id, r.status, r.priority, r.row_version
    from maintenance.requests r where r.id = ${requestId}::uuid for update`);
  const row = result.rows[0];
  if (!row) throw notFoundError();
  return {
    id: row.id,
    propertyId: row.property_id,
    unitId: row.unit_id,
    occupancyId: row.occupancy_id,
    status: row.status,
    priority: row.priority,
    rowVersion: Number(row.row_version),
  };
}

function requireTriage(context: AccessContext, request: LockedRequest): void {
  if (requestBasis(context, "request.triage", request) !== "staff") {
    if (!requestBasis(context, "request.view", request)) throw notFoundError();
    throw forbidden();
  }
}

const statusInput = z.object({
  requestId: z.uuid(),
  status: z.enum(REQUEST_STATUSES),
  note: z.string().trim().max(4000).optional(),
  rowVersion: z.number().int().positive(),
});

/** Moves a request to another status, with an optional note the tenant can read. */
export async function changeRequestStatus(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = statusInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Select a status.", { field: "status" });
  const input = parsed.data;
  const request = await lockRequest(tx, input.requestId);
  requireTriage(context, request);
  if (request.rowVersion !== input.rowVersion) throw versionConflict();
  if (request.status === input.status) return;
  if (!STATUS_TRANSITIONS[request.status].includes(input.status)) {
    throw conflict("That status change isn't allowed.");
  }

  const to = input.status;
  await tx.execute(sql`
    update maintenance.requests set
      status = ${to},
      triaged_at = coalesce(triaged_at, case when ${to} <> 'submitted' then now() end),
      triaged_by = coalesce(triaged_by, case when ${to} <> 'submitted' then ${context.userId}::uuid end),
      completed_at = case when ${to} = 'completed' then now() when ${to} in ('in_progress', 'reviewing') then null else completed_at end,
      closed_at = case when ${to} in ('closed', 'cancelled', 'declined') then now() when ${to} in ('in_progress', 'reviewing') then null else closed_at end,
      updated_by = ${context.userId}::uuid
    where id = ${request.id}::uuid`);
  await tx.insert(requestEvents).values({
    createdAt: sql`clock_timestamp()`,
    organizationId: context.organization.id,
    requestId: request.id,
    eventType: "status_changed",
    visibility: "shared",
    fromValue: request.status,
    toValue: to,
    body: input.note || null,
    actorUserId: context.userId,
  });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "request.status_changed",
    resourceType: "maintenance_request",
    resourceId: request.id,
    outcome: "success",
    details: { from: request.status, to },
  });
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType: "maintenance.request.status_changed",
    aggregateType: "maintenance_request",
    aggregateId: request.id,
    actorUserId: context.userId,
    payload: { from: request.status, to },
  });
  await notifyAboutRequest(tx, context, { eventType: "request.status_changed", requestId: request.id, occupant: { title: `Request ${STATUS_LABELS[to]}` } });
}

const priorityInput = z.object({ requestId: z.uuid(), priority: z.enum(REQUEST_PRIORITIES), rowVersion: z.number().int().positive() });

/** Sets the assessed priority (staff only; the tenant's reported urgency is kept). */
export async function setRequestPriority(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = priorityInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Select a priority.", { field: "priority" });
  const input = parsed.data;
  const request = await lockRequest(tx, input.requestId);
  requireTriage(context, request);
  if (request.rowVersion !== input.rowVersion) throw versionConflict();
  if (request.priority === input.priority) return;
  await tx.execute(sql`
    update maintenance.requests set priority = ${input.priority}, updated_by = ${context.userId}::uuid
    where id = ${request.id}::uuid`);
  await tx.insert(requestEvents).values({
    createdAt: sql`clock_timestamp()`,
    organizationId: context.organization.id,
    requestId: request.id,
    eventType: "priority_changed",
    visibility: "internal",
    fromValue: request.priority,
    toValue: input.priority,
    actorUserId: context.userId,
  });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "request.priority_changed",
    resourceType: "maintenance_request",
    resourceId: request.id,
    outcome: "success",
    details: { from: request.priority, to: input.priority },
  });
}

const commentInput = z.object({ requestId: z.uuid(), body: trimmed(4000), internal: z.boolean().default(false) });

/** Adds a reply the tenant can read, or (staff only) an internal note. */
export async function addRequestComment(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = commentInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Enter a message.", { field: "body" });
  const input = parsed.data;
  const request = await lockRequest(tx, input.requestId);
  if (input.internal) {
    requireTriage(context, request);
  } else {
    const basis = requestBasis(context, "request.comment", request);
    if (!basis || basis === "owner") {
      if (!requestBasis(context, "request.view", request)) throw notFoundError();
      throw forbidden();
    }
  }
  await tx.insert(requestEvents).values({
    createdAt: sql`clock_timestamp()`,
    organizationId: context.organization.id,
    requestId: request.id,
    eventType: "comment",
    visibility: input.internal ? "internal" : "shared",
    body: input.body,
    actorUserId: context.userId,
  });
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType: input.internal ? "maintenance.request.note_added" : "maintenance.request.comment_added",
    aggregateType: "maintenance_request",
    aggregateId: request.id,
    actorUserId: context.userId,
    payload: {},
  });
  if (!input.internal) {
    // Staff replies go to the household; the household's messages go to staff.
    const fromStaff = requestBasis(context, "request.comment", request) === "staff";
    await notifyAboutRequest(tx, context, {
      eventType: "request.comment_added",
      requestId: request.id,
      ...(fromStaff ? { occupant: { title: "New Message" } } : { staff: { permission: "request.triage", title: "New Message" } }),
    });
  }
}

/** A tenant withdraws their own request before anyone has reviewed it. */
export async function cancelOwnRequest(tx: Transaction, context: AccessContext, requestId: string): Promise<void> {
  const request = await lockRequest(tx, requestId);
  const basis = requestBasis(context, "request.create", request);
  if (basis !== "occupant") {
    if (!requestBasis(context, "request.view", request)) throw notFoundError();
    throw forbidden();
  }
  if (request.status !== "submitted") throw conflict("This request is already being handled.");
  await tx.execute(sql`
    update maintenance.requests set status = 'cancelled', closed_at = now(), updated_by = ${context.userId}::uuid
    where id = ${request.id}::uuid`);
  await tx.insert(requestEvents).values({
    createdAt: sql`clock_timestamp()`,
    organizationId: context.organization.id,
    requestId: request.id,
    eventType: "status_changed",
    visibility: "shared",
    fromValue: "submitted",
    toValue: "cancelled",
    actorUserId: context.userId,
  });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "request.cancelled",
    resourceType: "maintenance_request",
    resourceId: request.id,
    outcome: "success",
    details: {},
  });
  await notifyAboutRequest(tx, context, {
    eventType: "request.cancelled",
    requestId: request.id,
    staff: { permission: "request.triage", title: "Request Cancelled" },
    occupant: { title: "Request Cancelled" },
  });
}
