import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { APPROVAL_ACTIONS, APPROVAL_STATUSES, AUTHORIZATION_KINDS } from "@/modules/finance/schema";
import { centsToDecimal, decimalToCents, formatMoney, parseCents } from "@/modules/finance/money";
import {
  approvalLimits,
  authoritySnapshot,
  limitFor,
  openApproval,
  recordWorkAuthorization,
  selectedQuote,
  type ApprovalLimits,
  type SelectedQuote,
} from "@/modules/finance/authority";
import { applyWorkOrderStatus, lockForManage, workOrderEvent, type LockedWorkOrder, type WorkOrderStatus } from "@/modules/maintenance/work-orders";
import { linkedRequestIds, notifyAboutApproval, notifyAboutRequest, notifyQuoteContractor } from "@/modules/notifications/service";

/**
 * Approvals (spec 6). When work is over the property's delegated limit, staff
 * ask for approval of an amount, tied to the exact quote version when one was
 * selected. The owner (or an administrator) approves with a maximum and
 * conditions, declines with a reason, or asks a question. Every step is kept
 * in finance.approval_decisions; approving writes the authorization ledger
 * and moves the work order to Authorized.
 *
 * Locks: work order first, then the approval request, like every work order
 * change, so concurrent decisions serialize and the second one sees the first.
 */

export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];
export type AuthorizationKind = (typeof AUTHORIZATION_KINDS)[number];

/** Statuses in which work can be authorized or sent for approval. */
export const AUTHORIZABLE_STATUSES: readonly WorkOrderStatus[] = ["draft", "awaiting_quote", "awaiting_authorization"];

export interface ApprovalListItem {
  id: string;
  reference: string;
  status: ApprovalStatus;
  amount: number;
  currency: string;
  requestedAt: Date;
  dueOn: string | null;
  workOrderId: string;
  workOrderReference: string;
  workOrderTitle: string;
  propertyName: string;
  unitNumber: string | null;
  contractorName: string | null;
}

export interface ApprovalEntryView {
  id: string;
  action: ApprovalAction;
  approvedAmount: number | null;
  conditions: string | null;
  note: string | null;
  actorName: string | null;
  createdAt: Date;
}

export interface ApprovalDetail extends ApprovalListItem {
  note: string | null;
  requestedByName: string | null;
  decidedAt: Date | null;
  rowVersion: number;
  propertyId: string;
  workOrderStatus: WorkOrderStatus;
  workOrderPriority: string;
  workOrderCategory: string;
  workOrderDescription: string;
  quoteId: string | null;
  quoteReference: string | null;
  quoteVersion: number | null;
  changeOrder: { id: string; number: number; scope: string } | null;
  /** Authorized before this request (cents); null when nothing priced yet. */
  authorizedTotal: number | null;
  entries: ApprovalEntryView[];
  canDecide: boolean;
  canRespond: boolean;
  canWithdraw: boolean;
}

export interface AuthorizationView {
  id: string;
  kind: AuthorizationKind;
  amount: number | null;
  currency: string;
  quoteReference: string | null;
  approvalReference: string | null;
  changeOrderNumber: number | null;
  conditions: string | null;
  note: string | null;
  authorizedByName: string | null;
  createdAt: Date;
}

export interface WorkOrderAuthorization {
  authorized: boolean;
  total: number | null;
  entries: AuthorizationView[];
  open: { id: string; reference: string; status: string } | null;
  limits: ApprovalLimits;
  limit: number | null;
  quote: SelectedQuote | null;
  canAuthorize: boolean;
  canRequest: boolean;
}

const property = (propertyId: string) => ({ kind: "property" as const, propertyId });
const versionConflict = () => new AppError("version_conflict", "This approval changed. Refresh the page.");

function canView(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "approval.view", property(propertyId));
  return basis === "staff" || basis === "owner";
}

export function canDecideApprovals(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "approval.decide", property(propertyId));
  return basis === "staff" || basis === "owner";
}

function canRequestApprovals(context: AccessContext, propertyId: string): boolean {
  return accessBasis(context, "approval.request", property(propertyId)) === "staff";
}

function propertyClause(context: AccessContext, permission: "approval.view" | "approval.decide") {
  const filter = propertyFilter(context, permission);
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return sql`false`;
  return sql`w.property_id in (${sql.join(
    [...filter.propertyIds].map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

type ListRow = {
  id: string;
  reference: string;
  status: ApprovalStatus;
  amount: string;
  currency: string;
  requested_at: string | Date;
  due_on: string | null;
  work_order_id: string;
  work_order_reference: string;
  work_order_title: string;
  property_name: string;
  unit_number: string | null;
  contractor_name: string | null;
};

const listColumns = sql`
  a.id, a.reference, a.status, a.amount::text as amount, a.currency, a.requested_at, a.due_on::text as due_on,
  w.id as work_order_id, w.reference as work_order_reference, w.title as work_order_title,
  p.name as property_name, u.unit_number, c.name as contractor_name`;

const listJoins = sql`
  from finance.approval_requests a
  join maintenance.work_orders w on w.id = a.work_order_id
  join portfolio.properties p on p.id = w.property_id
  left join portfolio.units u on u.id = w.unit_id
  left join finance.quotes q on q.id = a.quote_id
  left join finance.change_orders co on co.id = a.change_order_id
  left join contractors.contractors c on c.id = coalesce(q.contractor_id, w.contractor_id)`;

function toListItem(row: ListRow): ApprovalListItem {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    amount: decimalToCents(row.amount),
    currency: row.currency,
    requestedAt: new Date(row.requested_at),
    dueOn: row.due_on,
    workOrderId: row.work_order_id,
    workOrderReference: row.work_order_reference,
    workOrderTitle: row.work_order_title,
    propertyName: row.property_name,
    unitNumber: row.unit_number,
    contractorName: row.contractor_name,
  };
}

/** Approval requests the caller may see: open ones first, then the most recent. */
export async function listApprovals(tx: Transaction, context: AccessContext, options: { open?: boolean } = {}): Promise<ApprovalListItem[]> {
  const result = await tx.execute<ListRow>(sql`
    select ${listColumns} ${listJoins}
    where ${propertyClause(context, "approval.view")}
      ${options.open ? sql`and a.status in ('pending', 'info_requested')` : sql``}
    order by (a.status in ('pending', 'info_requested')) desc, a.requested_at desc
    limit 200`);
  return result.rows.map(toListItem);
}

/** Pending requests this person may decide (nav badge). */
export async function pendingApprovalCount(tx: Transaction, context: AccessContext): Promise<number> {
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from finance.approval_requests a join maintenance.work_orders w on w.id = a.work_order_id
    where a.status = 'pending' and ${propertyClause(context, "approval.decide")}`);
  return Number(result.rows[0]?.count ?? 0);
}

export async function getApproval(tx: Transaction, context: AccessContext, approvalId: string): Promise<ApprovalDetail | null> {
  if (!z.uuid().safeParse(approvalId).success) return null;
  const result = await tx.execute<
    ListRow & {
      note: string | null;
      requested_by_name: string | null;
      decided_at: string | Date | null;
      row_version: number;
      property_id: string;
      work_order_status: WorkOrderStatus;
      work_order_priority: string;
      work_order_category: string;
      work_order_description: string;
      quote_id: string | null;
      quote_reference: string | null;
      quote_version: number | null;
      change_order_id: string | null;
      change_order_number: number | null;
      change_order_scope: string | null;
    }
  >(sql`
    select ${listColumns}, a.note, a.decided_at, a.row_version, w.property_id, w.status as work_order_status, w.priority as work_order_priority,
      w.category as work_order_category, w.description as work_order_description, a.quote_id, q.reference as quote_reference,
      co.id as change_order_id, co.number as change_order_number, co.scope as change_order_scope,
      (select v.version from finance.quote_versions v where v.id = a.quote_version_id) as quote_version,
      (select up.display_name from identity.user_profiles up where up.user_id = a.requested_by) as requested_by_name
    ${listJoins}
    where a.id = ${approvalId}::uuid`);
  const row = result.rows[0];
  if (!row || !canView(context, row.property_id)) return null;
  const entries = await tx.execute<{
    id: string;
    action: ApprovalAction;
    approved_amount: string | null;
    conditions: string | null;
    note: string | null;
    actor_name: string | null;
    created_at: string | Date;
  }>(sql`
    select d.id, d.action, d.approved_amount::text as approved_amount, d.conditions, d.note, d.created_at,
      (select up.display_name from identity.user_profiles up where up.user_id = d.actor_user_id) as actor_name
    from finance.approval_decisions d where d.approval_request_id = ${row.id}::uuid order by d.created_at, d.id`);
  const open = row.status === "pending" || row.status === "info_requested";
  return {
    ...toListItem(row),
    note: row.note,
    requestedByName: row.requested_by_name,
    decidedAt: row.decided_at ? new Date(row.decided_at) : null,
    rowVersion: Number(row.row_version),
    propertyId: row.property_id,
    workOrderStatus: row.work_order_status,
    workOrderPriority: row.work_order_priority,
    workOrderCategory: row.work_order_category,
    workOrderDescription: row.work_order_description,
    quoteId: row.quote_id,
    quoteReference: row.quote_reference,
    quoteVersion: row.quote_version === null ? null : Number(row.quote_version),
    changeOrder: row.change_order_id ? { id: row.change_order_id, number: Number(row.change_order_number), scope: row.change_order_scope ?? "" } : null,
    authorizedTotal: row.change_order_id ? await authorizedTotalBefore(tx, row.work_order_id, row.id) : null,
    entries: entries.rows.map((entry) => ({
      id: entry.id,
      action: entry.action,
      approvedAmount: entry.approved_amount === null ? null : decimalToCents(entry.approved_amount),
      conditions: entry.conditions,
      note: entry.note,
      actorName: entry.actor_name,
      createdAt: new Date(entry.created_at),
    })),
    canDecide: open && canDecideApprovals(context, row.property_id),
    canRespond: row.status === "info_requested" && canRequestApprovals(context, row.property_id),
    canWithdraw: open && canRequestApprovals(context, row.property_id),
  };
}

/** What was authorized on the work order when this request was made. */
async function authorizedTotalBefore(tx: Transaction, workOrderId: string, approvalId: string): Promise<number | null> {
  const result = await tx.execute<{ total: string | null }>(sql`
    select sum(a.amount)::text as total from finance.work_authorizations a
    where a.work_order_id = ${workOrderId}::uuid
      and a.created_at < (select r.requested_at from finance.approval_requests r where r.id = ${approvalId}::uuid)`);
  const total = result.rows[0]?.total;
  return total == null ? null : decimalToCents(total);
}

/** Everything the work order's Authorization card needs (staff who may see approvals). */
export async function workOrderAuthorization(
  tx: Transaction,
  context: AccessContext,
  workOrder: { id: string; propertyId: string; priority: string; status: WorkOrderStatus },
): Promise<WorkOrderAuthorization | null> {
  const target = property(workOrder.propertyId);
  if (accessBasis(context, "approval.view", target) !== "staff") return null;
  const ledger = await tx.execute<{
    id: string;
    kind: AuthorizationKind;
    amount: string | null;
    currency: string;
    quote_reference: string | null;
    approval_reference: string | null;
    change_order_number: number | null;
    conditions: string | null;
    note: string | null;
    authorized_by_name: string | null;
    created_at: string | Date;
  }>(sql`
    select a.id, a.kind, a.amount::text as amount, a.currency, q.reference as quote_reference, r.reference as approval_reference,
      (select co.number from finance.change_orders co where co.id = a.change_order_id) as change_order_number,
      a.conditions, a.note, a.created_at,
      (select up.display_name from identity.user_profiles up where up.user_id = a.authorized_by) as authorized_by_name
    from finance.work_authorizations a
    left join finance.quotes q on q.id = a.quote_id
    left join finance.approval_requests r on r.id = a.approval_request_id
    where a.work_order_id = ${workOrder.id}::uuid order by a.created_at, a.id`);
  const current = await tx.execute<{ authorized: boolean }>(sql`select w.authorized_at is not null as authorized from maintenance.work_orders w where w.id = ${workOrder.id}::uuid`);
  const entries: AuthorizationView[] = ledger.rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    amount: row.amount === null ? null : decimalToCents(row.amount),
    currency: row.currency,
    quoteReference: row.quote_reference,
    approvalReference: row.approval_reference,
    changeOrderNumber: row.change_order_number === null ? null : Number(row.change_order_number),
    conditions: row.conditions,
    note: row.note,
    authorizedByName: row.authorized_by_name,
    createdAt: new Date(row.created_at),
  }));
  const priced = entries.filter((entry) => entry.amount !== null);
  const limits = await approvalLimits(tx, workOrder.propertyId);
  const authorized = Boolean(current.rows[0]?.authorized);
  const manage = accessBasis(context, "work_order.manage", target) === "staff";
  const open = await openApproval(tx, workOrder.id);
  const ready = !authorized && !open && AUTHORIZABLE_STATUSES.includes(workOrder.status) && manage;
  return {
    authorized,
    total: priced.length > 0 ? priced.reduce((sum, entry) => sum + (entry.amount ?? 0), 0) : null,
    entries,
    open,
    limits,
    limit: limitFor(limits, workOrder.priority),
    quote: await selectedQuote(tx, context, workOrder.id),
    canAuthorize: ready && accessBasis(context, "work_order.authorize", target) === "staff",
    canRequest: ready && canRequestApprovals(context, workOrder.propertyId),
  };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

async function audit(tx: Transaction, context: AccessContext, action: string, resourceType: string, resourceId: string, details: Record<string, unknown>) {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType, resourceId, outcome: "success", details });
}

async function entry(
  tx: Transaction,
  context: AccessContext,
  approvalId: string,
  values: { action: ApprovalAction; approvedAmount?: number | null; conditions?: string | null; note?: string | null; authority?: Record<string, unknown> | null },
) {
  await tx.execute(sql`
    insert into finance.approval_decisions (organization_id, approval_request_id, action, approved_amount, conditions, note, actor_user_id, authority, created_at)
    values (${context.organization.id}::uuid, ${approvalId}::uuid, ${values.action},
      ${values.approvedAmount == null ? null : centsToDecimal(values.approvedAmount)}::numeric,
      ${values.conditions ?? null}, ${values.note ?? null}, ${context.userId}::uuid,
      ${values.authority ? JSON.stringify(values.authority) : null}::jsonb, clock_timestamp())`);
}

const optionalText = (max: number) => z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(max).optional());
const optionalDate = z.preprocess((value) => (value === "" || value == null ? undefined : value), z.iso.date().optional());

/** The amount for a request or authorization: the selected quote's total, or the amount entered for unpriced work. */
function amountFor(quote: SelectedQuote | null, entered: string | undefined): number {
  if (quote) {
    if (quote.expired) throw new AppError("conflict", "The selected quote has expired.");
    return quote.total;
  }
  const cents = parseCents(entered);
  if (cents === null) throw validationFailed("Enter amounts like 1250.00.", { field: "amount" });
  if (cents === 0) throw validationFailed("Enter the amount.", { field: "amount" });
  return cents;
}

async function lockUnauthorized(tx: Transaction, context: AccessContext, workOrderId: string, rowVersion: number): Promise<LockedWorkOrder> {
  const workOrder = await lockForManage(tx, context, workOrderId, rowVersion);
  if (!AUTHORIZABLE_STATUSES.includes(workOrder.status)) throw new AppError("conflict", "This work can't be authorized at this stage.");
  const current = await tx.execute<{ authorized: boolean }>(sql`select w.authorized_at is not null as authorized from maintenance.work_orders w where w.id = ${workOrder.id}::uuid`);
  if (current.rows[0]?.authorized) throw new AppError("conflict", "This work is already authorized.");
  if (await openApproval(tx, workOrder.id)) throw new AppError("conflict", "Waiting for approval.");
  return workOrder;
}

const authorizeInput = z.object({ workOrderId: z.uuid(), rowVersion: z.number().int().positive(), amount: z.string().max(20).optional(), note: optionalText(2000) });

/**
 * Authorizes the work within the delegated limit, or above it for emergency
 * work with the reason documented (the owner is told). Moves the work order to
 * Authorized.
 */
export async function authorizeWork(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = authorizeInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the amount and try again.");
  const input = parsed.data;
  const workOrder = await lockUnauthorized(tx, context, input.workOrderId, input.rowVersion);
  if (accessBasis(context, "work_order.authorize", property(workOrder.propertyId)) !== "staff") throw forbidden("You can't authorize work. Request approval.");
  const quote = await selectedQuote(tx, context, workOrder.id);
  const amount = amountFor(quote, input.amount);
  const limits = await approvalLimits(tx, workOrder.propertyId);
  const limit = limitFor(limits, workOrder.priority);
  let kind: AuthorizationKind = "delegated";
  if (limit !== null && amount > limit) {
    if (workOrder.priority !== "emergency") throw new AppError("conflict", "This is over the approval limit. Request approval.");
    if (!input.note) throw validationFailed("Give the emergency reason.", { field: "note" });
    kind = "emergency";
  }
  await recordWorkAuthorization(tx, context, {
    workOrderId: workOrder.id,
    kind,
    amount,
    quote,
    note: kind === "emergency" ? input.note : null,
    authority: authoritySnapshot(context, "work_order.authorize", workOrder.propertyId, {
      limit: limit === null ? null : centsToDecimal(limit),
      policyId: limits.policyId,
      priority: workOrder.priority,
    }),
  });
  await applyWorkOrderStatus(tx, context, workOrder, "authorized", kind === "delegated" ? (input.note ?? null) : null);
  if (kind === "emergency") await notifyOwnersOfEmergency(tx, context, workOrder.id, formatMoney(amount, quote?.currency ?? context.organization.currency));
}

async function workOrderFacts(tx: Transaction, workOrderId: string) {
  const result = await tx.execute<{ reference: string; title: string; priority: string }>(sql`
    select w.reference, w.title, w.priority from maintenance.work_orders w where w.id = ${workOrderId}::uuid`);
  return result.rows[0]!;
}

/** Owners hear about an emergency exception on the requests it answers (they can't open work orders). */
export async function notifyOwnersOfEmergency(tx: Transaction, context: AccessContext, workOrderId: string, amount: string) {
  for (const requestId of await linkedRequestIds(tx, workOrderId)) {
    await notifyAboutRequest(tx, context, { eventType: "work_order.emergency_authorized", requestId, owner: { title: "Emergency Work Authorized" }, extra: amount });
  }
}

const requestInput = z.object({
  workOrderId: z.uuid(),
  rowVersion: z.number().int().positive(),
  amount: z.string().max(20).optional(),
  note: optionalText(2000),
  dueOn: optionalDate,
});

/** Asks the owner to approve the work. The work order waits in Awaiting Authorization. */
export async function requestApproval(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  const parsed = requestInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "dueOn" ? "Enter a valid date." : "Check the details and try again.", { field });
  }
  const input = parsed.data;
  const workOrder = await lockUnauthorized(tx, context, input.workOrderId, input.rowVersion);
  if (!canRequestApprovals(context, workOrder.propertyId)) throw forbidden();
  const quote = await selectedQuote(tx, context, workOrder.id);
  const amount = amountFor(quote, input.amount);
  const limits = await approvalLimits(tx, workOrder.propertyId);
  const limit = limitFor(limits, workOrder.priority);
  if (workOrder.priority !== "emergency" && limits.quotesRequired > 1 && (limit === null || amount > limit)) {
    const priced = await tx.execute<{ count: number }>(sql`
      select count(*)::int as count from finance.quotes q
      where q.work_order_id = ${workOrder.id}::uuid and exists (select 1 from finance.quote_versions v where v.quote_id = q.id)`);
    if (Number(priced.rows[0]?.count ?? 0) < limits.quotesRequired) throw new AppError("conflict", `Get at least ${limits.quotesRequired} quotes first.`);
  }

  const created = await createApprovalRequest(tx, context, {
    workOrder,
    amount,
    currency: quote?.currency ?? context.organization.currency,
    quote,
    note: input.note ?? null,
    dueOn: input.dueOn ?? null,
    limit,
  });
  if (workOrder.status !== "awaiting_authorization") await applyWorkOrderStatus(tx, context, workOrder, "awaiting_authorization");
  return created;
}

/**
 * Opens an approval request for the base work (tied to the selected quote
 * version, if any) or for a change order, and asks the approvers. The caller
 * holds the work order lock and has checked that none is open.
 */
export async function createApprovalRequest(
  tx: Transaction,
  context: AccessContext,
  values: {
    workOrder: LockedWorkOrder;
    amount: number;
    currency: string;
    quote: SelectedQuote | null;
    changeOrder?: { id: string; number: number } | null;
    note: string | null;
    dueOn: string | null;
    limit: number | null;
  },
): Promise<{ id: string; reference: string }> {
  const { workOrder, amount, currency, quote } = values;
  const changeOrder = values.changeOrder ?? null;
  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'APR') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate an approval reference");
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.approval_requests (organization_id, reference, work_order_id, quote_id, quote_version_id, change_order_id, amount, currency,
      note, due_on, requested_by, created_by, updated_by)
    values (${context.organization.id}::uuid, ${reference}, ${workOrder.id}::uuid, ${quote?.quoteId ?? null}::uuid, ${quote?.versionId ?? null}::uuid,
      ${changeOrder?.id ?? null}::uuid, ${centsToDecimal(amount)}::numeric, ${currency}, ${values.note}, ${values.dueOn}::date,
      ${context.userId}::uuid, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await entry(tx, context, id, { action: "requested", note: values.note });
  const money = formatMoney(amount, currency);
  await workOrderEvent(tx, context, workOrder.id, { eventType: "approval_requested", toValue: `${reference} · ${money}`, body: values.note });
  await audit(tx, context, "approval.requested", "approval_request", id, {
    reference,
    workOrderId: workOrder.id,
    amount: centsToDecimal(amount),
    currency,
    quoteVersionId: quote?.versionId ?? null,
    changeOrderId: changeOrder?.id ?? null,
    limit: values.limit === null ? null : centsToDecimal(values.limit),
  });
  const facts = await workOrderFacts(tx, workOrder.id);
  await notifyAboutApproval(tx, context, {
    eventType: "approval.requested",
    approvalId: id,
    propertyId: workOrder.propertyId,
    detail: `${reference} · ${facts.title} · ${changeOrder ? `Change ${changeOrder.number} · ` : ""}${money}`,
    approvers: { title: workOrder.priority === "emergency" ? "Emergency Approval" : changeOrder ? "Change Approval" : "Approval Needed" },
  });
  return { id, reference };
}

/** Locks an approval request and its work order (work order first). */
async function lockApproval(tx: Transaction, context: AccessContext, approvalId: string, rowVersion: number) {
  if (!z.uuid().safeParse(approvalId).success) throw notFoundError();
  const owner = await tx.execute<{ work_order_id: string }>(sql`select a.work_order_id from finance.approval_requests a where a.id = ${approvalId}::uuid`);
  if (!owner.rows[0]) throw notFoundError();
  const locked = await tx.execute<{ id: string; property_id: string; status: WorkOrderStatus; priority: string; contractor_id: string | null; row_version: number; title: string }>(sql`
    select w.id, w.property_id, w.status, w.priority, w.contractor_id, w.row_version, w.title from maintenance.work_orders w where w.id = ${owner.rows[0].work_order_id}::uuid for update`);
  const row = locked.rows[0];
  if (!row || !canView(context, row.property_id)) throw notFoundError();
  const workOrder: LockedWorkOrder = {
    id: row.id,
    propertyId: row.property_id,
    status: row.status,
    priority: row.priority,
    contractorId: row.contractor_id,
    rowVersion: Number(row.row_version),
  };
  const result = await tx.execute<{
    id: string;
    reference: string;
    status: ApprovalStatus;
    amount: string;
    currency: string;
    quote_id: string | null;
    quote_version_id: string | null;
    change_order_id: string | null;
    row_version: number;
  }>(sql`
    select a.id, a.reference, a.status, a.amount::text as amount, a.currency, a.quote_id, a.quote_version_id, a.change_order_id, a.row_version
    from finance.approval_requests a where a.id = ${approvalId}::uuid for update`);
  const approval = result.rows[0];
  if (!approval) throw notFoundError();
  if (Number(approval.row_version) !== rowVersion) throw versionConflict();
  if (approval.status !== "pending" && approval.status !== "info_requested") throw new AppError("conflict", "This approval is closed.");
  return { workOrder, title: row.title, approval: { ...approval, amount: decimalToCents(approval.amount) } };
}

/** Settles the change order an approval request carried. */
async function closeChangeOrder(tx: Transaction, context: AccessContext, changeOrderId: string | null, status: "approved" | "declined" | "withdrawn") {
  if (!changeOrderId) return;
  await tx.execute(sql`
    update finance.change_orders set status = ${status}, decided_at = now(), updated_by = ${context.userId}::uuid
    where id = ${changeOrderId}::uuid and status = 'pending'`);
  await audit(tx, context, `change_order.${status}`, "change_order", changeOrderId, {});
}

const decideInput = z.object({
  approvalId: z.uuid(),
  rowVersion: z.number().int().positive(),
  decision: z.enum(["approved", "declined", "info_requested"]),
  maximum: z.string().max(20).optional(),
  conditions: optionalText(2000),
  note: optionalText(2000),
});

/** Approve (with a maximum and conditions), decline (with a reason) or ask a question. */
export async function decideApproval(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = decideInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the decision and try again.");
  const input = parsed.data;
  const { workOrder, title, approval } = await lockApproval(tx, context, input.approvalId, input.rowVersion);
  if (!canDecideApprovals(context, workOrder.propertyId)) throw forbidden();
  const authority = authoritySnapshot(context, "approval.decide", workOrder.propertyId, { amount: centsToDecimal(approval.amount) });
  const detail = (extra: string) => `${approval.reference} · ${title} · ${extra}`;

  if (input.decision === "approved") {
    const maximum = input.maximum ? parseCents(input.maximum) : approval.amount;
    if (maximum === null) throw validationFailed("Enter amounts like 1250.00.", { field: "maximum" });
    if (maximum < approval.amount) throw validationFailed("The maximum can't be less than the amount asked for.", { field: "maximum" });
    let quote: SelectedQuote | null = null;
    if (approval.quote_version_id) {
      quote = await selectedQuote(tx, context, workOrder.id);
      if (!quote || quote.versionId !== approval.quote_version_id) throw new AppError("conflict", "The quote changed. Ask for approval again.");
    }
    await entry(tx, context, approval.id, { action: "approved", approvedAmount: maximum, conditions: input.conditions ?? null, note: input.note ?? null, authority });
    await tx.execute(sql`
      update finance.approval_requests set status = 'approved', decided_at = now(), updated_by = ${context.userId}::uuid where id = ${approval.id}::uuid`);
    await recordWorkAuthorization(tx, context, {
      workOrderId: workOrder.id,
      kind: "approved",
      amount: maximum,
      quote,
      approvalRequestId: approval.id,
      changeOrderId: approval.change_order_id,
      conditions: input.conditions ?? null,
      authority,
    });
    await closeChangeOrder(tx, context, approval.change_order_id, "approved");
    const money = formatMoney(maximum, approval.currency);
    await workOrderEvent(tx, context, workOrder.id, { eventType: "approval_approved", toValue: `${approval.reference} · ${money}`, body: input.conditions ?? null });
    await audit(tx, context, "approval.approved", "approval_request", approval.id, { maximum: centsToDecimal(maximum), conditions: input.conditions ?? null, authority });
    if (!approval.change_order_id && AUTHORIZABLE_STATUSES.includes(workOrder.status)) await applyWorkOrderStatus(tx, context, workOrder, "authorized");
    await notifyAboutApproval(tx, context, { eventType: "approval.approved", approvalId: approval.id, propertyId: workOrder.propertyId, detail: detail(money), staff: { title: "Work Approved" } });
    return;
  }

  if (!input.note) throw validationFailed(input.decision === "declined" ? "Give the reason." : "Enter your question.", { field: "note" });
  if (input.decision === "declined") {
    await entry(tx, context, approval.id, { action: "declined", note: input.note, authority });
    await tx.execute(sql`
      update finance.approval_requests set status = 'declined', decided_at = now(), updated_by = ${context.userId}::uuid where id = ${approval.id}::uuid`);
    if (approval.quote_id) {
      await tx.execute(sql`
        update finance.quotes set status = 'declined', selected_version_id = null, decision_note = ${`Approval declined: ${input.note}`.slice(0, 2000)},
          decided_at = now(), decided_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
        where id = ${approval.quote_id}::uuid and status = 'selected'`);
      await notifyQuoteContractor(tx, context, { eventType: "quote.declined", quoteId: approval.quote_id, title: "Quote Declined" });
    }
    await closeChangeOrder(tx, context, approval.change_order_id, "declined");
    await workOrderEvent(tx, context, workOrder.id, { eventType: "approval_declined", toValue: approval.reference, body: input.note });
    await audit(tx, context, "approval.declined", "approval_request", approval.id, { reason: input.note, authority });
    if (!approval.change_order_id && workOrder.status === "awaiting_authorization") await applyWorkOrderStatus(tx, context, workOrder, "awaiting_quote");
    await notifyAboutApproval(tx, context, {
      eventType: "approval.declined",
      approvalId: approval.id,
      propertyId: workOrder.propertyId,
      detail: detail(formatMoney(approval.amount, approval.currency)),
      staff: { title: "Approval Declined" },
    });
    return;
  }

  await entry(tx, context, approval.id, { action: "info_requested", note: input.note, authority });
  await tx.execute(sql`update finance.approval_requests set status = 'info_requested', updated_by = ${context.userId}::uuid where id = ${approval.id}::uuid`);
  await workOrderEvent(tx, context, workOrder.id, { eventType: "approval_info_requested", toValue: approval.reference, body: input.note });
  await audit(tx, context, "approval.info_requested", "approval_request", approval.id, {});
  await notifyAboutApproval(tx, context, {
    eventType: "approval.info_requested",
    approvalId: approval.id,
    propertyId: workOrder.propertyId,
    detail: detail(formatMoney(approval.amount, approval.currency)),
    staff: { title: "Question on Approval" },
  });
}

const respondInput = z.object({ approvalId: z.uuid(), rowVersion: z.number().int().positive(), note: optionalText(2000) });

/** Answers the approver's question; the request goes back to Pending. */
export async function respondToApproval(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = respondInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the answer and try again.");
  const input = parsed.data;
  const { workOrder, title, approval } = await lockApproval(tx, context, input.approvalId, input.rowVersion);
  if (!canRequestApprovals(context, workOrder.propertyId)) throw forbidden();
  if (approval.status !== "info_requested") throw new AppError("conflict", "There's no question to answer.");
  if (!input.note) throw validationFailed("Enter your answer.", { field: "note" });
  await entry(tx, context, approval.id, { action: "responded", note: input.note });
  await tx.execute(sql`update finance.approval_requests set status = 'pending', updated_by = ${context.userId}::uuid where id = ${approval.id}::uuid`);
  await audit(tx, context, "approval.responded", "approval_request", approval.id, {});
  await notifyAboutApproval(tx, context, {
    eventType: "approval.responded",
    approvalId: approval.id,
    propertyId: workOrder.propertyId,
    detail: `${approval.reference} · ${title} · ${formatMoney(approval.amount, approval.currency)}`,
    approvers: { title: "Question Answered" },
  });
}

const withdrawInput = z.object({ approvalId: z.uuid(), rowVersion: z.number().int().positive(), note: optionalText(2000) });

/** Withdraws an open request (e.g. to choose another quote). */
export async function withdrawApproval(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = withdrawInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the request and try again.");
  const input = parsed.data;
  const { workOrder, title, approval } = await lockApproval(tx, context, input.approvalId, input.rowVersion);
  if (!canRequestApprovals(context, workOrder.propertyId)) throw forbidden();
  await entry(tx, context, approval.id, { action: "withdrawn", note: input.note ?? null });
  await tx.execute(sql`
    update finance.approval_requests set status = 'withdrawn', decided_at = now(), updated_by = ${context.userId}::uuid where id = ${approval.id}::uuid`);
  await closeChangeOrder(tx, context, approval.change_order_id, "withdrawn");
  await workOrderEvent(tx, context, workOrder.id, { eventType: "approval_withdrawn", toValue: approval.reference, body: input.note ?? null });
  await audit(tx, context, "approval.withdrawn", "approval_request", approval.id, {});
  await notifyAboutApproval(tx, context, {
    eventType: "approval.withdrawn",
    approvalId: approval.id,
    propertyId: workOrder.propertyId,
    detail: `${approval.reference} · ${title}`,
    approvers: { title: "Approval Withdrawn" },
  });
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export function canManageLimits(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "approval.policy.manage", property(propertyId));
  return basis === "staff" || basis === "owner";
}

/** A property's limits, for the people who may see or set them. */
export async function propertyLimits(tx: Transaction, context: AccessContext, propertyId: string): Promise<(ApprovalLimits & { canManage: boolean }) | null> {
  if (!canView(context, propertyId) && !canManageLimits(context, propertyId)) return null;
  return { ...(await approvalLimits(tx, propertyId)), canManage: canManageLimits(context, propertyId) };
}

const limitsInput = z.object({
  propertyId: z.uuid(),
  delegatedLimit: z.string().max(20).optional(),
  emergencyLimit: z.string().max(20).optional(),
  quotesRequired: z.coerce.number().int().min(1).max(5),
  rowVersion: z.number().int().positive().nullable(),
});

/** Sets a property's approval limits (blank means no limit). */
export async function saveLimits(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = limitsInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "quotesRequired" ? "Choose 1 to 5 quotes." : "Check the limits and try again.", { field });
  }
  const input = parsed.data;
  if (!canManageLimits(context, input.propertyId)) {
    if (!canView(context, input.propertyId) && accessBasis(context, "property.view", property(input.propertyId)) === null) throw notFoundError();
    throw forbidden();
  }
  const limit = (value: string | undefined, field: string) => {
    if (!value?.trim()) return null;
    const cents = parseCents(value);
    if (cents === null) throw validationFailed("Enter amounts like 1250.00.", { field });
    return cents;
  };
  const delegated = limit(input.delegatedLimit, "delegatedLimit");
  const emergency = limit(input.emergencyLimit, "emergencyLimit");
  const before = await tx.execute<{ id: string; row_version: number; delegated_limit: string | null; emergency_limit: string | null; quotes_required: number }>(sql`
    select p.id, p.row_version, p.delegated_limit::text as delegated_limit, p.emergency_limit::text as emergency_limit, p.quotes_required
    from finance.approval_policies p where p.property_id = ${input.propertyId}::uuid for update`);
  const existing = before.rows[0];
  const values = {
    delegatedLimit: delegated === null ? null : centsToDecimal(delegated),
    emergencyLimit: emergency === null ? null : centsToDecimal(emergency),
    quotesRequired: input.quotesRequired,
  };
  if (existing) {
    if (input.rowVersion !== Number(existing.row_version)) throw new AppError("version_conflict", "These limits changed. Refresh the page.");
    await tx.execute(sql`
      update finance.approval_policies set delegated_limit = ${values.delegatedLimit}::numeric, emergency_limit = ${values.emergencyLimit}::numeric,
        quotes_required = ${values.quotesRequired}, updated_by = ${context.userId}::uuid
      where id = ${existing.id}::uuid`);
  } else {
    if (input.rowVersion !== null) throw new AppError("version_conflict", "These limits changed. Refresh the page.");
    await tx.execute(sql`
      insert into finance.approval_policies (organization_id, property_id, delegated_limit, emergency_limit, quotes_required, created_by, updated_by)
      values (${context.organization.id}::uuid, ${input.propertyId}::uuid, ${values.delegatedLimit}::numeric, ${values.emergencyLimit}::numeric,
        ${values.quotesRequired}, ${context.userId}::uuid, ${context.userId}::uuid)`);
  }
  await audit(tx, context, "approval_policy.saved", "property", input.propertyId, {
    before: existing ? { delegatedLimit: existing.delegated_limit, emergencyLimit: existing.emergency_limit, quotesRequired: Number(existing.quotes_required) } : null,
    after: values,
    authority: authoritySnapshot(context, "approval.policy.manage", input.propertyId),
  });
}
