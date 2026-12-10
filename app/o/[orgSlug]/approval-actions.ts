"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError } from "@/server/http/errors";
import { authorizeWork, decideApproval, requestApproval, respondToApproval, saveLimits, withdrawApproval } from "@/modules/finance/approvals";
import { addChangeOrder } from "@/modules/finance/change-orders";

export interface ApprovalActionState {
  error?: string;
  values?: Record<string, string>;
  /** Bumped on each successful save so forms can reset. */
  saved?: number;
}

function text(formData: FormData, name: string, max = 2000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Runs a change in the caller's workspace. Approvals are decided and limits
 * set in the manager or landlord portal; work is authorized only by staff.
 */
async function run(
  formData: FormData,
  options: { landlord: boolean; values?: Record<string, string> },
  change: (tx: Transaction, context: AccessContext) => Promise<unknown>,
): Promise<ApprovalActionState> {
  try {
    const slug = text(formData, "orgSlug", 63);
    const portal = options.landlord && text(formData, "portal", 20) === "landlord" ? "landlord" : "manager";
    const { context } = await requirePortal(slug, portal);
    await inWorkspace(context, (tx) => change(tx, context));
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values: options.values };
    throw error;
  }
  refresh();
  return { saved: Date.now() };
}

const version = (formData: FormData) => Number(text(formData, "rowVersion", 12));

export async function authorizeWorkAction(_previous: ApprovalActionState, formData: FormData): Promise<ApprovalActionState> {
  const values = { amount: text(formData, "amount", 20), note: text(formData, "note") };
  const workOrderId = text(formData, "workOrderId", 64);
  if (formData.get("intent") === "request") {
    return run(formData, { landlord: false, values }, (tx, context) => requestApproval(tx, context, { workOrderId, rowVersion: version(formData), ...values }));
  }
  return run(formData, { landlord: false, values }, (tx, context) => authorizeWork(tx, context, { workOrderId, rowVersion: version(formData), ...values }));
}

export async function decideApprovalAction(_previous: ApprovalActionState, formData: FormData): Promise<ApprovalActionState> {
  const values = { maximum: text(formData, "maximum", 20), conditions: text(formData, "conditions"), note: text(formData, "note") };
  const decision = text(formData, "decision", 20);
  return run(formData, { landlord: true, values }, (tx, context) =>
    decideApproval(tx, context, { approvalId: text(formData, "approvalId", 64), rowVersion: version(formData), decision, ...values }),
  );
}

export async function respondApprovalAction(_previous: ApprovalActionState, formData: FormData): Promise<ApprovalActionState> {
  const values = { note: text(formData, "note") };
  return run(formData, { landlord: false, values }, (tx, context) =>
    respondToApproval(tx, context, { approvalId: text(formData, "approvalId", 64), rowVersion: version(formData), note: values.note }),
  );
}

export async function withdrawApprovalAction(_previous: ApprovalActionState, formData: FormData): Promise<ApprovalActionState> {
  return run(formData, { landlord: false }, (tx, context) => withdrawApproval(tx, context, { approvalId: text(formData, "approvalId", 64), rowVersion: version(formData) }));
}

export async function saveLimitsAction(_previous: ApprovalActionState, formData: FormData): Promise<ApprovalActionState> {
  const values = { delegatedLimit: text(formData, "delegatedLimit", 20), emergencyLimit: text(formData, "emergencyLimit", 20), quotesRequired: text(formData, "quotesRequired", 2) };
  const rowVersion = text(formData, "rowVersion", 12);
  return run(formData, { landlord: true, values }, (tx, context) =>
    saveLimits(tx, context, { propertyId: text(formData, "propertyId", 64), ...values, rowVersion: rowVersion ? Number(rowVersion) : null }),
  );
}

export async function addChangeOrderAction(_previous: ApprovalActionState, formData: FormData): Promise<ApprovalActionState> {
  const values = { scope: text(formData, "scope", 4000), amount: text(formData, "amount", 20), note: text(formData, "note") };
  const intent = formData.get("intent") === "request" ? "request" : "authorize";
  return run(formData, { landlord: false, values }, (tx, context) =>
    addChangeOrder(tx, context, { workOrderId: text(formData, "workOrderId", 64), rowVersion: version(formData), intent, ...values }),
  );
}
