import { createHash } from "node:crypto";
import { parseCents } from "@/modules/finance/money";

/** Largest export accepted (several years of a large portfolio). */
export const MAX_RENT_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_RENT_ROWS = 5000;

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF line ends. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

/** One line of the Apartments.com payments export, checked but not yet matched to a unit. */
export interface RentLine {
  line: number;
  entryType: string;
  memo: string | null;
  status: string;
  initiatedOn: string;
  completedOn: string | null;
  /** Debit Amt: what the tenant was charged. */
  charge: number;
  /** Credit Amt: what the tenant paid. A failed payment carries its amount from the memo. */
  payment: number;
  partyName: string | null;
  propertyText: string;
  unitText: string | null;
  transactionId: string | null;
  referenceId: string | null;
  dedupeKey: string;
}

export type RentCsvResult = { ok: true; lines: RentLine[]; invalid: { line: number; reason: string }[] } | { ok: false; error: string };

const COLUMNS = {
  type: "type",
  memo: "memo",
  status: "status",
  initiatedOn: "initiated on",
  completedOn: "completed on",
  credit: "credit amt",
  debit: "debit amt",
  initiatedBy: "initiated by",
  property: "property",
  unit: "unit",
  transactionId: "transactionid",
  referenceId: "referenceid",
} as const;
const REQUIRED: (keyof typeof COLUMNS)[] = ["type", "status", "initiatedOn", "credit", "debit", "property"];

const clean = (value: string | undefined, max: number): string | null => {
  const text = (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

/** "2026-12-02", "12/2/2026" or "12/02/26" as YYYY-MM-DD; null when it isn't a real date. */
export function parseExportDate(value: string | null): string | null {
  if (!value) return null;
  let year: number, month: number, day: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/.exec(value);
  if (iso) [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (us) [month, day, year] = [Number(us[1]), Number(us[2]), us[3]!.length === 2 ? 2000 + Number(us[3]) : Number(us[3])];
  else return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Address text compared loosely: case, punctuation and common street words. */
const STREET_WORDS: Record<string, string> = {
  avenue: "ave",
  av: "ave",
  street: "st",
  road: "rd",
  drive: "dr",
  boulevard: "blvd",
  lane: "ln",
  court: "ct",
  place: "pl",
  terrace: "ter",
  circle: "cir",
  parkway: "pkwy",
  highway: "hwy",
  north: "n",
  south: "s",
  east: "e",
  west: "w",
};
export function normalizeAddress(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,#]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => STREET_WORDS[word] ?? word)
    .join(" ");
}

/**
 * Reads an Apartments.com payments export. Lines that can't be read are
 * listed, not dropped silently. Each line gets a dedupe key: the
 * ReferenceID when there is one, otherwise a hash of what identifies the line
 * (not its status, which moves) plus its position among identical lines.
 */
export function readApartmentsExport(text: string): RentCsvResult {
  if (text.length > MAX_RENT_CSV_BYTES) return { ok: false, error: "The file is too large." };
  const rows = parseCsv(text);
  const header = rows[0]?.map((cell) => cell.trim().toLowerCase().replace(/\s+/g, " "));
  if (!header) return { ok: false, error: "The file is empty." };
  const index = Object.fromEntries(Object.entries(COLUMNS).map(([key, name]) => [key, header.indexOf(name)])) as Record<keyof typeof COLUMNS, number>;
  if (REQUIRED.some((key) => index[key] < 0)) return { ok: false, error: "This isn't an Apartments.com payments export." };
  if (rows.length - 1 > MAX_RENT_ROWS) return { ok: false, error: `Import up to ${MAX_RENT_ROWS} rows at a time.` };

  const lines: RentLine[] = [];
  const invalid: { line: number; reason: string }[] = [];
  const seen = new Map<string, number>();
  rows.slice(1).forEach((cells, position) => {
    const line = position + 2;
    const cell = (key: keyof typeof COLUMNS, max = 200) => (index[key] >= 0 ? clean(cells[index[key]], max) : null);
    const entryType = cell("type", 80);
    const status = cell("status", 40)?.toLowerCase() ?? null;
    const initiatedOn = parseExportDate(cell("initiatedOn"));
    const completedRaw = cell("completedOn");
    const completedOn = parseExportDate(completedRaw);
    const memo = cell("memo", 500);
    const credit = parseCents(cell("credit"));
    const debit = parseCents(cell("debit"));
    const propertyText = cell("property", 300);
    if (!entryType || !status || !propertyText) return invalid.push({ line, reason: "Missing Type, Status or Property" });
    if (!initiatedOn || (completedRaw && !completedOn)) return invalid.push({ line, reason: "Unreadable Date" });
    if (credit === null || debit === null || (credit > 0 && debit > 0)) return invalid.push({ line, reason: "Unreadable Amount" });

    // A failed payment has no Credit Amt; its memo names the amount ("A failed $1200.00 payment ...").
    let payment = credit;
    if (credit === 0 && debit === 0) {
      const named = /\$\s?([\d,]+(?:\.\d{1,2})?)/.exec(memo ?? "");
      payment = named ? (parseCents(named[1]) ?? 0) : 0;
    }
    const unitText = cell("unit", 50);
    const referenceId = cell("referenceId", 100);
    const partyName = cell("initiatedBy", 200);
    let dedupeKey: string;
    if (referenceId) dedupeKey = `ref:${referenceId}`;
    else {
      const identity = [entryType, memo ?? "", initiatedOn, credit, debit, partyName ?? "", normalizeAddress(propertyText), (unitText ?? "").toLowerCase()].join("|");
      const hash = createHash("sha256").update(identity).digest("hex").slice(0, 40);
      const occurrence = (seen.get(hash) ?? 0) + 1;
      seen.set(hash, occurrence);
      dedupeKey = `row:${hash}:${occurrence}`;
    }
    lines.push({
      line,
      entryType,
      memo,
      status,
      initiatedOn,
      completedOn,
      charge: debit,
      payment,
      partyName,
      propertyText,
      unitText,
      transactionId: cell("transactionId", 100),
      referenceId,
      dedupeKey,
    });
  });
  return { ok: true, lines, invalid };
}
