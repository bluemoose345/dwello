import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Google refresh tokens are stored encrypted (AES-256-GCM). The 32-byte key is
 * GOOGLE_TOKEN_KEY (64 hex characters or base64) and never reaches the
 * database. The user id is the additional authenticated data, so a token copied
 * onto another person's row does not decrypt.
 *
 * Layout: version (1 byte) | IV (12) | tag (16) | ciphertext.
 */

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class TokenKeyMissing extends Error {
  constructor() {
    super("GOOGLE_TOKEN_KEY is missing or not 32 bytes.");
  }
}

export function parseTokenKey(value: string | undefined): Buffer | null {
  if (!value) return null;
  const trimmed = value.trim();
  const key = /^[0-9a-f]{64}$/iu.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "base64");
  return key.length === 32 ? key : null;
}

function tokenKey(): Buffer {
  const key = parseTokenKey(process.env.GOOGLE_TOKEN_KEY);
  if (!key) throw new TokenKeyMissing();
  return key;
}

export function encryptToken(token: string, userId: string, key: Buffer = tokenKey()): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(userId, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptToken(sealed: Buffer, userId: string, key: Buffer = tokenKey()): string {
  if (sealed.length <= 1 + IV_BYTES + TAG_BYTES || sealed[0] !== VERSION) throw new Error("Unreadable token.");
  const iv = sealed.subarray(1, 1 + IV_BYTES);
  const tag = sealed.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(userId, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}
