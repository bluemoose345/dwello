import { inflateRawSync } from "node:zlib";

/**
 * Reads the first worksheet of an .xlsx file into rows of cell text, without
 * a spreadsheet library. Numbers (and dates, which Excel stores as day
 * numbers) come back as their stored digits, e.g. "800" or "46162".
 * Formulas give their last calculated value. Untrusted input: sizes are
 * capped before anything is inflated.
 */

const MAX_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 2000;
export const MAX_SHEET_ROWS = 5000;
const MAX_COLUMNS = 100;

export class SpreadsheetError extends Error {}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function readEntries(buffer: Buffer): Map<string, () => Buffer> {
  // End of central directory: the last "PK\x05\x06" within the final 64 KB.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SpreadsheetError("not a zip");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new SpreadsheetError("too many entries");
  const entries = new Map<string, () => Buffer>();
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new SpreadsheetError("bad directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    entries.set(name, () => {
      if (size > MAX_ENTRY_BYTES) throw new SpreadsheetError("entry too large");
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new SpreadsheetError("bad entry");
      const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
      const data = buffer.subarray(start, start + compressedSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
      throw new SpreadsheetError("unsupported compression");
    });
  }
  return entries;
}

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, code: string) => {
    const lower = code.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const point = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

/** All <t> text inside a fragment (rich text has several runs). */
function textRuns(fragment: string): string {
  let out = "";
  for (const match of fragment.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) out += decodeXml(match[1] ?? "");
  return out;
}

function columnIndex(ref: string): number {
  let index = 0;
  for (const char of ref.replace(/\d+$/, "").toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

/**
 * The path of a worksheet: the one named `wanted` (any case) when the workbook
 * has it, otherwise the first sheet in workbook order.
 */
function sheetPath(entries: Map<string, () => Buffer>, wanted?: string): string {
  const workbook = entries.get("xl/workbook.xml")?.().toString("utf8") ?? "";
  const rels = entries.get("xl/_rels/workbook.xml.rels")?.().toString("utf8") ?? "";
  const sheets = [...workbook.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)].map((match) => ({
    name: decodeXml(/\bname="([^"]*)"/.exec(match[0])?.[1] ?? ""),
    id: /\br:id="([^"]+)"/.exec(match[0])?.[1],
  }));
  const sheet = (wanted ? sheets.find((s) => s.name.toLowerCase() === wanted.toLowerCase()) : undefined) ?? sheets[0];
  if (sheet?.id) {
    for (const match of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = match[0];
      if (/\bId="([^"]+)"/.exec(tag)?.[1] !== sheet.id) continue;
      const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
      if (target) return target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    }
  }
  const fallback = [...entries.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()[0];
  if (!fallback) throw new SpreadsheetError("no sheet");
  return fallback;
}

/** The rows of the sheet named `wanted` when there is one, otherwise of the first sheet. */
export function readFirstSheet(bytes: Uint8Array, wanted?: string): string[][] {
  const buffer = Buffer.from(bytes);
  const entries = readEntries(buffer);
  const shared: string[] = [];
  const sharedXml = entries.get("xl/sharedStrings.xml")?.().toString("utf8");
  if (sharedXml) for (const match of sharedXml.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)) shared.push(textRuns(match[1] ?? ""));

  const sheetEntry = entries.get(sheetPath(entries, wanted));
  if (!sheetEntry) throw new SpreadsheetError("no sheet");
  const xml = sheetEntry().toString("utf8");
  const rows: string[][] = [];
  for (const rowMatch of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    if (rows.length >= MAX_SHEET_ROWS) break;
    const rowNumber = Number(/\br="(\d+)"/.exec(rowMatch[1] ?? "")?.[1] ?? rows.length + 1);
    const cells: string[] = [];
    let next = 0;
    for (const cellMatch of (rowMatch[2] ?? "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attributes = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const ref = /\br="([A-Z]+\d*)"/.exec(attributes)?.[1];
      const index = ref ? columnIndex(ref) : next;
      next = index + 1;
      if (index < 0 || index >= MAX_COLUMNS) continue;
      const type = /\bt="(\w+)"/.exec(attributes)?.[1] ?? "n";
      const value = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1];
      let text = "";
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = textRuns(body);
      else if (type === "b") text = value === "1" ? "TRUE" : value === "0" ? "FALSE" : "";
      else text = value === undefined ? "" : decodeXml(value);
      while (cells.length < index) cells.push("");
      cells[index] = text;
    }
    // Keep row positions so line numbers match what the person sees in Excel.
    while (rows.length < rowNumber - 1 && rows.length < MAX_SHEET_ROWS) rows.push([]);
    rows.push(cells);
  }
  return rows;
}

/** An Excel day number (1900 date system) as YYYY-MM-DD. */
export function excelSerialDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
  return date.toISOString().slice(0, 10);
}
