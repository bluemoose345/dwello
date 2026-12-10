import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, validationFailed } from "@/server/http/errors";
import type { CHANGE_ORDER_STATUSES } from "@/modules/finance/schema";
import { centsToDecimal, decimalToCents, formatMoney, parseCents } from "@/modules/finance/money";
import { approvalLimits, authoritySnapshot, authorizedTotal, limitFor, openApproval, recordWorkAuthorization } from "@/modules/finance/authority";
import { createApprovalRequest, notifyOwnersOfEmergency } from "@/modules/finance/approvals";
import { lockForManage, workOrderEvent, type WorkOrderStatus } from "@/modules/maintenance/work-orders";

/**
 * Change orders (spec 6): additional scope on work that is already
 * authorized. Staff with work_order.authorize approve a change themselves
 * when the new authorized total stays within the property's limit (or, for
 * emergency work, document the exception); otherwise the change goes to the
 * approvers as an approval request. Authorized = approved base + approved
 * changes, so every approved change adds a row to the ledger.
 */

export type ChangeOrderStatus = (typeof CHANGE_ORDER_STATUSES)[number];

/** Work order statuses in which changes can be added. */
export const CHANGEABLE_STATUSES: readonly WorkOrderStatus[] = ["authorized", "assigned", "scheduled", "in_progress", "on_hold", "reopened"];

export interface ChangeOrderView {
  id: string;
  number: number;
  scope: string;
  amount: number;
  currency: string;
  status: ChangeOrderStatus;
  requestedAt: Date;
  requestedByName: string | null;
  approvalId: string | null;
  approvalReference: string | null;
}

export interface WorkOrderChanges {
  items: ChangeOrderView[];
  canAuthorize: boolean;
  canRequest: boolean;
}

const property = (propertyId: string) => ({ kind: "property" as const, propertyId });

/** A work order's change orders, for staff who may see approvals. */
export async function workOrderChanges(
  tx: Transaction,
  context: AccessContext,
  workOrder: { id: string; propertyId: string; status: WorkOrderStatus; authorizedAt: Date | null },
): Promise<WorkOrderChanges | null> {
  const target = property(workOrder.propertyId);
  if (accessBasis(context, "approval.view", target) !== "staff") return null;
  const result = await tx.execute<{
    id: string;
    number: number;
    scope: string;
    amount: string;
    currency: string;
    status: ChangeOrderStatus;
    requested_at: string | Date;
    requested_by_name: string | null;
    approval_id: string | null;
    approval_reference: string | null;
  }>(sql`
    select co.id, co.number, co.scope, co.amount::text as amount, co.currency, co.status, co.requested_at,
      (select up.display_name from identity.user_profiles up where up.user_id = co.requested_by) as requested_by_name,
      a.id as approval_id, a.reference as approval_reference
    from finance.change_orders co
    left join finance.approval_requests a on a.change_order_id = co.id
    where co.work_order_id = ${workOrder.id}::uuid
    order by co.number`);
  const ready =
    workOrder.authorizedAt !== null &&
    CHANGEABLE_STATUSES.includes(workOrder.status) &&
    accessBasis(context, "work_order.manage", target) === "staff" &&
    !(await openApproval(tx, workOrder.id));
  return {
    items: result.rows.map((row) => ({
      id: row.id,
      number: Number(row.number),
      scope: row.scope,
      amount: decimalToCents(row.amount),
      currency: row.currency,
      status: row.status,
      requestedAt: new Date(row.requested_at),
      requestedByName: row.requested_by_name,
      approvalId: row.approval_id,
      approvalReference: row.approval_reference,
    })),
    canAuthorize: ready && accessBasis(context, "work_order.authorize", target) === "staff",
    canRequest: ready && accessBasis(context, "approval.request", target) === "staff",
  };
}

const optionalText = (max: number) => z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(max).optional());

const addInput = z.object({
  workOrderId: z.uuid(),
  rowVersion: z.number().int().positive(),
  intent: z.enum(["authorize", "request"]),
  scope: z.string().trim().min(1).max(4000),
  amount: z.string().max(20),
  note: optionalText(2000),
});

/**
 * Adds a change to authorized work: approved at once within the limit (or as
 * a documented emergency exception), or sent for approval.
 */
export async function addChangeOrder(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; number: number; approvalId: string | null }> {
  const parsed = addInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "scope") throw validationFailed("Describe the change.", { field });
    throw validationFailed("Check the change and try again.", { field });
  }
  const input = parsed.data;
  const amount = parseCents(input.amount);
  if (amount === null) throw validationFailed("Enter amounts like 1250.00.", { field: "amount" });
  if (amount === 0) throw validationFailed("Enter the amount.", { field: "amount" });

  const workOrder = await lockForManage(tx, context, input.workOrderId, input.rowVersion);
  const target = property(workOrder.propertyId);
  const current = await tx.execute<{ authorized: boolean }>(sql`select w.authorized_at is not null as authorized from maintenance.work_orders w where w.id = ${workOrder.id}::uuid`);
  if (!current.rows[0]?.authorized || !CHANGEABLE_STATUSES.includes(workOrder.status)) throw new AppError("conflict", "Changes can't be added at this stage.");
  if (await openApproval(tx, workOrder.id)) throw new AppError("conflict", "Waiting for approval.");

  const limits = await approvalLimits(tx, workOrder.propertyId);
  const limit = limitFor(limits, workOrder.priority);
  const before = (await authorizedTotal(tx, workOrder.id)) ?? 0;
  const total = before + amount;
  const currency = context.organization.currency;

  let kind: "delegated" | "emergency" | null = null;
  if (input.intent === "authorize") {
    if (accessBasis(context, "work_order.authorize", target) !== "staff") throw forbidden("You can't authorize work. Request approval.");
    kind = "delegated";
    if (limit !== null && total > limit) {
      if (workOrder.priority !== "emergency") throw new AppError("conflict", "This is over the approval limit. Request approval.");
      if (!input.note) throw validationFailed("Give the emergency reason.", { field: "note" });
      kind = "emergency";
    }
  } else if (accessBasis(context, "approval.request", target) !== "staff") {
    throw forbidden();
  }

  const next = await tx.execute<{ number: number }>(sql`
    select coalesce(max(co.number), 0) + 1 as number from finance.change_orders co where co.work_order_id = ${workOrder.id}::uuid`);
  const number = Number(next.rows[0]?.number ?? 1);
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.change_orders (organization_id, work_order_id, number, scope, amount, currency, status, requested_by, decided_at, created_by, updated_by)
    values (${context.organization.id}::uuid, ${workOrder.id}::uuid, ${number}, ${input.scope}, ${centsToDecimal(amount)}::numeric, ${currency},
      ${kind ? "approved" : "pending"}, ${context.userId}::uuid, ${kind ? sql`now()` : sql`null`}, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  const money = formatMoney(amount, currency);
  await workOrderEvent(tx, context, workOrder.id, { eventType: "change_order_added", toValue: `Change ${number} · ${money}`, body: input.scope });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "change_order.added",
    resourceType: "change_order",
    resourceId: id,
    outcome: "success",
    details: { workOrderId: workOrder.id, number, amount: centsToDecimal(amount), currency, authorizedBefore: centsToDecimal(before), route: kind ?? "approval" },
  });

  if (kind) {
    await recordWorkAuthorization(tx, context, {
      workOrderId: workOrder.id,
      kind,
      amount,
      quote: null,
      changeOrderId: id,
      note: kind === "emergency" ? input.note : null,
      authority: authoritySnapshot(context, "work_order.authorize", workOrder.propertyId, {
        limit: limit === null ? null : centsToDecimal(limit),
        policyId: limits.policyId,
        priority: workOrder.priority,
        authorizedBefore: centsToDecimal(before),
        authorizedAfter: centsToDecimal(total),
      }),
    });
    if (kind === "emergency") await notifyOwnersOfEmergency(tx, context, workOrder.id, `Change ${number} · ${money}`);
    return { id, number, approvalId: null };
  }

  const approval = await createApprovalRequest(tx, context, {
    workOrder,
    amount,
    currency,
    quote: null,
    changeOrder: { id, number },
    note: input.note ?? null,
    dueOn: null,
    limit,
  });
  return { id, number, approvalId: approval.id };
}
