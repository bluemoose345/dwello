import "server-only";
import { appOrigin } from "@/server/auth/redirects";
import type { AccessContext } from "@/server/authz/policy";
import { inWorkspace } from "@/server/auth/workspace";
import { resendConfig } from "@/server/email/resend";
import { publicAppUrl } from "@/modules/google/service";
import { cancelEmailChange, sendEmailChangeLink, type EmailChangeRequest } from "@/modules/identity/email-change";

export interface EmailChangeState {
  error?: string;
  /** The address the link went to. */
  sent?: string;
  done?: number;
}

/** True when Dwello can send the link (Resend is set up). */
export function canSendEmailChangeLinks(): boolean {
  return resendConfig() !== null;
}

/**
 * After a change is saved: emails the link to the new address. If the email
 * can't be sent, the change is cancelled so no unusable link stays open.
 */
export async function deliverEmailChangeLink(context: AccessContext, request: Extract<EmailChangeRequest, { ok: true }>): Promise<EmailChangeState> {
  const config = resendConfig();
  const origin = publicAppUrl() ?? (await appOrigin());
  const sent = config ? await sendEmailChangeLink(config, request, origin) : false;
  if (!sent) {
    await inWorkspace(context, (tx) => cancelEmailChange(tx, context, request.changeId, "not_sent"));
    return { error: "Email not sent. Try again." };
  }
  return { sent: request.to, done: Date.now() };
}
