import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Transaction } from "@/server/db/scope";
import type { PermissionCode, Portal } from "@/server/authz/catalog";
import { accessBasis, actsForContractor, type AccessContext } from "@/server/authz/policy";
import { loadAccessContext } from "@/server/authz/access-context";
import { requestBasis } from "@/modules/maintenance/requests";
import { NOTIFICATION_RESOURCES, notifications } from "@/modules/notifications/schema";
import { withoutApprovalNumber } from "@/modules/finance/labels";

/**
 * In-app notifications (spec 10). They are written in the same transaction as
 * the change they report, so they can't be lost or sent for a change that
 * rolled back. Each recipient is checked with the same policy the screens use
 * at that moment: a notification only goes to someone who may open the record,
 * never to the person who made the change, and its text never carries more
 * than that person may see (no internal notes, costs or other tenants).
 */

export type NotificationResource = (typeof NOTIFICATION_RESOURCES)[number];

interface RequestFacts {
  id: string;
  reference: string;
  title: string;
  propertyId: string;
  unitId: string | null;
  occupancyId: string | null;
}

export interface RequestNotice {
  eventType: string;
  requestId: string;
  /** Staff holding this permission for the property. Staff open a work order instead when one is given. */
  staff?: { permission: PermissionCode; title: string; workOrderId?: string };
  /** Landlords who own the property. */
  owner?: { title: string };
  /** The tenants of the home the request is for. */
  occupant?: { title: string };
  /** Added after the reference and title, e.g. a visit window. */
  extra?: string;
}

const MAX_DETAIL = 300;

async function requestFacts(tx: Transaction, requestId: string): Promise<RequestFacts | null> {
  const result = await tx.execute<{ id: string; reference: string; title: string; property_id: string; unit_id: string | null; occupancy_id: string | null }>(sql`
    select r.id, r.reference, r.title, r.property_id, r.unit_id, r.occupancy_id from maintenance.requests r where r.id = ${requestId}::uuid`);
  const row = result.rows[0];
  return row
    ? { id: row.id, reference: row.reference, title: row.title, propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id }
    : null;
}

/**
 * Members (other than the actor) holding a permission through a current role
 * assignment of the right kind. A cheap first cut; each one is then checked
 * against the record with the full policy.
 */
async function candidates(tx: Transaction, context: AccessContext, notice: RequestNotice): Promise<string[]> {
  const kinds: ReturnType<typeof sql>[] = [];
  if (notice.staff) kinds.push(sql`(ro.relationship is null and rp.permission_code = ${notice.staff.permission})`);
  if (notice.owner) kinds.push(sql`(ro.relationship = 'ownership' and rp.permission_code = 'request.view')`);
  if (notice.occupant) kinds.push(sql`(ro.relationship = 'occupancy' and rp.permission_code = 'request.view')`);
  if (kinds.length === 0) return [];
  const result = await tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and m.user_id <> ${context.userId}::uuid
      and (${sql.join(kinds, sql` or `)})`);
  return result.rows.map((row) => row.user_id);
}

/** Notifies everyone who should hear about a change to a request. Returns how many were created. */
export async function notifyAboutRequest(tx: Transaction, context: AccessContext, notice: RequestNotice): Promise<number> {
  const request = await requestFacts(tx, notice.requestId);
  if (!request) return 0;
  const ref = { propertyId: request.propertyId, unitId: request.unitId, occupancyId: request.occupancyId };
  const property = { kind: "property" as const, propertyId: request.propertyId };
  const detail = [request.title, notice.extra].filter(Boolean).join(" · ").slice(0, MAX_DETAIL);

  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const userId of await candidates(tx, context, notice)) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient) continue;
    const basis = requestBasis(recipient, "request.view", ref);
    let portal: Portal | null = null;
    let title = "";
    let resourceType: NotificationResource = "maintenance_request";
    let resourceId = request.id;
    if (notice.staff && basis === "staff" && accessBasis(recipient, notice.staff.permission, property) === "staff") {
      if (notice.staff.workOrderId) {
        if (accessBasis(recipient, "work_order.view", property) !== "staff") continue;
        resourceType = "work_order";
        resourceId = notice.staff.workOrderId;
      }
      portal = "manager";
      title = notice.staff.title;
    } else if (notice.owner && basis === "owner") {
      portal = "landlord";
      title = notice.owner.title;
    } else if (notice.occupant && basis === "occupant") {
      portal = "tenant";
      title = notice.occupant.title;
    }
    if (!portal) continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal,
      eventType: notice.eventType,
      title,
      detail,
      resourceType,
      resourceId,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

export interface ApprovalNotice {
  eventType: string;
  approvalId: string;
  propertyId: string;
  detail: string;
  /** Those who may decide (owners of the property and staff holding approval.decide). */
  approvers?: { title: string };
  /** Staff who may ask for approval at the property. */
  staff?: { title: string };
}

/** Notifies approvers and/or requesting staff about an approval request. Returns how many were created. */
export async function notifyAboutApproval(tx: Transaction, context: AccessContext, notice: ApprovalNotice): Promise<number> {
  const kinds: ReturnType<typeof sql>[] = [];
  if (notice.approvers) kinds.push(sql`((ro.relationship is null or ro.relationship = 'ownership') and rp.permission_code = 'approval.decide')`);
  if (notice.staff) kinds.push(sql`(ro.relationship is null and rp.permission_code = 'approval.request')`);
  if (kinds.length === 0) return 0;
  const result = await tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and m.user_id <> ${context.userId}::uuid
      and (${sql.join(kinds, sql` or `)})`);
  const property = { kind: "property" as const, propertyId: notice.propertyId };
  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const { user_id: userId } of result.rows) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient) continue;
    let portal: Portal | null = null;
    let title = "";
    const decides = accessBasis(recipient, "approval.decide", property);
    if (notice.approvers && (decides === "staff" || decides === "owner")) {
      portal = decides === "owner" ? "landlord" : "manager";
      title = notice.approvers.title;
    } else if (notice.staff && accessBasis(recipient, "approval.request", property) === "staff") {
      portal = "manager";
      title = notice.staff.title;
    }
    if (!portal) continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal,
      eventType: notice.eventType,
      title,
      detail: notice.detail.slice(0, MAX_DETAIL),
      resourceType: "approval_request",
      resourceId: notice.approvalId,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

/** Tells staff who verify invoices at the property about an invoice (manager portal). Returns how many were created. */
export async function notifyInvoiceVerifiers(
  tx: Transaction,
  context: AccessContext,
  notice: { eventType: string; invoiceId: string; propertyId: string; title: string; detail: string },
): Promise<number> {
  const result = await tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and m.user_id <> ${context.userId}::uuid
      and ro.relationship is null and rp.permission_code = 'invoice.verify'`);
  const property = { kind: "property" as const, propertyId: notice.propertyId };
  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const { user_id: userId } of result.rows) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient || accessBasis(recipient, "invoice.verify", property) !== "staff") continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal: "manager",
      eventType: notice.eventType,
      title: notice.title,
      detail: notice.detail.slice(0, MAX_DETAIL),
      resourceType: "invoice",
      resourceId: notice.invoiceId,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

interface WorkOrderFacts {
  id: string;
  reference: string;
  title: string;
  propertyId: string;
  contractorId: string | null;
  status: string;
}

async function workOrderFacts(tx: Transaction, workOrderId: string): Promise<WorkOrderFacts | null> {
  const result = await tx.execute<{ id: string; reference: string; title: string; property_id: string; contractor_id: string | null; status: string }>(sql`
    select w.id, w.reference, w.title, w.property_id, w.contractor_id, w.status from maintenance.work_orders w where w.id = ${workOrderId}::uuid`);
  const row = result.rows[0];
  return row
    ? { id: row.id, reference: row.reference, title: row.title, propertyId: row.property_id, contractorId: row.contractor_id, status: row.status }
    : null;
}

/** Active members other than the actor, narrowed by a condition on their role (alias ro) and its permissions (alias rp). */
async function membersWith(tx: Transaction, context: AccessContext, condition: ReturnType<typeof sql>): Promise<string[]> {
  const result = await tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and m.user_id <> ${context.userId}::uuid
      and ${condition}`);
  return result.rows.map((row) => row.user_id);
}

/**
 * Tells staff who manage the work order's property about something the
 * contractor did (manager portal). Returns how many were created.
 */
export async function notifyWorkOrderStaff(
  tx: Transaction,
  context: AccessContext,
  notice: { eventType: string; workOrderId: string; title: string; extra?: string; permission?: "work_order.manage" | "quote.manage" | "invoice.manage" },
): Promise<number> {
  const workOrder = await workOrderFacts(tx, notice.workOrderId);
  if (!workOrder) return 0;
  const permission = notice.permission ?? "work_order.manage";
  const property = { kind: "property" as const, propertyId: workOrder.propertyId };
  const detail = [workOrder.title, notice.extra].filter(Boolean).join(" · ").slice(0, MAX_DETAIL);
  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const userId of await membersWith(tx, context, sql`ro.relationship is null and rp.permission_code = ${permission}`)) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient || accessBasis(recipient, permission, property) !== "staff") continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal: "manager",
      eventType: notice.eventType,
      title: notice.title,
      detail,
      resourceType: "work_order",
      resourceId: workOrder.id,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

/**
 * Tells the logins of the job's contractor company about their job (contractor
 * portal): a new job, or a visit booked, moved or cancelled. Only the company
 * the job is assigned to right now hears about it. Returns how many were created.
 */
export async function notifyJobContractor(
  tx: Transaction,
  context: AccessContext,
  notice: { eventType: string; workOrderId: string; title: string; extra?: string },
): Promise<number> {
  const workOrder = await workOrderFacts(tx, notice.workOrderId);
  // Contractors never see drafts.
  if (!workOrder?.contractorId || workOrder.status === "draft") return 0;
  const detail = [workOrder.title, notice.extra].filter(Boolean).join(" · ").slice(0, MAX_DETAIL);
  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const userId of await contractorLogins(tx, context, workOrder.contractorId)) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient || !actsForContractor(recipient, "job.view", workOrder.contractorId)) continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal: "contractor",
      eventType: notice.eventType,
      title: notice.title,
      detail,
      resourceType: "work_order",
      resourceId: workOrder.id,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

/** Logins linked to the company's active contacts, other than the actor. */
async function contractorLogins(tx: Transaction, context: AccessContext, contractorId: string): Promise<string[]> {
  const result = await tx.execute<{ user_id: string }>(sql`
    select cu.user_id from contractors.contact_users cu
    join contractors.contacts k on k.organization_id = cu.organization_id and k.id = cu.contact_id
    where cu.organization_id = ${context.organization.id}::uuid and k.contractor_id = ${contractorId}::uuid and k.active
      and cu.user_id <> ${context.userId}::uuid`);
  return result.rows.map((row) => row.user_id);
}

/** Tells the logins of a quote's contractor company about their quote (contractor portal). */
export async function notifyQuoteContractor(tx: Transaction, context: AccessContext, notice: { eventType: string; quoteId: string; title: string }): Promise<number> {
  const found = await tx.execute<{ id: string; reference: string; contractor_id: string; title: string }>(sql`
    select q.id, q.reference, q.contractor_id, w.title from finance.quotes q join maintenance.work_orders w on w.id = q.work_order_id
    where q.id = ${notice.quoteId}::uuid`);
  const quote = found.rows[0];
  if (!quote) return 0;
  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const userId of await contractorLogins(tx, context, quote.contractor_id)) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient || !actsForContractor(recipient, "job.quote", quote.contractor_id)) continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal: "contractor",
      eventType: notice.eventType,
      title: notice.title,
      detail: `${quote.reference} · ${quote.title}`.slice(0, MAX_DETAIL),
      resourceType: "quote",
      resourceId: quote.id,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

/** Requests linked to a work order, for notices about the job. */
export async function linkedRequestIds(tx: Transaction, workOrderId: string): Promise<string[]> {
  const result = await tx.execute<{ request_id: string }>(sql`
    select l.request_id from maintenance.work_order_requests l where l.work_order_id = ${workOrderId}::uuid order by l.created_at`);
  return result.rows.map((row) => row.request_id);
}

// ---------------------------------------------------------------------------
// The recipient's own notifications
// ---------------------------------------------------------------------------

export interface NotificationView {
  id: string;
  portal: Portal;
  title: string;
  detail: string | null;
  resourceType: NotificationResource;
  resourceId: string;
  createdAt: Date;
  read: boolean;
}

export async function listNotifications(tx: Transaction, context: AccessContext, limit = 100): Promise<NotificationView[]> {
  const result = await tx.execute<{
    id: string;
    portal: Portal;
    title: string;
    detail: string | null;
    resource_type: NotificationResource;
    resource_id: string;
    created_at: string | Date;
    read_at: string | Date | null;
  }>(sql`
    select n.id, n.portal, n.title, n.detail, n.resource_type, n.resource_id, n.created_at, n.read_at
    from messaging.notifications n
    where n.organization_id = ${context.organization.id}::uuid and n.recipient_user_id = ${context.userId}::uuid
    order by n.created_at desc, n.id
    limit ${limit}`);
  return result.rows.map((row) => ({
    id: row.id,
    portal: row.portal,
    title: row.title,
    detail: row.detail === null ? null : withoutApprovalNumber(row.detail),
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    createdAt: new Date(row.created_at),
    read: row.read_at !== null,
  }));
}

export async function unreadNotificationCount(tx: Transaction, context: AccessContext): Promise<number> {
  const result = await tx.execute<{ count: string }>(sql`
    select count(*) as count from messaging.notifications n
    where n.organization_id = ${context.organization.id}::uuid and n.recipient_user_id = ${context.userId}::uuid and n.read_at is null`);
  return Number(result.rows[0]?.count ?? 0);
}

/** Marks one of the caller's notifications read and returns where it points, or null when it isn't theirs. */
export async function openNotification(
  tx: Transaction,
  context: AccessContext,
  notificationId: string,
): Promise<{ portal: Portal; resourceType: NotificationResource; resourceId: string } | null> {
  if (!z.uuid().safeParse(notificationId).success) return null;
  const result = await tx.execute<{ portal: Portal; resource_type: NotificationResource; resource_id: string }>(sql`
    update messaging.notifications set read_at = coalesce(read_at, now())
    where id = ${notificationId}::uuid and organization_id = ${context.organization.id}::uuid and recipient_user_id = ${context.userId}::uuid
    returning portal, resource_type, resource_id`);
  const row = result.rows[0];
  return row ? { portal: row.portal, resourceType: row.resource_type, resourceId: row.resource_id } : null;
}

export async function markAllNotificationsRead(tx: Transaction, context: AccessContext): Promise<number> {
  const result = await tx.execute(sql`
    update messaging.notifications set read_at = now()
    where organization_id = ${context.organization.id}::uuid and recipient_user_id = ${context.userId}::uuid and read_at is null`);
  return result.rowCount ?? 0;
}

/** The screen a notification opens. Built from stored ids only, never from request input. */
export function notificationPath(slug: string, target: { portal: Portal; resourceType: NotificationResource; resourceId: string }): string {
  if (target.resourceType === "work_order") {
    return target.portal === "contractor" ? `/o/${slug}/contractor/jobs/${target.resourceId}` : `/o/${slug}/manager/work-orders/${target.resourceId}`;
  }
  if (target.resourceType === "quote") return `/o/${slug}/contractor/quotes/${target.resourceId}`;
  if (target.resourceType === "approval_request") return `/o/${slug}/${target.portal}/approvals/${target.resourceId}`;
  if (target.resourceType === "invoice") return `/o/${slug}/${target.portal}/invoices/${target.resourceId}`;
  if (target.resourceType === "conversation") return `/o/${slug}/${target.portal}/messages/${target.resourceId}`;
  if (target.resourceType === "communication_log") return `/o/${slug}/manager/messages/contacts?view=follow-ups`;
  if (target.resourceType === "service_schedule") return `/o/${slug}/${target.portal}/preventive/${target.resourceId}`;
  if (target.resourceType === "asset") return `/o/${slug}/${target.portal}/assets/${target.resourceId}`;
  if (target.resourceType === "inspection") return `/o/${slug}/${target.portal}/inspections/${target.resourceId}`;
  return `/o/${slug}/${target.portal}/requests/${target.resourceId}`;
}
