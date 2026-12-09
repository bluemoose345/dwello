import { createHash, randomBytes } from "node:crypto";

/**
 * Invitation link tokens: 32 random bytes (256 bits), base64url encoded, so
 * guessing one is not feasible and no rate limit is needed to protect them.
 * Only the SHA-256 hash is stored, so a copy of the database cannot be turned
 * back into working links.
 */
export const INVITATION_TOKEN_BYTES = 32;
export const INVITATION_LIFETIME_DAYS = 7;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export function newInvitationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(INVITATION_TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: digest(token) };
}

/** The stored hash for a token from a link, or null when it cannot be a Dwello token. */
export function hashInvitationToken(token: unknown): string | null {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
  return digest(token);
}

export function invitationPath(token: string): string {
  return `/invite/${token}`;
}

function digest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
