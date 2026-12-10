"use server";

import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError, notFoundError } from "@/server/http/errors";
import { sendEmail } from "@/modules/email/outgoing";
import { checkEmailInput, logWorkOrderEmail, workOrderEmailDraft } from "@/modules/maintenance/work-order-email";

export interface WorkOrderEmailState {
  error?: string;
  values?: { subject: string; text: string };
}

function field(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}

/**
 * Emails the work order's contractor from the person's own Gmail, then logs
 * it. The recipient is looked up again here, never taken from the form.
 */
export async function emailContractorAction(_previous: WorkOrderEmailState, formData: FormData): Promise<WorkOrderEmailState> {
  const values = { subject: field(formData, "subject", 201).trim(), text: field(formData, "text", 10_001) };
  const slug = field(formData, "orgSlug", 63).trim();
  const workOrderId = field(formData, "workOrderId", 64).trim();
  try {
    const { context } = await requirePortal(slug, "manager");
    const input = checkEmailInput(values);
    const draft = await inWorkspace(context, (tx) => workOrderEmailDraft(tx, context, workOrderId));
    if (!draft) throw notFoundError();
    const sent = await sendEmail(context.userId, { to: draft.to, toName: draft.toName, subject: input.subject, text: input.text });
    if (!sent.ok) return { error: sent.error, values };
    await inWorkspace(context, (tx) => logWorkOrderEmail(tx, context, draft, input));
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values };
    throw error;
  }
  redirect(`${portalBase(slug, "manager")}/work-orders/${workOrderId}`);
}
