import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeAddress, parseCsv, parseExportDate, readApartmentsExport } from "@/modules/rent/apartments-csv";

const sample = readFileSync(join(__dirname, "../fixtures/apartments-payments.csv"), "utf8");

describe("Apartments.com payments export", () => {
  it("parses quoted fields, doubled quotes, CRLF and a byte order mark", () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\n1,2,3\r\n\r\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
  });

  it("reads dates in either format and refuses impossible ones", () => {
    expect(parseExportDate("2026-12-02")).toBe("2026-12-02");
    expect(parseExportDate("12/2/2026")).toBe("2026-12-02");
    expect(parseExportDate("2/30/2026")).toBeNull();
    expect(parseExportDate("soon")).toBeNull();
  });

  it("compares addresses loosely", () => {
    expect(normalizeAddress("5819 Bridge Avenue")).toBe(normalizeAddress("5819 bridge ave."));
  });

  it("reads each line, with charges, payments and failed payments", () => {
    const result = readApartmentsExport(sample);
    if (!result.ok) throw new Error(result.error);
    expect(result.lines).toHaveLength(10);
    expect(result.invalid).toEqual([{ line: 12, reason: "Unreadable Date" }]);
    const [paid, due] = result.lines;
    expect(paid).toMatchObject({ entryType: "Payment", status: "completed", initiatedOn: "2026-12-02", completedOn: "2026-12-03", payment: 95000, charge: 0, unitText: "1A", dedupeKey: "ref:ST-TEST000001" });
    expect(due).toMatchObject({ entryType: "Monthly Rent Due", status: "posted", charge: 95000, payment: 0, referenceId: null });
    expect(due!.dedupeKey).toMatch(/^row:[0-9a-f]{40}:1$/);
    const failed = result.lines.find((line) => line.status === "failed")!;
    expect(failed).toMatchObject({ payment: 95000, charge: 0 });
    expect(result.lines.find((line) => line.memo === "Pet Deposit")!.charge).toBe(120000);
  });

  it("keys identical lines by their position, and the same file the same way twice", () => {
    const header = sample.split("\n")[0];
    const line = 'Monthly Rent Due,,Posted,2026-12-01,,,950.00,Example Management,"10 Alder Court, Springfield, OH, 45501, US",1A,,';
    const twice = readApartmentsExport(`${header}\n${line}\n${line}\n`);
    if (!twice.ok) throw new Error(twice.error);
    expect(twice.lines.map((entry) => entry.dedupeKey.slice(-2))).toEqual([":1", ":2"]);
    const again = readApartmentsExport(sample);
    const first = readApartmentsExport(sample);
    if (!again.ok || !first.ok) throw new Error("unreadable");
    expect(again.lines.map((entry) => entry.dedupeKey)).toEqual(first.lines.map((entry) => entry.dedupeKey));
  });

  it("refuses files that aren't the export", () => {
    expect(readApartmentsExport("Name,Email\nA,b@example.test\n")).toEqual({ ok: false, error: "This isn't an Apartments.com payments export." });
    expect(readApartmentsExport("")).toEqual({ ok: false, error: "The file is empty." });
  });
});
