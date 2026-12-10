import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { GMAIL_SEND_SCOPE, GoogleAccessRevoked } from "@/server/google/api";
import { headerText, mimeMessage, type OutgoingEmail } from "@/server/google/mime";
import { decryptToken } from "@/server/google/token-crypto";
import { googleDeps, type GoogleDeps } from "@/modules/google/service";

/**
 * Email sent from the person's own Gmail (spec 10), only when they press Send.
 * The recipient always comes from Dwello's records (an invitation, a
 * contractor), never from free text, so Dwello can't be used to mail anyone
 * else. Plain text, UTF-8.
 */

export type { OutgoingEmail };

export type SendOutcome = { ok: true } | { ok: false; error: string };

const MAX_SUBJECT = 200;
const MAX_TEXT = 20_000;
const address = z.email().max(320);

type SenderRow = { google_email: string; scopes: string[]; refresh_token: Buffer; status: "active" | "revoked"; display_name: string | null };

async function sender(userId: string, database?: Database): Promise<SenderRow | null> {
  const result = await withScope(
    { userId },
    (tx) =>
      tx.execute<SenderRow>(sql`
        select g.google_email, g.scopes, g.refresh_token, g.status, p.display_name
        from identity.google_connections g left join identity.user_profiles p on p.user_id = g.user_id
        where g.user_id = ${userId}::uuid`),
    database,
  );
  return result.rows[0] ?? null;
}

/** Whether the person can send from their Gmail right now (Google set up, connected, Gmail granted, not revoked). */
export async function canSendGmail(userId: string, deps: GoogleDeps | null = googleDeps(), database?: Database): Promise<boolean> {
  if (!deps) return false;
  const row = await sender(userId, database);
  return Boolean(row && row.status === "active" && row.scopes.includes(GMAIL_SEND_SCOPE));
}

/** Sends one email from the person's own Gmail. Never throws for Google failures. */
export async function sendAsUser(userId: string, email: OutgoingEmail, deps: GoogleDeps | null = googleDeps(), database?: Database): Promise<SendOutcome> {
  if (!address.safeParse(email.to).success) return { ok: false, error: "Email address isn't valid." };
  const subject = headerText(email.subject);
  if (!subject || subject.length > MAX_SUBJECT) return { ok: false, error: "Enter a subject." };
  if (!email.text.trim() || email.text.length > MAX_TEXT) return { ok: false, error: "Enter a message." };
  if (!deps) return { ok: false, error: "Google isn't set up." };
  const row = await sender(userId, database);
  if (!row || row.status !== "active" || !row.scopes.includes(GMAIL_SEND_SCOPE)) return { ok: false, error: "Connect Gmail first." };

  try {
    let refreshToken: string;
    try {
      refreshToken = decryptToken(row.refresh_token, userId);
    } catch {
      throw new GoogleAccessRevoked();
    }
    const accessToken = await deps.refresh(refreshToken);
    await deps.sendMail(accessToken, mimeMessage({ email: row.google_email, name: row.display_name }, { ...email, subject }));
    return { ok: true };
  } catch (error) {
    if (error instanceof GoogleAccessRevoked) {
      await withScope(
        { userId },
        (tx) => tx.execute(sql`update identity.google_connections set status = 'revoked', sync_error = 'Google access was removed.' where user_id = ${userId}::uuid`),
        database,
      );
      return { ok: false, error: "Google access was removed. Reconnect Google." };
    }
    console.error("google: email not sent", { error: error instanceof Error ? error.message : "unknown" });
    return { ok: false, error: "Email not sent. Try again." };
  }
}
