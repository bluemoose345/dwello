import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { WorkbookWriter } from "@/server/files/xlsx-write";
import { readFirstSheet } from "@/server/files/xlsx";

function build(add: (writer: WorkbookWriter) => void): Uint8Array {
  const chunks: Uint8Array[] = [];
  const writer = new WorkbookWriter((chunk) => chunks.push(chunk));
  add(writer);
  writer.end();
  return new Uint8Array(Buffer.concat(chunks));
}

describe("xlsx writer", () => {
  it("round-trips text exactly and writes only plain numbers as numbers", () => {
    const values = ["=HYPERLINK(\"x\")", "007", "Line 1\nLine 2", "Tom & Jerry <b>", "  padded", "2026-12-10", "12345678901234567890", "1250.50", "-3", "Zoë"];
    const bytes = build((writer) => writer.addSheet("things", [{ name: "text" }, { name: "amount", numeric: true }], values.map((value) => [value, value])));
    const rows = readFirstSheet(bytes);
    expect(rows[0]).toEqual(["text", "amount"]);
    expect(rows.slice(1).map((row) => row[0])).toEqual(values);
    const sheet = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]!);
    expect(sheet).toContain("<v>1250.50</v>");
    expect(sheet).toContain("<v>-3</v>");
    expect(sheet).not.toContain("<v>007</v>");
    expect(sheet).not.toContain("<f>");
    expect(rows.slice(1).map((row) => row[1])).toEqual(["=HYPERLINK(\"x\")", "007", "Line 1\nLine 2", "Tom & Jerry <b>", "  padded", "2026-12-10", "12345678901234567890", "1250.50", "-3", "Zoë"]);
  });

  it("names sheets uniquely and reads one back by name", () => {
    const bytes = build((writer) => {
      writer.addSheet("units", [{ name: "unit_number" }], [["Up"]]);
      writer.addSheet("properties", [{ name: "name" }], [["Oak Court"], [null]]);
      writer.addSheet("units", [{ name: "x" }], []);
    });
    expect(strFromU8(unzipSync(bytes)["xl/workbook.xml"]!)).toContain('name="units 2"');
    expect(readFirstSheet(bytes, "Properties")).toEqual([["name"], ["Oak Court"], []]);
    expect(readFirstSheet(bytes, "missing")).toEqual([["unit_number"], ["Up"]]);
  });
});
