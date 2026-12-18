"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { MAX_IMPORT_BYTES, importTable, type TableImportReport } from "@/server/backup/table-import";

export interface TableImportState {
  error?: string;
  report?: TableImportReport;
}

function text(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** The file arrives base64-encoded. */
async function run(formData: FormData, save: boolean): Promise<TableImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  const bytes = new Uint8Array(Buffer.from(text(formData, "file", Math.ceil((MAX_IMPORT_BYTES * 4) / 3) + 8), "base64"));
  if (bytes.length === 0) return { error: "Choose an Excel or CSV file." };
  try {
    const report = await inWorkspace(context, (tx) => importTable(tx, context, text(formData, "table", 120), bytes, save));
    if (report.saved) refresh();
    return { report };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

/** Runs the import and rolls it back, to show what would change. */
export async function checkTableImportAction(_previous: TableImportState, formData: FormData): Promise<TableImportState> {
  return run(formData, false);
}

/** Imports the file; nothing is saved unless every row goes in. */
export async function importTableAction(_previous: TableImportState, formData: FormData): Promise<TableImportState> {
  return run(formData, true);
}
