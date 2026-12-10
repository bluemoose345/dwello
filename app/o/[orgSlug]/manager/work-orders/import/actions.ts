"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { MAX_TABLE_BYTES } from "@/server/files/table";
import {
  importWorkOrders,
  previewWorkOrderImport,
  type WorkOrderImportResult,
  type WorkOrderPreview,
} from "@/modules/maintenance/work-order-import";

export interface WorkOrderImportState {
  error?: string;
  preview?: WorkOrderPreview;
  result?: WorkOrderImportResult;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** The file arrives base64-encoded; contractor choices as JSON [[name, choice], ...]. */
function readForm(formData: FormData) {
  const encoded = text(formData, "file", Math.ceil((MAX_TABLE_BYTES * 4) / 3) + 8);
  const bytes = new Uint8Array(Buffer.from(encoded, "base64"));
  const propertyId = text(formData, "propertyId", 64);
  const choices = new Map<string, string>();
  try {
    const parsed: unknown = JSON.parse(text(formData, "choices", 100_000) || "[]");
    if (Array.isArray(parsed)) {
      for (const pair of parsed.slice(0, 500)) {
        if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") choices.set(pair[0].slice(0, 300), pair[1].slice(0, 64));
      }
    }
  } catch {
    // Ignored: the defaults apply.
  }
  return { bytes, propertyId: UUID.test(propertyId) ? propertyId : null, choices, fileName: text(formData, "fileName", 200).trim() || null };
}

async function run(formData: FormData, fn: (form: ReturnType<typeof readForm>) => Promise<WorkOrderImportState>): Promise<WorkOrderImportState> {
  const form = readForm(formData);
  if (form.bytes.length === 0) return { error: "Choose an Excel or CSV file." };
  try {
    return await fn(form);
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export async function previewWorkOrderImportAction(_previous: WorkOrderImportState, formData: FormData): Promise<WorkOrderImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  return run(formData, async (form) => ({
    preview: await inWorkspace(context, (tx) => previewWorkOrderImport(tx, context, form.bytes, { propertyId: form.propertyId, choices: form.choices })),
  }));
}

export async function importWorkOrdersAction(_previous: WorkOrderImportState, formData: FormData): Promise<WorkOrderImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  return run(formData, async (form) => {
    const result = await inWorkspace(context, (tx) => importWorkOrders(tx, context, form.bytes, form));
    refresh();
    return { result };
  });
}
