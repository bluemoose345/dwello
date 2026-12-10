"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { recordInvoice, reviewInvoice, voidInvoice } from "@/modules/finance/invoices";

export interface InvoiceActionState {
  error?: string;
  values?: Record<string, string>;
  lines?: { kind: string; description: string; quantity: string; unitPrice: string }[];
}

function text(formData: FormData, name: string, max = 2000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function all(formData: FormData, name: string, max: number): string[] {
  return formData.getAll(name).map((value) => (typeof value === "string" ? value.trim().slice(0, max) : ""));
}

/** Invoices are recorded, verified and voided by staff in the manager portal only. */
async function manager(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { slug, context };
}

export async function recordInvoiceAction(_previous: InvoiceActionState, formData: FormData): Promise<InvoiceActionState> {
  const values = {
    externalReference: text(formData, "externalReference", 100),
    invoiceDate: text(formData, "invoiceDate", 10),
    dueOn: text(formData, "dueOn", 10),
    receivedOn: text(formData, "receivedOn", 10),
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
  let id: string;
  let slug: string;
  try {
    const scope = await manager(formData);
    slug = scope.slug;
    const workOrderId = text(formData, "workOrderId", 64);
    ({ id } = await inWorkspace(scope.context, (tx) => recordInvoice(tx, scope.context, { workOrderId, ...values, lines })));
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values, lines };
    throw error;
  }
  redirect(`${portalBase(slug, "manager")}/invoices/${id}`);
}

async function run(formData: FormData, values: Record<string, string>, change: (scope: Awaited<ReturnType<typeof manager>>) => Promise<unknown>): Promise<InvoiceActionState> {
  try {
    await change(await manager(formData));
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values };
    throw error;
  }
  refresh();
  return {};
}

export async function reviewInvoiceAction(_previous: InvoiceActionState, formData: FormData): Promise<InvoiceActionState> {
  const values = { note: text(formData, "note") };
  const input = { invoiceId: text(formData, "invoiceId", 64), rowVersion: Number(text(formData, "rowVersion", 12)), outcome: text(formData, "outcome", 20), ...values };
  return run(formData, values, ({ context }) => inWorkspace(context, (tx) => reviewInvoice(tx, context, input)));
}

export async function voidInvoiceAction(_previous: InvoiceActionState, formData: FormData): Promise<InvoiceActionState> {
  const values = { note: text(formData, "reason") };
  const input = { invoiceId: text(formData, "invoiceId", 64), rowVersion: Number(text(formData, "rowVersion", 12)), note: values.note };
  return run(formData, values, ({ context }) => inWorkspace(context, (tx) => voidInvoice(tx, context, input)));
}
