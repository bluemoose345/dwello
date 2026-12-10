import { sql } from "drizzle-orm";
import { recordAudit } from "@/server/audit/record";
import type { PermissionCode } from "@/server/authz/catalog";
import { accessBasis, type AccessBasis, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden } from "@/server/http/errors";
import { centsToDecimal, decimalToCents, formatMoney } from "@/modules/finance/money";
import { notifyQuoteContractor } from "@/modules/notifications/service";

/**
 * Delegated authority (spec 6). Each property may carry approval limits; work
 * at or under the limit may be authorized by staff holding
 * work_order.authorize, work over it needs an approval decision (or, for
 * emergency work, a documented exception). Every authorization is written to
 * the insert-only finance.work_authorizations ledger with a snapshot of the
 * authority it relied on.
 *
 * This module uses SQL only (no maintenance imports) so the work order service
 * can call it without an import cycle.
 */

export type AuthorizationKind = "delegated" | "approved" | "emergency";

export interface ApprovalLimits {
  policyId: string | null;
  /** Cents; null means no limit. */
  delegatedLimit: number | null;
  emergencyLimit: number | null;
  quotesRequired: number;
  rowVersion: number | null;
}

export const NO_LIMITS: ApprovalLimits = { policyId: null, delegatedLimit: null, emergencyLimit: null, quotesRequired: 1, rowVersion: null };

export async function approvalLimits(tx: Transaction, propertyId: string): Promise<ApprovalLimits> {
  const result = await tx.execute<{ id: string; delegated_limit: string | null; emergency_limit: string | null; quotes_required: number; row_version: number }>(sql`
    select p.id, p.delegated_limit::text as delegated_limit, p.emergency_limit::text as emergency_limit, p.quotes_required, p.row_version
    from finance.approval_policies p where p.property_id = ${propertyId}::uuid`);
  const row = result.rows[0];
  if (!row) return NO_LIMITS;
  return {
    policyId: row.id,
    delegatedLimit: row.delegated_limit === null ? null : decimalToCents(row.delegated_limit),
    emergencyLimit: row.emergency_limit === null ? null : decimalToCents(row.emergency_limit),
    quotesRequired: Number(row.quotes_required),
    rowVersion: Number(row.row_version),
  };
}

/** The limit that applies to a job of this priority (null: none). */
export function limitFor(limits: ApprovalLimits, priority: string): number | null {
  return priority === "emergency" ? limits.emergencyLimit : limits.delegatedLimit;
}

export interface SelectedQuote {
  quoteId: string;
  versionId: string;
  reference: string;
  version: number;
  contractorId: string;
  contractorName: string;
  total: number;
  currency: string;
  /** Past its Valid Until date in the organization's time zone. */
  expired: boolean;
}

/** The work order's selected quote and the exact version chosen. */
export async function selectedQuote(tx: Transaction, context: AccessContext, workOrderId: string): Promise<SelectedQuote | null> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: context.organization.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const result = await tx.execute<{
    quote_id: string;
    version_id: string;
    reference: string;
    version: number;
    contractor_id: string;
    contractor_name: string;
    total: string;
    currency: string;
    expired: boolean;
  }>(sql`
    select q.id as quote_id, v.id as version_id, q.reference, v.version, q.contractor_id, c.name as contractor_name, v.total::text as total, v.currency,
      coalesce(v.valid_until < ${today}::date, false) as expired
    from finance.quotes q
    join finance.quote_versions v on v.id = q.selected_version_id
    join contractors.contractors c on c.id = q.contractor_id
    where q.work_order_id = ${workOrderId}::uuid and q.status = 'selected'`);
  const row = result.rows[0];
  if (!row) return null;
  return {
    quoteId: row.quote_id,
    versionId: row.version_id,
    reference: row.reference,
    version: Number(row.version),
    contractorId: row.contractor_id,
    contractorName: row.contractor_name,
    total: decimalToCents(row.total),
    currency: row.currency,
    expired: row.expired,
  };
}

/** The work order's open (pending or questioned) approval request, if any. */
export async function openApproval(tx: Transaction, workOrderId: string): Promise<{ id: string; reference: string; status: string } | null> {
  const result = await tx.execute<{ id: string; reference: string; status: string }>(sql`
    select a.id, a.reference, a.status from finance.approval_requests a
    where a.work_order_id = ${workOrderId}::uuid and a.status in ('pending', 'info_requested')`);
  return result.rows[0] ?? null;
}

/** What the decision relied on, kept with it: basis, roles and the limit in force. */
/** Authorized so far: approved base plus approved changes (cents; null when nothing priced). */
export async function authorizedTotal(tx: Transaction, workOrderId: string): Promise<number | null> {
  const result = await tx.execute<{ total: string | null }>(sql`
    select sum(a.amount)::text as total from finance.work_authorizations a where a.work_order_id = ${workOrderId}::uuid`);
  const total = result.rows[0]?.total;
  return total == null ? null : decimalToCents(total);
}

/**
 * Closes the work order's open approval request when the work is cancelled,
 * with any change order it carries. The history keeps why.
 */
export async function withdrawOpenApproval(tx: Transaction, context: AccessContext, workOrderId: string, note: string): Promise<void> {
  const open = await tx.execute<{ id: string; change_order_id: string | null }>(sql`
    select a.id, a.change_order_id from finance.approval_requests a
    where a.work_order_id = ${workOrderId}::uuid and a.status in ('pending', 'info_requested') for update`);
  for (const row of open.rows) {
    await tx.execute(sql`
      insert into finance.approval_decisions (organization_id, approval_request_id, action, note, actor_user_id, created_at)
      values (${context.organization.id}::uuid, ${row.id}::uuid, 'withdrawn', ${note}, ${context.userId}::uuid, clock_timestamp())`);
    await tx.execute(sql`
      update finance.approval_requests set status = 'withdrawn', decided_at = now(), updated_by = ${context.userId}::uuid where id = ${row.id}::uuid`);
    if (row.change_order_id) {
      await tx.execute(sql`
        update finance.change_orders set status = 'withdrawn', decided_at = now(), updated_by = ${context.userId}::uuid
        where id = ${row.change_order_id}::uuid and status = 'pending'`);
    }
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "approval.withdrawn",
      resourceType: "approval_request",
      resourceId: row.id,
      outcome: "success",
      details: { reason: note },
    });
  }
}

export function authoritySnapshot(context: AccessContext, permission: PermissionCode, propertyId: string, extra: Record<string, unknown> = {}) {
  const basis: AccessBasis | null = accessBasis(context, permission, { kind: "property", propertyId });
  const roles = [...new Set(context.grants.filter((grant) => grant.permissions.has(permission)).map((grant) => grant.roleKey))].sort();
  return { permission, basis, roles, membershipId: context.membershipId, ...extra };
}

/**
 * Writes one authorization to the ledger, stamps the work order's first
 * authorization and declines the other open quotes when a quote was chosen.
 */
export async function recordWorkAuthorization(
  tx: Transaction,
  context: AccessContext,
  values: {
    workOrderId: string;
    kind: AuthorizationKind;
    amount: number | null;
    quote: SelectedQuote | null;
    approvalRequestId?: string | null;
    changeOrderId?: string | null;
    conditions?: string | null;
    note?: string | null;
    authority: Record<string, unknown>;
  },
): Promise<void> {
  const currency = values.quote?.currency ?? context.organization.currency;
  await tx.execute(sql`
    insert into finance.work_authorizations (organization_id, work_order_id, kind, amount, currency, quote_id, quote_version_id,
      approval_request_id, change_order_id, conditions, note, authorized_by, authority)
    values (${context.organization.id}::uuid, ${values.workOrderId}::uuid, ${values.kind},
      ${values.amount === null ? null : centsToDecimal(values.amount)}::numeric, ${currency},
      ${values.quote?.quoteId ?? null}::uuid, ${values.quote?.versionId ?? null}::uuid, ${values.approvalRequestId ?? null}::uuid,
      ${values.changeOrderId ?? null}::uuid, ${values.conditions ?? null}, ${values.note ?? null}, ${context.userId}::uuid,
      ${JSON.stringify(values.authority)}::jsonb)`);
  await tx.execute(sql`
    update maintenance.work_orders set authorized_at = now(), authorized_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${values.workOrderId}::uuid and authorized_at is null`);
  if (values.quote) {
    const declined = await tx.execute<{ id: string }>(sql`
      update finance.quotes set status = 'declined', decision_note = 'Another quote selected.', decided_at = now(),
        decided_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
      where work_order_id = ${values.workOrderId}::uuid and status in ('requested', 'received')
      returning id`);
    for (const row of declined.rows) {
      await recordAudit(tx, {
        organizationId: context.organization.id,
        actorUserId: context.userId,
        action: "quote.declined",
        resourceType: "quote",
        resourceId: row.id,
        outcome: "success",
        details: { reason: "another_authorized", selected: values.quote.quoteId },
      });
      await notifyQuoteContractor(tx, context, { eventType: "quote.declined", quoteId: row.id, title: "Quote Declined" });
    }
  }
  if (values.kind !== "approved") {
    await tx.execute(sql`
      insert into maintenance.work_order_events (organization_id, work_order_id, event_type, to_value, body, actor_user_id, created_at)
      values (${context.organization.id}::uuid, ${values.workOrderId}::uuid, 'authorized',
        ${values.amount === null ? null : formatMoney(values.amount, currency)}, ${values.note ?? null}, ${context.userId}::uuid, clock_timestamp())`);
  }
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "work_order.authorized",
    resourceType: "work_order",
    resourceId: values.workOrderId,
    outcome: "success",
    details: {
      kind: values.kind,
      amount: values.amount === null ? null : centsToDecimal(values.amount),
      currency,
      quoteVersionId: values.quote?.versionId ?? null,
      approvalRequestId: values.approvalRequestId ?? null,
      changeOrderId: values.changeOrderId ?? null,
    },
  });
}

/**
 * Called whenever a job moves to Authorized or Assigned. Work already
 * authorized passes. Otherwise the caller must hold work_order.authorize for
 * the property and the amount (the selected quote's total, or none for
 * unpriced work) must be within the limit; the authorization is then recorded
 * as delegated.
 */
export async function ensureAuthorized(
  tx: Transaction,
  context: AccessContext,
  workOrder: { id: string; propertyId: string; priority: string },
  options: { contractorId?: string | null } = {},
): Promise<void> {
  const current = await tx.execute<{ authorized_at: string | Date | null }>(sql`select w.authorized_at from maintenance.work_orders w where w.id = ${workOrder.id}::uuid`);
  if (current.rows[0]?.authorized_at) return;
  if (await openApproval(tx, workOrder.id)) throw new AppError("conflict", "Waiting for approval.");
  const quote = await selectedQuote(tx, context, workOrder.id);
  if (quote?.expired) throw new AppError("conflict", "The selected quote has expired.");
  if (quote && options.contractorId && options.contractorId !== quote.contractorId) {
    throw new AppError("conflict", `Assign ${quote.contractorName}, whose quote was selected.`);
  }
  if (accessBasis(context, "work_order.authorize", { kind: "property", propertyId: workOrder.propertyId }) !== "staff") {
    throw forbidden("This work needs authorization first.");
  }
  const limits = await approvalLimits(tx, workOrder.propertyId);
  const limit = limitFor(limits, workOrder.priority);
  const amount = quote?.total ?? null;
  if (limit !== null && amount === null) throw new AppError("conflict", "Authorize an amount first.");
  if (limit !== null && amount !== null && amount > limit) throw new AppError("conflict", "This is over the approval limit. Request approval.");
  await recordWorkAuthorization(tx, context, {
    workOrderId: workOrder.id,
    kind: "delegated",
    amount,
    quote,
    authority: authoritySnapshot(context, "work_order.authorize", workOrder.propertyId, {
      limit: limit === null ? null : centsToDecimal(limit),
      policyId: limits.policyId,
      priority: workOrder.priority,
    }),
  });
}
