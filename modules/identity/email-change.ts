import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { AccessContext } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import type { Database } from "@/server/db/client";
import { withAnonymousScope, type Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { APP_NAME } from "@/server/config/brand";
import { ResendError, sendWithResend, type ResendConfig } from "@/server/email/resend";
import { hashInvitationToken, newInvitationToken } from "@/modules/identity/invitation-tokens";
import { findMember, loadMemberEditRights } from "@/modules/identity/member-profile";
import { EMAIL_CHANGE_LIFETIME_HOURS, emailChanges, userProfiles, users } from "@/modules/identity/schema";

/**
 * Changing an email address (spec 3: verified email). The person asks on
 * their Account page, or a manager asks on the member page (see
 * memberEditRights). Either way a link goes to the new address only, and
 * nothing changes until that link is used, so a typo can't lock anyone out.
 * Links are random 32-byte tokens like invitation links; only the hash is kept.
 */

/** Requests one person can make per hour in a workspace, so the shared sending limit can't be used up. */
export const EMAIL_CHANGE_REQUESTS_PER_HOUR = 5;

const emailInput = z.string().trim().toLowerCase().pipe(z.email().max(320));

export type EmailChangeRequest =
  | { ok: true; changeId: string; token: string; to: string; toName: string | null; expiresAt: Date }
  | { ok: false; error: AppError };

export interface PendingEmailChange {
  id: string;
  newEmail: string;
}

export function emailChangePath(token: string): string {
  return `/confirm-email/${token}`;
}

/** The plain-text email with the link, sent to the new address only. */
export function emailChangeMessage(input: { origin: string; token: string; toName: string | null }): { subject: string; text: string } {
  const greeting = input.toName ? `Hi ${input.toName},` : "Hi,";
  return {
    subject: `Confirm Your ${APP_NAME} Email`,
    text: [
      greeting,
      "",
      `Open this link to use this email address for ${APP_NAME}:`,
      `${input.origin}${emailChangePath(input.token)}`,
      "",
      `The link works for ${EMAIL_CHANGE_LIFETIME_HOURS} hours. If you weren't expecting it, ignore this email.`,
    ].join("\n"),
  };
}

/** Sends the link from Dwello's own address. Never throws for provider failures. */
export async function sendEmailChangeLink(
  config: ResendConfig,
  request: { token: string; to: string; toName: string | null },
  origin: string,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  const message = emailChangeMessage({ origin, token: request.token, toName: request.toName });
  try {
    await sendWithResend(config, { fromName: null, replyTo: null, to: request.to, toName: request.toName, ...message }, fetchImpl);
    return true;
  } catch (error) {
    console.error("email: change link not sent", { status: error instanceof ResendError ? error.status : null });
    return false;
  }
}

/** The person's own email change. */
export async function requestOwnEmailChange(tx: Transaction, context: AccessContext, newEmail: string, now: Date = new Date()): Promise<EmailChangeRequest> {
  return createEmailChange(tx, context, context.userId, newEmail, now);
}

/** A manager's change of a member's email address. */
export async function requestMemberEmailChange(
  tx: Transaction,
  context: AccessContext,
  input: { membershipId: string; newEmail: string },
  now: Date = new Date(),
): Promise<EmailChangeRequest> {
  const member = await findMember(tx, context, input.membershipId);
  if (member.userId === context.userId) return { ok: false, error: forbidden("Change your own email on your Account page.") };
  const rights = await loadMemberEditRights(tx, context, member);
  if (!rights.profile) {
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "user.email_change_requested",
      resourceType: "user",
      resourceId: member.userId,
      outcome: "denied",
      details: { membershipId: member.membershipId },
    });
    return { ok: false, error: forbidden("You can't change this person's email.") };
  }
  return createEmailChange(tx, context, member.userId, input.newEmail, now);
}

async function createEmailChange(tx: Transaction, context: AccessContext, userId: string, rawEmail: string, now: Date): Promise<EmailChangeRequest> {
  const parsed = emailInput.safeParse(rawEmail);
  if (!parsed.success) throw validationFailed("Enter an email address.", { field: "newEmail" });
  const newEmail = parsed.data;

  const [person] = await tx
    .select({ email: users.email, name: userProfiles.displayName })
    .from(users)
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
    .where(eq(users.id, userId));
  if (!person) throw notFoundError("Member not found.");
  if (person.email === newEmail) throw validationFailed("That's the current email address.", { field: "newEmail" });
  // Members of this workspace only; the confirm step checks every account.
  const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, newEmail));
  if (taken) throw validationFailed("That email address is in use.", { field: "newEmail" });

  const recent = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from identity.email_changes
    where requested_by = ${context.userId}::uuid and created_at > ${now.toISOString()}::timestamptz - interval '1 hour'`);
  if ((recent.rows[0]?.count ?? 0) >= EMAIL_CHANGE_REQUESTS_PER_HOUR) throw validationFailed("Wait a few minutes, then try again.");

  // A new link replaces any earlier one for this person.
  await tx
    .update(emailChanges)
    .set({ cancelledAt: now })
    .where(and(eq(emailChanges.userId, userId), isNull(emailChanges.confirmedAt), isNull(emailChanges.cancelledAt)));

  const { token, tokenHash } = newInvitationToken();
  const expiresAt = new Date(now.getTime() + EMAIL_CHANGE_LIFETIME_HOURS * 3600_000);
  const [change] = await tx
    .insert(emailChanges)
    .values({ organizationId: context.organization.id, userId, newEmail, tokenHash, requestedBy: context.userId, expiresAt, createdAt: now })
    .returning({ id: emailChanges.id });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "user.email_change_requested",
    resourceType: "user",
    resourceId: userId,
    outcome: "success",
    details: { emailChangeId: change!.id, self: userId === context.userId },
  });
  return { ok: true, changeId: change!.id, token, to: newEmail, toName: person.name, expiresAt };
}

/** Wrong passwords allowed per person in 15 minutes before asking them to wait. */
export const EMAIL_CHANGE_PASSWORD_TRIES = 5;
const PASSWORD_FAILED = "user.email_change_password_failed";

export async function tooManyPasswordFailures(tx: Transaction, context: AccessContext): Promise<boolean> {
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from audit.audit_logs
    where organization_id = ${context.organization.id}::uuid and actor_user_id = ${context.userId}::uuid
      and action = ${PASSWORD_FAILED} and occurred_at > now() - interval '15 minutes'`);
  return (result.rows[0]?.count ?? 0) >= EMAIL_CHANGE_PASSWORD_TRIES;
}

export async function recordPasswordFailure(tx: Transaction, context: AccessContext): Promise<void> {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: PASSWORD_FAILED,
    resourceType: "user",
    resourceId: context.userId,
    outcome: "denied",
  });
}

/** The open change for a person in this workspace, if any. */
export async function pendingEmailChange(tx: Transaction, userId: string, now: Date = new Date()): Promise<PendingEmailChange | null> {
  const [row] = await tx
    .select({ id: emailChanges.id, newEmail: emailChanges.newEmail })
    .from(emailChanges)
    .where(and(eq(emailChanges.userId, userId), isNull(emailChanges.confirmedAt), isNull(emailChanges.cancelledAt), gt(emailChanges.expiresAt, now)));
  return row ?? null;
}

/** Stops a link from working: the person's own, or a member's the viewer may change. */
export async function cancelEmailChange(tx: Transaction, context: AccessContext, changeId: string, reason: "cancelled" | "not_sent" = "cancelled"): Promise<{ ok: true } | { ok: false; error: AppError }> {
  if (!z.uuid().safeParse(changeId).success) throw notFoundError("Change not found.");
  const [change] = await tx
    .select({ id: emailChanges.id, userId: emailChanges.userId })
    .from(emailChanges)
    .where(and(eq(emailChanges.id, changeId), isNull(emailChanges.confirmedAt), isNull(emailChanges.cancelledAt)));
  if (!change) throw notFoundError("Change not found.");
  if (change.userId !== context.userId) {
    const membership = await tx.execute<{ id: string }>(sql`
      select id from identity.organization_memberships where organization_id = ${context.organization.id}::uuid and user_id = ${change.userId}::uuid`);
    const membershipId = membership.rows[0]?.id;
    const rights = membershipId ? await loadMemberEditRights(tx, context, await findMember(tx, context, membershipId)) : null;
    if (!rights?.profile) return { ok: false, error: forbidden("You can't change this person's email.") };
  }
  await tx.update(emailChanges).set({ cancelledAt: new Date() }).where(eq(emailChanges.id, change.id));
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "user.email_change_cancelled",
    resourceType: "user",
    resourceId: change.userId,
    outcome: "success",
    details: { emailChangeId: change.id, reason },
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The link (no workspace: the person opening it may not be signed in)
// ---------------------------------------------------------------------------

export type EmailChangeState = "open" | "confirmed" | "cancelled" | "expired";

export async function lookupEmailChange(token: string, database?: Database): Promise<{ newEmail: string; state: EmailChangeState } | null> {
  const tokenHash = hashInvitationToken(token);
  if (!tokenHash) return null;
  const result = await withAnonymousScope(
    (tx) => tx.execute<{ new_email: string; state: EmailChangeState }>(sql`select new_email, state from identity.lookup_email_change(${tokenHash})`),
    database,
  );
  const row = result.rows[0];
  return row ? { newEmail: row.new_email, state: row.state } : null;
}

export type ConfirmFailure = "invalid" | "used" | "expired" | "in_use" | "unavailable";
export type AuthEmailUpdate = (provider: string, subject: string, email: string) => Promise<"ok" | "in_use" | "failed">;

const CONFIRM_ERRORS: Record<string, ConfirmFailure> = {
  email_change_not_found: "invalid",
  email_change_cancelled: "invalid",
  email_change_used: "used",
  email_change_expired: "expired",
  email_in_use: "in_use",
  account_unavailable: "unavailable",
  not_allowed: "unavailable",
};

class AuthRefused extends Error {
  constructor(readonly failure: ConfirmFailure) {
    super(failure);
  }
}

/**
 * Uses a link: switches Dwello's address and the sign-in address together.
 * The identity provider is changed inside the database transaction, so if it
 * refuses (for example, another login already has that address) nothing changes.
 */
export async function confirmEmailChange(
  token: string,
  updateAuthEmail: AuthEmailUpdate,
  database?: Database,
): Promise<{ ok: true; email: string } | { ok: false; failure: ConfirmFailure }> {
  const tokenHash = hashInvitationToken(token);
  if (!tokenHash) return { ok: false, failure: "invalid" };
  try {
    const email = await withAnonymousScope(async (tx) => {
      const result = await tx.execute<{ user_id: string; auth_provider: string | null; auth_subject: string | null; new_email: string }>(
        sql`select user_id, auth_provider, auth_subject, new_email from identity.confirm_email_change(${tokenHash})`,
      );
      const row = result.rows[0];
      if (!row) throw new AuthRefused("invalid");
      if (row.auth_provider && row.auth_subject) {
        const outcome = await updateAuthEmail(row.auth_provider, row.auth_subject, row.new_email);
        if (outcome !== "ok") throw new AuthRefused(outcome === "in_use" ? "in_use" : "unavailable");
      }
      return row.new_email;
    }, database);
    return { ok: true, email };
  } catch (error) {
    if (error instanceof AuthRefused) return { ok: false, failure: error.failure };
    const code = databaseErrorCode(error);
    if (code && CONFIRM_ERRORS[code]) return { ok: false, failure: CONFIRM_ERRORS[code] };
    throw error;
  }
}

function databaseErrorCode(error: unknown): string | null {
  for (let current: unknown = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause) {
    const { code, message } = current as { code?: unknown; message?: unknown };
    if (code === "P0001" && typeof message === "string") return message;
  }
  return null;
}
