import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { loadAccessContext } from "@/server/authz/access-context";
import type { PermissionCode } from "@/server/authz/catalog";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { CONTACT_CHANNELS, CONTACT_DIRECTIONS, type ContactChannel, type ContactDirection } from "@/modules/messaging/schema";

/**
 * Contact log (spec 11): calls, emails, texts and visits that happened outside
 * Dwello. Staff only, using the messaging permissions on a staff grant:
 * message.view to read the log of a property, message.send to add to it.
 * Entries with no property are organization-wide and need an
 * organization-wide grant. Landlords and tenants never see the log.
 */

export type ContactLogView = "all" | "follow_ups";
export type ContactLogTargetKind = "work_order" | "request";

export interface ContactLogEntry {
  id: string;
  contactName: string;
  channel: ContactChannel;
  direction: ContactDirection;
  occurredAt: Date;
  summary: string;
  outcome: string | null;
  propertyName: string | null;
  unitNumber: string | null;
  workOrder: { id: string; reference: string; title: string } | null;
  request: { id: string; title: string } | null;
  followUpOn: string | null;
  followUpUserName: string | null;
  followUpDone: boolean;
  /** Overdue: the follow-up date has passed and it isn't done. */
  overdue: boolean;
  createdByName: string | null;
  canComplete: boolean;
}

export interface ContactLogOptions {
  assignees: { id: string; name: string }[];
  contacts: string[];
}

const isUuid = (value: string) => z.uuid().safeParse(value).success;
const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;

function orgWideStaff(context: AccessContext, permission: PermissionCode): boolean {
  return context.grants.some((grant) => grant.relationship === null && grant.scopeType === "organization" && grant.permissions.has(permission));
}

/** Staff access to an entry's property (or, with no property, organization-wide). */
export function staffOnLog(context: AccessContext, permission: PermissionCode, propertyId: string | null): boolean {
  if (propertyId === null) return orgWideStaff(context, permission);
  return accessBasis(context, permission, { kind: "property", propertyId }) === "staff";
}

/** Whether the caller may open the contact log at all. */
export function canUseContactLog(context: AccessContext, permission: PermissionCode = "message.view"): boolean {
  return context.grants.some((grant) => grant.relationship === null && grant.permissions.has(permission));
}

function staffCondition(context: AccessContext): SQL {
  if (orgWideStaff(context, "message.view")) return sql`true`;
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "message.view");
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return sql`false`;
  return sql`l.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`;
}

type Row = {
  id: string;
  property_id: string | null;
  contact_name: string;
  channel: ContactChannel;
  direction: ContactDirection;
  occurred_at: Date | string;
  summary: string;
  outcome: string | null;
  property_name: string | null;
  unit_number: string | null;
  work_order_id: string | null;
  work_order_reference: string | null;
  work_order_title: string | null;
  request_id: string | null;
  request_title: string | null;
  follow_up_on: string | null;
  follow_up_user_name: string | null;
  follow_up_done: boolean;
  overdue: boolean;
  created_by_name: string | null;
};

export async function listContactLog(
  tx: Transaction,
  context: AccessContext,
  options: { view?: ContactLogView; target?: { kind: ContactLogTargetKind; id: string }; limit?: number } = {},
): Promise<ContactLogEntry[]> {
  const today = sql`(now() at time zone ${context.organization.timezone})::date`;
  const conditions: SQL[] = [staffCondition(context)];
  if (options.view === "follow_ups") conditions.push(sql`l.follow_up_on is not null and l.follow_up_done_at is null`);
  if (options.target) {
    if (!isUuid(options.target.id)) return [];
    conditions.push(options.target.kind === "work_order" ? sql`l.work_order_id = ${options.target.id}::uuid` : sql`l.request_id = ${options.target.id}::uuid`);
  }
  const result = await tx.execute<Row>(sql`
    select l.id, l.property_id, l.contact_name, l.channel, l.direction, l.occurred_at, l.summary, l.outcome,
      p.name as property_name, u.unit_number, w.id as work_order_id, w.reference as work_order_reference, w.title as work_order_title,
      r.id as request_id, r.title as request_title, l.follow_up_on::text as follow_up_on,
      fu.display_name as follow_up_user_name, l.follow_up_done_at is not null as follow_up_done,
      (l.follow_up_on is not null and l.follow_up_done_at is null and l.follow_up_on < ${today}) as overdue,
      cb.display_name as created_by_name
    from messaging.communication_logs l
    left join portfolio.properties p on p.id = l.property_id
    left join portfolio.units u on u.id = l.unit_id
    left join maintenance.work_orders w on w.id = l.work_order_id
    left join maintenance.requests r on r.id = l.request_id
    left join identity.user_profiles fu on fu.user_id = l.follow_up_user_id
    left join identity.user_profiles cb on cb.user_id = l.created_by
    where ${sql.join(conditions, sql` and `)}
    order by ${options.view === "follow_ups" ? sql`l.follow_up_on, l.occurred_at desc` : sql`l.occurred_at desc`}, l.id
    limit ${options.limit ?? 300}`);
  return result.rows.map((row) => ({
    id: row.id,
    contactName: row.contact_name,
    channel: row.channel,
    direction: row.direction,
    occurredAt: new Date(row.occurred_at),
    summary: row.summary,
    outcome: row.outcome,
    propertyName: row.property_name,
    unitNumber: row.unit_number,
    workOrder: row.work_order_id && row.work_order_reference ? { id: row.work_order_id, reference: row.work_order_reference, title: row.work_order_title ?? row.work_order_reference } : null,
    request: row.request_id && row.request_title ? { id: row.request_id, title: row.request_title } : null,
    followUpOn: row.follow_up_on,
    followUpUserName: row.follow_up_user_name,
    followUpDone: row.follow_up_done,
    overdue: row.overdue,
    createdByName: row.created_by_name,
    canComplete: row.follow_up_on !== null && !row.follow_up_done && staffOnLog(context, "message.send", row.property_id),
  }));
}

/** Open follow-ups assigned to the caller, due today or earlier. */
export async function dueFollowUpCount(tx: Transaction, context: AccessContext): Promise<number> {
  if (!canUseContactLog(context)) return 0;
  const result = await tx.execute<{ count: string }>(sql`
    select count(*) as count from messaging.communication_logs l
    where ${staffCondition(context)} and l.follow_up_user_id = ${context.userId}::uuid and l.follow_up_done_at is null
      and l.follow_up_on <= (now() at time zone ${context.organization.timezone})::date`);
  return Number(result.rows[0]?.count ?? 0);
}

/** Staff who could take a follow-up, and names to suggest for the contact. */
export async function contactLogOptions(tx: Transaction, context: AccessContext): Promise<ContactLogOptions> {
  const staff = await tx.execute<{ user_id: string; name: string }>(sql`
    select distinct m.user_id, coalesce(up.display_name, u.email) as name
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    left join identity.user_profiles up on up.user_id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and ro.relationship is null and rp.permission_code = 'message.view'
    order by 2`);
  const contacts = await tx.execute<{ name: string }>(sql`
    select name from (
      select pa.display_name as name from identity.parties pa where pa.archived_at is null
      union
      select c.name from contractors.contractors c where c.status = 'active'
    ) names order by name limit 300`);
  return { assignees: staff.rows.map((row) => ({ id: row.user_id, name: row.name })), contacts: contacts.rows.map((row) => row.name) };
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const logInput = z.object({
  contactName: z.string().trim().min(1).max(120),
  channel: z.enum(CONTACT_CHANNELS),
  direction: z.enum(CONTACT_DIRECTIONS),
  /** Local date and time in the organization's time zone (yyyy-mm-ddThh:mm); now when empty. */
  occurredAt: z.string().trim().refine((value) => value === "" || DATE_TIME.test(value)),
  summary: z.string().trim().min(1).max(2000),
  outcome: z.string().trim().max(500),
  followUpOn: z.string().trim().refine((value) => value === "" || DATE.test(value)),
  followUpUserId: z.string().trim().max(64),
  location: z.string().trim().max(80).optional(),
  target: z.object({ kind: z.enum(["work_order", "request"]), id: z.string().max(64) }).optional(),
});

const FIELD_MESSAGES: Record<string, string> = {
  contactName: "Enter who it was with.",
  channel: "Choose how.",
  direction: "Choose a direction.",
  occurredAt: "Enter a valid date and time.",
  summary: "Enter a summary.",
  outcome: "Use a shorter outcome.",
  followUpOn: "Enter a valid follow-up date.",
};

type Placement = { propertyId: string | null; unitId: string | null; requestId: string | null; workOrderId: string | null };

async function resolvePlacement(tx: Transaction, context: AccessContext, input: z.infer<typeof logInput>): Promise<Placement> {
  if (input.target) {
    if (!isUuid(input.target.id)) throw notFoundError();
    const table = input.target.kind === "work_order" ? sql`maintenance.work_orders` : sql`maintenance.requests`;
    const permission: PermissionCode = input.target.kind === "work_order" ? "work_order.view" : "request.view";
    const found = await tx.execute<{ property_id: string; unit_id: string | null }>(sql`select t.property_id, t.unit_id from ${table} t where t.id = ${input.target.id}::uuid`);
    const row = found.rows[0];
    if (!row || accessBasis(context, permission, { kind: "property", propertyId: row.property_id }) !== "staff") throw notFoundError();
    return {
      propertyId: row.property_id,
      unitId: row.unit_id,
      requestId: input.target.kind === "request" ? input.target.id : null,
      workOrderId: input.target.kind === "work_order" ? input.target.id : null,
    };
  }
  const location = input.location ?? "";
  if (location === "") return { propertyId: null, unitId: null, requestId: null, workOrderId: null };
  const [kind, id = ""] = location.split(":");
  if (isUuid(id) && kind === "p") {
    const result = await tx.execute<{ id: string }>(sql`select p.id from portfolio.properties p where p.id = ${id}::uuid and p.archived_at is null`);
    if (result.rows[0]) return { propertyId: id, unitId: null, requestId: null, workOrderId: null };
  }
  if (isUuid(id) && kind === "u") {
    const result = await tx.execute<{ property_id: string }>(sql`select u.property_id from portfolio.units u where u.id = ${id}::uuid and u.archived_at is null`);
    if (result.rows[0]) return { propertyId: result.rows[0].property_id, unitId: id, requestId: null, workOrderId: null };
  }
  throw validationFailed("Choose a property.", { field: "location" });
}

/** Adds an entry to the contact log, optionally with a follow-up for a staff member. */
export async function logContact(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const parsed = logInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(FIELD_MESSAGES[field] ?? "Check the entry and try again.", { field });
  }
  const input = parsed.data;
  const placement = await resolvePlacement(tx, context, input);
  if (!staffOnLog(context, "message.send", placement.propertyId)) {
    if (staffOnLog(context, "message.view", placement.propertyId)) throw forbidden();
    throw notFoundError();
  }

  const timezone = context.organization.timezone;
  const occurredAt = input.occurredAt ? sql`(${input.occurredAt}::timestamp at time zone ${timezone})` : sql`now()`;
  if (input.occurredAt) {
    const check = await tx.execute<{ future: boolean; ancient: boolean }>(sql`
      select ${occurredAt} > now() + interval '10 minutes' as future, ${occurredAt} < now() - interval '5 years' as ancient`);
    if (check.rows[0]?.future || check.rows[0]?.ancient) throw validationFailed("Enter a valid date and time.", { field: "occurredAt" });
  }

  let followUpUserId: string | null = null;
  if (input.followUpUserId) {
    if (!input.followUpOn) throw validationFailed("Enter a follow-up date.", { field: "followUpOn" });
    if (!isUuid(input.followUpUserId)) throw validationFailed("Choose who follows up.", { field: "followUpUserId" });
    const assignee = await loadAccessContext(tx, input.followUpUserId, context.organization.id);
    if (!assignee || !staffOnLog(assignee, "message.view", placement.propertyId)) throw validationFailed("Choose who follows up.", { field: "followUpUserId" });
    followUpUserId = input.followUpUserId;
  }

  const organizationId = context.organization.id;
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into messaging.communication_logs (organization_id, property_id, unit_id, request_id, work_order_id, contact_name, channel, direction,
      occurred_at, summary, outcome, follow_up_on, follow_up_user_id, created_by)
    values (${organizationId}::uuid, ${placement.propertyId}::uuid, ${placement.unitId}::uuid, ${placement.requestId}::uuid, ${placement.workOrderId}::uuid,
      ${input.contactName}, ${input.channel}, ${input.direction}, ${occurredAt}, ${input.summary}, ${input.outcome || null},
      ${input.followUpOn || null}::date, ${followUpUserId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "contact.logged",
    resourceType: "communication_log",
    resourceId: id,
    outcome: "success",
    details: { channel: input.channel, direction: input.direction, propertyId: placement.propertyId, followUpOn: input.followUpOn || null },
  });
  return { id };
}

/** Closes an entry's follow-up. */
export async function completeFollowUp(tx: Transaction, context: AccessContext, entryId: string): Promise<void> {
  if (!isUuid(entryId)) throw notFoundError();
  const found = await tx.execute<{ property_id: string | null; follow_up_on: string | null; done: boolean }>(sql`
    select l.property_id, l.follow_up_on::text as follow_up_on, l.follow_up_done_at is not null as done
    from messaging.communication_logs l where l.id = ${entryId}::uuid for update`);
  const row = found.rows[0];
  if (!row || !staffOnLog(context, "message.view", row.property_id)) throw notFoundError();
  if (!staffOnLog(context, "message.send", row.property_id)) throw forbidden();
  if (!row.follow_up_on || row.done) return;
  await tx.execute(sql`
    update messaging.communication_logs set follow_up_done_at = now(), follow_up_done_by = ${context.userId}::uuid where id = ${entryId}::uuid`);
}
