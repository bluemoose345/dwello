import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { recordAudit } from "@/server/audit/record";
import { ResendError, resendConfig, sendWithResend, type ResendConfig } from "@/server/email/resend";
import { headerText } from "@/server/google/mime";
import { canSendGmail, sendAsUser, type OutgoingEmail, type SendOutcome } from "@/modules/google/mail";
import { googleDeps, type GoogleDeps } from "@/modules/google/service";
import { APP_NAME } from "@/server/config/brand";

/**
 * Every email a person sends from Dwello (spec 10), only on their own click or
 * their own daily email. From their own Gmail when they've connected it;
 * otherwise from Dwello's address through Resend, as "Name via Dwello" with
 * replies going to the person's own sign-in address. The recipient always
 * comes from Dwello's records, never from free text.
 */

export type { OutgoingEmail, SendOutcome };
export type EmailRoute = "gmail" | "dwello";

const MAX_SUBJECT = 200;
const MAX_TEXT = 20_000;
const address = z.email().max(320);

export interface EmailDeps {
  google: GoogleDeps | null;
  resend: ResendConfig | null;
  fetch?: typeof fetch;
}

export function emailDeps(): EmailDeps {
  return { google: googleDeps(), resend: resendConfig() };
}

/** How the person's email would go right now, or null when it can't. */
export async function emailRoute(userId: string, deps: EmailDeps = emailDeps(), database?: Database): Promise<EmailRoute | null> {
  if (await canSendGmail(userId, deps.google, database)) return "gmail";
  return deps.resend ? "dwello" : null;
}

export async function canSendEmail(userId: string, deps: EmailDeps = emailDeps(), database?: Database): Promise<boolean> {
  return (await emailRoute(userId, deps, database)) !== null;
}

/** The person's own sign-in address and name (self scope). */
export async function ownAddress(userId: string, database?: Database): Promise<{ email: string; name: string | null } | null> {
  const result = await withScope(
    { userId },
    (tx) =>
      tx.execute<{ email: string; display_name: string | null }>(sql`
        select u.email, p.display_name from identity.users u left join identity.user_profiles p on p.user_id = u.id where u.id = ${userId}::uuid`),
    database,
  );
  const row = result.rows[0];
  return row ? { email: row.email, name: row.display_name } : null;
}

/** Sends one email for the person. Never throws for provider failures. */
export async function sendEmail(userId: string, email: OutgoingEmail, deps: EmailDeps = emailDeps(), database?: Database): Promise<SendOutcome> {
  if (!address.safeParse(email.to).success) return { ok: false, error: "Email address isn't valid." };
  const subject = headerText(email.subject);
  if (!subject || subject.length > MAX_SUBJECT) return { ok: false, error: "Enter a subject." };
  if (!email.text.trim() || email.text.length > MAX_TEXT) return { ok: false, error: "Enter a message." };

  const route = await emailRoute(userId, deps, database);
  if (route === "gmail") return sendAsUser(userId, { ...email, subject }, deps.google, database);
  if (route !== "dwello" || !deps.resend) return { ok: false, error: "Email isn't set up." };
  const sender = await ownAddress(userId, database);
  if (!sender) return { ok: false, error: "Email not sent. Try again." };
  try {
    await sendWithResend(deps.resend, { fromName: sender.name, replyTo: sender.email, to: email.to, toName: email.toName, subject, text: email.text }, deps.fetch);
    return { ok: true };
  } catch (error) {
    console.error("email: not sent through Resend", { status: error instanceof ResendError ? error.status : null });
    return { ok: false, error: "Email not sent. Try again." };
  }
}

/** One test email per person every few minutes, so the shared daily sending limit can't be used up. */
export const TEST_EMAIL_MINUTES = 5;
const TEST_EMAIL_ACTION = "email.test_sent";

/**
 * Send Test on the Account page: a short email to the person's own sign-in
 * address, by the same route as their other emails. Nobody else is emailed.
 * Each send is in the workspace's audit log, which also sets the limit.
 */
export async function sendTestEmail(userId: string, organizationId: string, deps: EmailDeps = emailDeps(), database?: Database): Promise<SendOutcome> {
  if (!(await emailRoute(userId, deps, database))) return { ok: false, error: "Email isn't set up." };
  const own = await ownAddress(userId, database);
  if (!own) return { ok: false, error: "Email not sent. Try again." };
  const recent = await withScope(
    { userId, organizationId },
    (tx) =>
      tx.execute(sql`
        select 1 from audit.audit_logs
        where organization_id = ${organizationId}::uuid and actor_user_id = ${userId}::uuid and action = ${TEST_EMAIL_ACTION} and outcome = 'success'
          and occurred_at > now() - make_interval(mins => ${TEST_EMAIL_MINUTES})
        limit 1`),
    database,
  );
  if (recent.rows.length > 0) return { ok: false, error: "Wait a few minutes, then try again." };
  const sent = await sendEmail(userId, { to: own.email, toName: own.name, subject: `${APP_NAME} Test`, text: `Email from ${APP_NAME} is working.` }, deps, database);
  // Only a sent test counts against the limit.
  await withScope(
    { userId, organizationId },
    (tx) => recordAudit(tx, { organizationId, actorUserId: userId, action: TEST_EMAIL_ACTION, resourceType: "user", resourceId: userId, outcome: sent.ok ? "success" : "failure" }),
    database,
  );
  return sent;
}
