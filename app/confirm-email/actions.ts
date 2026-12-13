"use server";

import { redirect } from "next/navigation";
import { DEV_PROVIDER_ID } from "@/server/auth/dev-provider";
import { isDevAuthEnabled } from "@/server/auth/provider";
import { SUPABASE_PROVIDER_ID } from "@/server/auth/supabase";
import { updateSupabaseEmail } from "@/server/auth/supabase-admin";
import { confirmEmailChange, emailChangePath, type ConfirmFailure } from "@/modules/identity/email-change";
import { hashInvitationToken } from "@/modules/identity/invitation-tokens";

export interface ConfirmEmailState {
  error?: string;
}

const FAILURES: Record<ConfirmFailure, string> = {
  invalid: "That link is invalid.",
  used: "That link was already used.",
  expired: "That link has expired.",
  in_use: "That email address is in use.",
  unavailable: "That link can't be used.",
};

async function updateAuthEmail(provider: string, subject: string, email: string): Promise<"ok" | "in_use" | "failed"> {
  if (provider === SUPABASE_PROVIDER_ID) return updateSupabaseEmail(subject, email);
  // Local demo logins have no sign-in address of their own.
  return provider === DEV_PROVIDER_ID && isDevAuthEnabled() ? "ok" : "failed";
}

/** Uses an email change link (a POST, never on opening the link, so mail scanners can't use it). */
export async function confirmEmailAction(_previous: ConfirmEmailState, formData: FormData): Promise<ConfirmEmailState> {
  const token = String(formData.get("token") ?? "").slice(0, 64);
  if (!hashInvitationToken(token)) return { error: FAILURES.invalid };
  const result = await confirmEmailChange(token, updateAuthEmail);
  if (!result.ok) return { error: FAILURES[result.failure] };
  redirect(emailChangePath(token));
}
