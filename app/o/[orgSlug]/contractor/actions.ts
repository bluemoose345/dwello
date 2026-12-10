"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { completeJob, replyToVisit, startJob } from "@/modules/maintenance/jobs";
import { submitInvoice, submitQuote } from "@/modules/finance/contractor-work";
import { MONEY_FIELDS } from "@/modules/finance/schema";
import type { InvoiceActionState } from "@/app/o/[orgSlug]/invoice-actions";

/** Contractor portal actions. requirePortal checks the login may open the portal; each service call checks the job is the company's. */

export interface JobActionState {
  error?: string;
  values?: Record<string, string>;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function all(formData: FormData, name: string, max: number): string[] {
  return formData.getAll(name).map((value) => (typeof value === "string" ? value.trim().slice(0, max) : ""));
}

async function contractorAccess(formData: FormData) {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "contractor");
  return context;
}

function failure(error: unknown, values?: Record<string, string>): JobActionState {
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function replyToVisitAction(_previous: JobActionState, formData: FormData): Promise<JobActionState> {
  const context = await contractorAccess(formData);
  const note = text(formData, "note", 1000);
  try {
    await inWorkspace(context, (tx) =>
      replyToVisit(tx, context, {
        workOrderId: text(formData, "workOrderId", 64),
        appointmentId: text(formData, "appointmentId", 64),
        response: text(formData, "response", 30),
        note: note || undefined,
      }),
    );
  } catch (error) {
    return failure(error, { note });
  }
  refresh();
  return {};
}

export async function jobProgressAction(_previous: JobActionState, formData: FormData): Promise<JobActionState> {
  const context = await contractorAccess(formData);
  const step = text(formData, "step", 20);
  const note = text(formData, "note");
  const input = { workOrderId: text(formData, "workOrderId", 64), rowVersion: Number(text(formData, "rowVersion", 12)), note: note || undefined };
  try {
    if (step === "start") await inWorkspace(context, (tx) => startJob(tx, context, input));
    else if (step === "complete") await inWorkspace(context, (tx) => completeJob(tx, context, input));
    else return { error: "Unknown step." };
  } catch (error) {
    return failure(error, { note });
  }
  refresh();
  return {};
}

/** Sends the company's figures as the quote's next version. */
export async function submitQuoteAction(_previous: JobActionState, formData: FormData): Promise<JobActionState> {
  const context = await contractorAccess(formData);
  const values: Record<string, string> = {
    validUntil: text(formData, "validUntil", 10),
    scope: text(formData, "scope", 4000),
    exclusions: text(formData, "exclusions", 2000),
    warranty: text(formData, "warranty", 500),
    estimatedStart: text(formData, "estimatedStart", 10),
    duration: text(formData, "duration", 100),
    externalReference: text(formData, "externalReference", 100),
  };
  const amounts: Record<string, string> = {};
  for (const field of MONEY_FIELDS) {
    amounts[field] = text(formData, field, 20);
    values[field] = amounts[field];
  }
  try {
    await inWorkspace(context, (tx) => submitQuote(tx, context, { quoteId: text(formData, "quoteId", 64), ...values, amounts }));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

/** Sends an invoice for one of the company's jobs, then returns to the job. */
export async function submitInvoiceAction(_previous: InvoiceActionState, formData: FormData): Promise<InvoiceActionState> {
  const slug = text(formData, "orgSlug", 63);
  const context = await contractorAccess(formData);
  const values = {
    externalReference: text(formData, "externalReference", 100),
    invoiceDate: text(formData, "invoiceDate", 10),
    dueOn: text(formData, "dueOn", 10),
    tax: text(formData, "tax", 20),
  };
  const kinds = all(formData, "lineKind", 20);
  const descriptions = all(formData, "lineDescription", 500);
  const quantities = all(formData, "lineQuantity", 20);
  const prices = all(formData, "linePrice", 20);
  // Rows left completely blank are ignored.
  const lines = descriptions
    .map((description, index) => ({ kind: kinds[index] ?? "other", description, quantity: quantities[index] ?? "", unitPrice: prices[index] ?? "" }))
    .filter((line) => line.description || line.unitPrice);
  const workOrderId = text(formData, "workOrderId", 64);
  try {
    await inWorkspace(context, (tx) => submitInvoice(tx, context, { workOrderId, ...values, lines }));
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values, lines };
    throw error;
  }
  redirect(`${portalBase(slug, "contractor")}/jobs/${workOrderId}`);
}
