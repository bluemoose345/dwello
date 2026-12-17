import { parseCsv } from "@/modules/rent/apartments-csv";
import { MAX_SHEET_ROWS, SpreadsheetError, excelSerialDate, isZip, readFirstSheet } from "@/server/files/xlsx";

/** Largest spreadsheet accepted for an import. */
export const MAX_TABLE_BYTES = 1024 * 1024;

export type TableResult = { ok: true; rows: string[][] } | { ok: false; error: string };

/** An uploaded .xlsx (the sheet named `sheet` if it has one, else the first) or .csv as rows of trimmed cell text. */
export function readTable(bytes: Uint8Array, sheet?: string, maxBytes = MAX_TABLE_BYTES): TableResult {
  if (bytes.length === 0) return { ok: false, error: "The file is empty." };
  if (bytes.length > maxBytes) return { ok: false, error: "The file is too large." };
  let rows: string[][];
  if (isZip(bytes)) {
    try {
      rows = readFirstSheet(bytes, sheet);
    } catch (error) {
      if (error instanceof SpreadsheetError || error instanceof RangeError) return { ok: false, error: "Choose an Excel or CSV file." };
      throw error;
    }
  } else {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (text.includes("\u0000")) return { ok: false, error: "Choose an Excel or CSV file." };
    rows = parseCsv(text).slice(0, MAX_SHEET_ROWS);
  }
  return { ok: true, rows: rows.map((row) => row.map((cell) => cell.replace(/[‎‏‪-‮]/g, "").trim())) };
}

/** Header text reduced to letters and digits, for matching column names loosely. */
export function headerKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * A date cell as YYYY-MM-DD: an Excel day number, 2026-05-20, 5/20/2026 or
 * 5/20/26. Blank is null; anything else is undefined (unreadable).
 */
export function cellDate(value: string): string | null | undefined {
  const text = value.trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    return serial >= 20000 && serial <= 80000 ? (excelSerialDate(serial) ?? undefined) : undefined;
  }
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(text);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (match) {
    const year = Number(match[3]);
    return validDate(year < 100 ? 2000 + year : year, Number(match[1]), Number(match[2]));
  }
  return undefined;
}

function validDate(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return date.toISOString().slice(0, 10);
}

/** A money cell as cents: 800, 800.0, $1,250.50. Blank is null; anything else is undefined. */
export function cellCents(value: string): number | null | undefined {
  const text = value.replace(/[\s,$]/g, "");
  if (!text) return null;
  if (!/^\d{1,9}(\.\d+)?$/.test(text)) return undefined;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : undefined;
}
