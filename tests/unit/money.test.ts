import { describe, expect, it } from "vitest";
import { centsToDecimal, decimalToCents, formatMoney, moneyInput, parseCents } from "@/modules/finance/money";

describe("money", () => {
  it("parses typed amounts into whole cents", () => {
    expect(parseCents("1,250")).toBe(125000);
    expect(parseCents("$1,250.5")).toBe(125050);
    expect(parseCents(" 0.07 ")).toBe(7);
    expect(parseCents("")).toBe(0);
    expect(parseCents(undefined)).toBe(0);
    expect(parseCents("999999999.99")).toBe(99_999_999_999);
  });

  it("refuses anything that isn't a plain amount", () => {
    for (const bad of ["12.345", "-5", "1e3", "abc", "1.2.3", "1000000000", "0x10", "NaN"]) expect(parseCents(bad)).toBeNull();
  });

  it("round-trips through numeric text without floats", () => {
    expect(centsToDecimal(125050)).toBe("1250.50");
    expect(centsToDecimal(7)).toBe("0.07");
    expect(centsToDecimal(-305)).toBe("-3.05");
    expect(decimalToCents("1250.50")).toBe(125050);
    expect(decimalToCents("12")).toBe(1200);
    expect(decimalToCents("-3.5")).toBe(-350);
    // The classic float trap: 0.1 + 0.2 in cents is exact.
    expect(decimalToCents("0.10") + decimalToCents("0.20")).toBe(30);
    expect(() => centsToDecimal(0.5)).toThrow();
  });

  it("formats for display and inputs", () => {
    expect(formatMoney(31000, "USD")).toBe("$310.00");
    expect(moneyInput(0)).toBe("");
    expect(moneyInput(28500)).toBe("285.00");
  });
});
