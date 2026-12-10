import { sql } from "drizzle-orm";
import { accessBasis, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { validationFailed } from "@/server/http/errors";
import { getWorkOrder } from "@/modules/maintenance/work-orders";
import { logContact } from "@/modules/messaging/contact-log";

/**
 * Emailing the assigned contractor about a work order, from the person's own
 * Gmail (spec 10). Staff who may message about the property only; the
 * recipient is always the contractor's address on file. Each email sent is
 * added to the contact log.
 */

export interface WorkOrderEmailDraft {
  workOrderId: string;
  reference: string;
  title: string;
  to: string;
  toName: string;
  subject: string;
  text: string;
}

const MAX_SUBJECT = 200;
const MAX_TEXT = 10_000;

/** The contractor to write to and a starting message, or null when the caller can't email about this work order. */
export async function workOrderEmailDraft(tx: Transaction, context: AccessContext, workOrderId: string): Promise<WorkOrderEmailDraft | null> {
  const workOrder = await getWorkOrder(tx, context, workOrderId);
  if (!workOrder || !workOrder.contractorId || !workOrder.contractorEmail) return null;
  if (accessBasis(context, "message.send", { kind: "property", propertyId: workOrder.propertyId }) !== "staff") return null;

  const place = await tx.execute<{ address_line1: string; address_line2: string | null; city: string; region: string | null; postal_code: string | null }>(sql`
    select address_line1, address_line2, city, region, postal_code from portfolio.properties where id = ${workOrder.propertyId}::uuid`);
  const sender = await tx.execute<{ display_name: string | null }>(sql`select display_name from identity.user_profiles where user_id = ${context.userId}::uuid`);
  const address = place.rows[0];
  const addressLine = address
    ? [address.address_line1, address.address_line2, address.city, [address.region, address.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ")
    : workOrder.propertyName;
  const toName = workOrder.contactName ?? workOrder.contractorName ?? workOrder.contractorEmail;
  const text = [
    `Hi ${toName},`,
    "",
    workOrder.title,
    workOrder.unitNumber ? `${addressLine}, Unit ${workOrder.unitNumber}` : addressLine,
    "",
    workOrder.description,
    "",
    sender.rows[0]?.display_name ?? context.organization.name,
    context.organization.name,
  ].join("\n");
  return {
    workOrderId: workOrder.id,
    reference: workOrder.reference,
    title: workOrder.title,
    to: workOrder.contractorEmail,
    toName,
    subject: `${workOrder.reference}: ${workOrder.title}`.slice(0, MAX_SUBJECT),
    text,
  };
}

/** Checks the edited subject and message. */
export function checkEmailInput(input: { subject: string; text: string }): { subject: string; text: string } {
  const subject = input.subject.replace(/\s+/gu, " ").trim();
  const text = input.text.replace(/\r\n/gu, "\n").trim();
  if (!subject || subject.length > MAX_SUBJECT) throw validationFailed("Enter a subject.", { field: "subject" });
  if (!text || text.length > MAX_TEXT) throw validationFailed("Enter a message.", { field: "text" });
  return { subject, text };
}

/** Adds the sent email to the work order's contact log. */
export async function logWorkOrderEmail(tx: Transaction, context: AccessContext, draft: WorkOrderEmailDraft, sent: { subject: string; text: string }): Promise<void> {
  const summary = `${sent.subject}\n\n${sent.text}`;
  await logContact(tx, context, {
    contactName: draft.toName.slice(0, 120),
    channel: "email",
    direction: "outbound",
    occurredAt: "",
    summary: summary.length > 2000 ? `${summary.slice(0, 1999)}…` : summary,
    outcome: "",
    followUpOn: "",
    followUpUserId: "",
    target: { kind: "work_order", id: draft.workOrderId },
  });
}
