import "server-only";
import { createSupabaseServerClient } from "@/server/auth/supabase";

/** How long after opening a reset link the person may choose a new password. */
export const RECOVERY_WINDOW_SECONDS = 15 * 60;

export interface RecoverySession {
  subject: string;
  email: string | undefined;
}

/**
 * A session counts as a password-recovery session only if it was created from
 * a reset link in the last few minutes. An ordinary signed-in session cannot
 * change the password here, so a stolen session alone cannot take over the
 * account.
 */
export async function getRecoverySession(now: number = Date.now()): Promise<RecoverySession | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data) return null;
  const { sub, email, amr } = data.claims;
  if (typeof sub !== "string" || !isRecentRecovery(amr, now)) return null;
  return { subject: sub, email: typeof email === "string" ? email : undefined };
}

export function isRecentRecovery(amr: unknown, now: number): boolean {
  if (!Array.isArray(amr)) return false;
  const nowSeconds = Math.floor(now / 1000);
  return amr.some((entry: unknown) => {
    if (!entry || typeof entry !== "object") return false;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    return (
      (method === "recovery" || method === "otp") &&
      typeof timestamp === "number" &&
      timestamp <= nowSeconds + 60 &&
      nowSeconds - timestamp <= RECOVERY_WINDOW_SECONDS
    );
  });
}
