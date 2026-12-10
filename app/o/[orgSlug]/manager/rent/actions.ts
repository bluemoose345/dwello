"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { MAX_RENT_CSV_BYTES } from "@/modules/rent/apartments-csv";
import { importRent, previewRentImport, type RentImportResult, type RentPreview } from "@/modules/rent/service";

export interface RentImportState {
  error?: string;
  preview?: RentPreview;
  result?: RentImportResult;
}

function text(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}

async function run(formData: FormData, fn: (csv: string, fileName: string | null) => Promise<RentImportState>): Promise<RentImportState> {
  const csv = text(formData, "csv", MAX_RENT_CSV_BYTES + 1);
  if (!csv.trim()) return { error: "Choose a CSV file." };
  try {
    return await fn(csv, text(formData, "fileName", 200).trim() || null);
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

/** Reads the export and shows what an import would add, update and skip. */
export async function previewRentAction(_previous: RentImportState, formData: FormData): Promise<RentImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  return run(formData, async (csv) => ({ preview: await inWorkspace(context, (tx) => previewRentImport(tx, context, csv)) }));
}

/** Imports the export: new lines are added, changed statuses updated, the rest skipped. */
export async function importRentAction(_previous: RentImportState, formData: FormData): Promise<RentImportState> {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  return run(formData, async (csv, fileName) => {
    const result = await inWorkspace(context, (tx) => importRent(tx, context, csv, fileName));
    refresh();
    return { result };
  });
}
