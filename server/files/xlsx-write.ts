import { Zip, ZipDeflate } from "fflate";

/**
 * Writes an .xlsx workbook without a spreadsheet library, streaming each
 * sheet into the zip as it is added. Every cell is text except plain numbers,
 * so Excel keeps dates, ids and leading zeros exactly as written and never
 * evaluates a cell as a formula. Row 1 is a bold, frozen heading row.
 */

/** Excel's limits: 31 characters per sheet name, 32,767 per cell. */
const MAX_SHEET_NAME = 31;
const MAX_CELL = 32767;

export interface SheetColumn {
  name: string;
  /** Write plain numbers as number cells (sums and sorting work in Excel). */
  numeric?: boolean;
}

const encoder = new TextEncoder();

function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

/** Up to 15 significant digits round-trips through Excel unchanged. */
function isPlainNumber(text: string): boolean {
  if (!/^-?\d+(\.\d+)?$/.test(text)) return false;
  const digits = text.replace(/^-/, "").replace(".", "").replace(/^0+/, "");
  return digits.length <= 15 && !/^-?0\d/.test(text);
}

function cell(ref: string, value: string | null, numeric: boolean, style: number): string {
  if (value === null || value === "") return style ? `<c r="${ref}" s="${style}"/>` : "";
  const styleAttribute = style ? ` s="${style}"` : "";
  if (numeric && isPlainNumber(value)) return `<c r="${ref}"${styleAttribute}><v>${value}</v></c>`;
  return `<c r="${ref}"${styleAttribute} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value.slice(0, MAX_CELL))}</t></is></c>`;
}

export class WorkbookWriter {
  private readonly zip: Zip;
  private readonly sheets: string[] = [];
  private failure: Error | null = null;

  constructor(write: (chunk: Uint8Array) => void) {
    this.zip = new Zip((error, chunk) => {
      if (error) this.failure = error;
      else write(chunk);
    });
  }

  private addFile(name: string, text: string): void {
    const entry = new ZipDeflate(name, { level: 6 });
    this.zip.add(entry);
    entry.push(encoder.encode(text), true);
  }

  /** A sheet name Excel accepts, unique in this workbook. */
  private sheetName(wanted: string): string {
    const base = wanted.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, MAX_SHEET_NAME) || "Sheet";
    let name = base;
    for (let n = 2; this.sheets.some((sheet) => sheet.toLowerCase() === name.toLowerCase()); n++) name = `${base.slice(0, MAX_SHEET_NAME - String(n).length - 1)} ${n}`;
    return name;
  }

  /** Adds a sheet: the heading row from the columns, then the rows (null is a blank cell). */
  addSheet(wanted: string, columns: SheetColumn[], rows: Iterable<(string | null)[]>): void {
    const name = this.sheetName(wanted);
    this.sheets.push(name);
    const entry = new ZipDeflate(`xl/worksheets/sheet${this.sheets.length}.xml`, { level: 6 });
    this.zip.add(entry);
    const letters = columns.map((_, index) => columnLetters(index));
    entry.push(
      encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
          (columns.length ? `<cols><col min="1" max="${columns.length}" width="20" customWidth="1"/></cols>` : "") +
          "<sheetData>" +
          `<row r="1">${columns.map((column, index) => cell(`${letters[index]}1`, column.name, false, 1)).join("")}</row>`,
      ),
    );
    let number = 1;
    let batch = "";
    for (const row of rows) {
      number += 1;
      batch += `<row r="${number}">${columns.map((column, index) => cell(`${letters[index]}${number}`, row[index] ?? null, column.numeric === true, 0)).join("")}</row>`;
      if (batch.length > 256 * 1024) {
        entry.push(encoder.encode(batch));
        batch = "";
      }
    }
    entry.push(encoder.encode(`${batch}</sheetData></worksheet>`), true);
  }

  /** Writes the workbook parts and closes the zip. */
  end(): void {
    if (this.sheets.length === 0) this.addSheet("Sheet", [], []);
    const sheets = this.sheets;
    this.addFile(
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
        "</Types>",
    );
    this.addFile(
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>",
    );
    this.addFile(
      "xl/workbook.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        sheets.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("") +
        "</sheets></workbook>",
    );
    this.addFile(
      "xl/_rels/workbook.xml.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("") +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        "</Relationships>",
    );
    this.addFile(
      "xl/styles.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        "</styleSheet>",
    );
    this.zip.end();
    if (this.failure) throw this.failure;
  }
}
