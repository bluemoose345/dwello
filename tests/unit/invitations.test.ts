import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { hashInvitationToken, invitationPath, newInvitationToken } from "@/modules/identity/invitation-tokens";
import {
  INVITATION_ERROR_CODES,
  invitationErrorCode,
  invitationErrorMessage,
} from "@/modules/identity/invitation-acceptance";
import { accessScopeLabel } from "@/modules/identity/invitations";

describe("invitation tokens", () => {
  it("issues 256-bit url-safe tokens and stores only their SHA-256 hash", () => {
    const { token, tokenHash } = newInvitationToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(tokenHash).not.toContain(token);
  });

  it("never issues the same token twice", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newInvitationToken().token));
    expect(tokens.size).toBe(200);
  });

  it("rejects anything that cannot be a Dwello token before touching the database", () => {
    for (const value of [undefined, null, 42, "", "short", "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}/`, "../../etc/passwd"]) {
      expect(hashInvitationToken(value)).toBeNull();
    }
    const { token, tokenHash } = newInvitationToken();
    expect(hashInvitationToken(token)).toBe(tokenHash);
    expect(invitationPath(token)).toBe(`/invite/${token}`);
  });
});

describe("invitation errors", () => {
  it("recognises codes raised by identity.redeem_invitation through driver and ORM wrappers", () => {
    const pgError = Object.assign(new Error("invitation_closed"), { code: "P0001" });
    expect(invitationErrorCode(pgError)).toBe("invitation_closed");
    expect(invitationErrorCode(new Error("Failed query", { cause: pgError }))).toBe("invitation_closed");
  });

  it("ignores other database errors and unknown messages", () => {
    expect(invitationErrorCode(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBeNull();
    expect(invitationErrorCode(Object.assign(new Error("something else"), { code: "P0001" }))).toBeNull();
    expect(invitationErrorCode("invitation_closed")).toBeNull();
  });

  it("has wording for every code, without database details", () => {
    for (const code of INVITATION_ERROR_CODES) {
      const message = invitationErrorMessage(code);
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toMatch(/_/);
    }
  });
});

describe("access wording", () => {
  it("describes where a grant applies", () => {
    expect(accessScopeLabel("property_manager", "organization", null)).toBe("All properties");
    expect(accessScopeLabel("property_manager", "property", "5819 Bridge Ave")).toBe("5819 Bridge Ave");
    expect(accessScopeLabel("landlord", "organization", null)).toBe("Properties they own");
    expect(accessScopeLabel("tenant", "organization", null)).toBe("Their own home");
  });
});
