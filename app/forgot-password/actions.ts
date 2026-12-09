"use server";

import { z } from "zod";
import { getAuthMode } from "@/server/auth/provider";
import { createSupabaseServerClient } from "@/server/auth/supabase";
import { appOrigin } from "@/server/auth/redirects";

export interface ResetRequestState {
  sent?: boolean;
  error?: string;
}

const emailInput = z.string().trim().toLowerCase().email().max(320);

/**
 * Asks Supabase Auth to email a reset link. The answer is the same whether or
 * not an account exists, so the form cannot be used to discover accounts.
 */
export async function requestPasswordReset(_previous: ResetRequestState, formData: FormData): Promise<ResetRequestState> {
  if (getAuthMode() !== "supabase") return { error: "Password reset isn't available yet." };
  const parsed = emailInput.safeParse(formData.get("email"));
  if (!parsed.success) return { error: "Enter the email address you sign in with." };

  const supabase = await createSupabaseServerClient();
  const origin = await appOrigin();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data, {
    redirectTo: `${origin}/auth/confirm?next=/reset-password`,
  });
  if (error?.status === 429) return { error: "Too many requests. Wait a few minutes, then try again." };
  return { sent: true };
}
