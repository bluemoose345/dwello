"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { MAX_TABLE_BYTES } from "@/server/files/table";
import { importContacts, previewContactImport, type ContactImportResult, type ContactKind, type ContactPreviewRow } from "@/modules/contractors/contact-import";

export interface ContactImportState {
  error?: string;
  rows?: ContactPreviewRow[];
  canAddPeople?: boolean;
  result?: ContactImportResult;
}

function text(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}

function fileBytes(formData: FormData): Uint8Array {
  return new Uint8Array(Buffer.from(text(formData, "file", Math.ceil((MAX_TABLE_BYTES * 4) / 3) + 8), "base64"));
}

/** Picks arrive as JSON [[line, "contractor" | "person"], ...]. */
function readPicks(formData: FormData): Map<number, ContactKind> {
  const picks = new Map<number, ContactKind>();
  try {
    const parsed: unknown = JSON.parse(text(formData, "picks", 100_000) || "[]");
    if (Array.isArray(parsed)) {
      for (const pair of parsed.slice(0, 5000)) {
        if (Array.isArray(pair) && Number.isInteger(pair[0]) && (pair[1] === "contractor" || pair[1] === "person")) picks.set(pair[0] as number, pair[1]);
      }
    }
  } catch {
    // Nothing picked.
  }
  return picks;
}

async function guarded(fn: () => Promise<ContactImportState>): Promise<ContactImportState> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export async function previewContactsAction(_previous: ContactImportState, formData: FormData): Promise<ContactImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  const bytes = fileBytes(formData);
  if (bytes.length === 0) return { error: "Choose a CSV file." };
  return guarded(async () => inWorkspace(context, (tx) => previewContactImport(tx, context, bytes)));
}

export async function importContactsAction(_previous: ContactImportState, formData: FormData): Promise<ContactImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  const bytes = fileBytes(formData);
  if (bytes.length === 0) return { error: "Choose a CSV file." };
  const picks = readPicks(formData);
  if (picks.size === 0) return { error: "Pick at least one contact." };
  return guarded(async () => {
    const result = await inWorkspace(context, (tx) => importContacts(tx, context, bytes, picks, text(formData, "fileName", 200).trim() || null));
    refresh();
    return { result };
  });
}
