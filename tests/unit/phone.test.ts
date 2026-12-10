import { describe, expect, it } from "vitest";
import { formatPhone, phoneDigits, phoneInput, validPhone } from "@/server/format/phone";

describe("phone numbers", () => {
  it("keeps digits only, without a leading 1", () => {
    expect(phoneDigits("(410) 111-2232")).toBe("4101112232");
    expect(phoneDigits("+1 410.111.2232")).toBe("4101112232");
    expect(phoneInput("410-111-22329999")).toBe("4101112232");
  });

  it("accepts empty or 10 digits", () => {
    expect(validPhone("")).toBe(true);
    expect(validPhone("410 111 2232")).toBe(true);
    expect(validPhone("111-2232")).toBe(false);
    expect(validPhone("41011122321")).toBe(false);
  });

  it("shows 410.111.2232", () => {
    expect(formatPhone("4101112232")).toBe("410.111.2232");
    expect(formatPhone("(440) 212-1525")).toBe("440.212.1525");
    expect(formatPhone("1112232")).toBe("111.2232");
    expect(formatPhone(null)).toBe("");
  });
});
