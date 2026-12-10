import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken, parseTokenKey } from "@/server/google/token-crypto";
import { contentHash, eventIdFor } from "@/modules/google/calendar";
import { openFlow, safeReturnPath, sameState, sealFlow } from "@/server/google/oauth-flow";
import { encodeHeader, mimeMessage } from "@/server/google/mime";

const USER = "4f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

describe("google token encryption", () => {
  const key = randomBytes(32);

  it("round-trips and never stores the token in the clear", () => {
    const sealed = encryptToken("1//refresh-token-value", USER, key);
    expect(sealed.includes(Buffer.from("refresh-token-value"))).toBe(false);
    expect(decryptToken(sealed, USER, key)).toBe("1//refresh-token-value");
    // A fresh IV each time.
    expect(encryptToken("1//refresh-token-value", USER, key).equals(sealed)).toBe(false);
  });

  it("refuses another person's row, a changed byte or another key", () => {
    const sealed = encryptToken("token", USER, key);
    expect(() => decryptToken(sealed, OTHER, key)).toThrow();
    const tampered = Buffer.from(sealed);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 1, tampered.length - 1);
    expect(() => decryptToken(tampered, USER, key)).toThrow();
    expect(() => decryptToken(sealed, USER, randomBytes(32))).toThrow();
  });

  it("takes 64 hex characters, or a long random password stretched to 32 bytes", () => {
    expect(parseTokenKey("ab".repeat(32))).toEqual(Buffer.from("ab".repeat(32), "hex"));
    const password = "correct-horse-battery-staple-river-lamp-9";
    expect(parseTokenKey(password)?.length).toBe(32);
    expect(parseTokenKey(password)).toEqual(parseTokenKey(` ${password} `));
    expect(parseTokenKey(`${password}x`)).not.toEqual(parseTokenKey(password));
    expect(parseTokenKey("too-short-for-a-key")).toBeNull();
    expect(parseTokenKey(undefined)).toBeNull();
  });
});

describe("google calendar events", () => {
  it("uses ids Google accepts (base32hex), one per item and per service date", () => {
    const visit = eventIdFor("visit", USER);
    const service = eventIdFor("service", USER, "2027-01-15");
    for (const id of [visit, eventIdFor("inspection", USER), service]) expect(id).toMatch(/^[a-v0-9]{5,1024}$/u);
    expect(service).not.toBe(eventIdFor("service", USER, "2027-02-15"));
    expect(visit).not.toBe(eventIdFor("inspection", USER));
  });

  it("hashes content so only changes are sent", () => {
    const body = { summary: "Visit: Fix Leak", start: { date: "2027-01-15" }, end: { date: "2027-01-16" }, transparency: "transparent" as const };
    expect(contentHash("v1", body)).toBe(contentHash("v1", { ...body }));
    expect(contentHash("v1", body)).not.toBe(contentHash("v1", { ...body, summary: "Visit: Fix Drain" }));
  });
});

describe("connect google flow", () => {
  it("returns only to workspace pages", () => {
    expect(safeReturnPath("/o/erie/manager/account")).toBe("/o/erie/manager/account");
    expect(safeReturnPath("https://evil.example/o/x")).toBe("/workspaces");
    expect(safeReturnPath("//evil.example")).toBe("/workspaces");
    expect(safeReturnPath("/sign-in")).toBe("/workspaces");
  });

  it("keeps the state, verifier, person and return path together", () => {
    const sealed = sealFlow({ state: "s1", verifier: "v1", userId: USER, returnTo: "/o/erie/tenant/account" });
    expect(openFlow(sealed)).toEqual({ state: "s1", verifier: "v1", userId: USER, returnTo: "/o/erie/tenant/account" });
    expect(openFlow("not-a-flow")).toBeNull();
    expect(openFlow(undefined)).toBeNull();
    expect(sameState("s1", "s1")).toBe(true);
    expect(sameState("s1", "s2")).toBe(false);
    expect(sameState("s1", null)).toBe(false);
  });
});

describe("gmail messages", () => {
  it("keeps plain headers and encodes the rest in short words", () => {
    expect(encodeHeader("WO-000012: Fix Leak")).toBe("WO-000012: Fix Leak");
    expect(encodeHeader("Line\r\nBcc: x@example.com")).toBe("Line Bcc: x@example.com");
    expect(encodeHeader("=?UTF-8?B?x?=")).toMatch(/^=\?UTF-8\?B\?/u);
    const long = encodeHeader("Façade repair at 5819 Bridge Ave — upstairs bathroom ceiling, water stain spreading");
    for (const line of long.split("\r\n")) expect(line.length).toBeLessThanOrEqual(76);
    const decoded = long
      .split("\r\n ")
      .map((word) => Buffer.from(word.slice(10, -2), "base64").toString("utf8"))
      .join("");
    expect(decoded).toBe("Façade repair at 5819 Bridge Ave — upstairs bathroom ceiling, water stain spreading");
  });

  it("builds a plain text UTF-8 message with no injected headers", () => {
    const raw = mimeMessage({ email: "me@gmail.example", name: "Me\nBcc: x@example.com" }, { to: "you@example.com", subject: "Hello", text: "Hi ✓" });
    const message = Buffer.from(raw, "base64url").toString("utf8");
    const [head = "", body = ""] = message.split("\r\n\r\n");
    expect(head.split("\r\n").map((line) => line.split(":")[0])).toEqual(["From", "To", "Subject", "Date", "Message-ID", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"]);
    expect(head).toContain("To: <you@example.com>");
    expect(head).toContain('From: "Me Bcc: x@example.com" <me@gmail.example>');
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("Hi ✓");
  });
});
