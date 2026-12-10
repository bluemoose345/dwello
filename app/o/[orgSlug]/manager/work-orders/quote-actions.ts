"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { MONEY_FIELDS } from "@/modules/finance/schema";
import { declineQuote, recordQuoteVersion, requestQuote, selectQuote } from "@/modules/finance/quotes";

export interface QuoteActionState {
  error?: string;
  values?: Record<string, string>;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function managerContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { context, slug };
}

function failure(error: unknown, values?: Record<string, string>): QuoteActionState {
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

const version = (formData: FormData) => Number(text(formData, "rowVersion", 12));

export async function requestQuoteAction(_previous: QuoteActionState, formData: FormData): Promise<QuoteActionState> {
  const values = { contractorId: text(formData, "contractorId", 64), dueOn: text(formData, "dueOn", 10) };
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) => requestQuote(tx, context, { ...values, workOrderId: text(formData, "workOrderId", 64) }));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

export async function recordQuoteVersionAction(_previous: QuoteActionState, formData: FormData): Promise<QuoteActionState> {
  const values: Record<string, string> = {
    receivedOn: text(formData, "receivedOn", 10),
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
    const { context } = await managerContext(formData);
    const { receivedOn, validUntil, scope, exclusions, warranty, estimatedStart, duration, externalReference } = values;
    await inWorkspace(context, (tx) =>
      recordQuoteVersion(tx, context, { quoteId: text(formData, "quoteId", 64), receivedOn, validUntil, scope, exclusions, warranty, estimatedStart, duration, externalReference, amounts }),
    );
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

export async function selectQuoteAction(_previous: QuoteActionState, formData: FormData): Promise<QuoteActionState> {
  const values = { note: text(formData, "note", 2000) };
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) =>
      selectQuote(tx, context, { quoteId: text(formData, "quoteId", 64), versionId: text(formData, "versionId", 64), rowVersion: version(formData), note: values.note }),
    );
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

export async function declineQuoteAction(_previous: QuoteActionState, formData: FormData): Promise<QuoteActionState> {
  const values = { note: text(formData, "note", 2000) };
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) => declineQuote(tx, context, { quoteId: text(formData, "quoteId", 64), rowVersion: version(formData), note: values.note }));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}
