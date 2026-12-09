import { describe, expect, it } from "vitest";
import { passwordProblem, PASSWORD_MIN_LENGTH } from "@/server/auth/password";
import { safeNextPath } from "@/server/auth/redirects";
import { isRecentRecovery, RECOVERY_WINDOW_SECONDS } from "@/server/auth/recovery";

describe("password rules", () => {
  it("accepts a long passphrase with no composition rules", () => {
    expect(passwordProblem("correct horse battery staple")).toBeNull();
    expect(passwordProblem("a".repeat(PASSWORD_MIN_LENGTH - 1) + "b")).toBeNull();
  });

  it("rejects short, single-character and email passwords", () => {
    expect(passwordProblem("short")).toMatch(/at least/);
    expect(passwordProblem("x".repeat(20))).toMatch(/repeat/);
    expect(passwordProblem("Pat.Lee@Example.test", "pat.lee@example.test")).toMatch(/email/);
  });

  it("refuses passwords bcrypt would silently truncate (over 72 bytes)", () => {
    expect(passwordProblem("a b".repeat(24))).toBeNull(); // 72 bytes
    expect(passwordProblem("ab".repeat(37))).toMatch(/at most/); // 74 bytes
    expect(passwordProblem("é".repeat(37))).toMatch(/at most/); // 37 characters, 74 bytes
  });
});

describe("post-sign-in redirect", () => {
  it("allows same-site relative paths", () => {
    expect(safeNextPath("/o/greenwood/manager/properties?status=active")).toBe("/o/greenwood/manager/properties?status=active");
  });

  it("falls back for anything that could leave the site", () => {
    for (const value of ["https://evil.example", "//evil.example", "/\\evil.example", "evil", "", null, undefined, 42, "/ok\nSet-Cookie:x"]) {
      expect(safeNextPath(value)).toBe("/workspaces");
    }
  });
});

describe("password recovery session", () => {
  const now = Date.UTC(2026, 11, 9, 12, 0, 0);
  const nowSeconds = now / 1000;

  it("accepts a recovery made within the window", () => {
    expect(isRecentRecovery([{ method: "recovery", timestamp: nowSeconds - 60 }], now)).toBe(true);
    expect(isRecentRecovery([{ method: "password", timestamp: nowSeconds - 9000 }, { method: "otp", timestamp: nowSeconds - 5 }], now)).toBe(true);
  });

  it("rejects ordinary, stale or malformed sessions", () => {
    expect(isRecentRecovery([{ method: "password", timestamp: nowSeconds - 5 }], now)).toBe(false);
    expect(isRecentRecovery([{ method: "recovery", timestamp: nowSeconds - RECOVERY_WINDOW_SECONDS - 1 }], now)).toBe(false);
    expect(isRecentRecovery([{ method: "recovery", timestamp: nowSeconds + 3600 }], now)).toBe(false);
    expect(isRecentRecovery(undefined, now)).toBe(false);
    expect(isRecentRecovery(["recovery"], now)).toBe(false);
  });
});
