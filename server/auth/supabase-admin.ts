import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { optionalEnv } from "@/server/config/env";
import { getSupabaseConfig, isSupabaseAuthConfigured } from "@/server/config/supabase";

/**
 * Supabase Auth admin access, used for one thing: creating the login of
 * someone accepting an invitation (createUser, which sends no email). It needs
 * the project's secret key in SUPABASE_SECRET_KEY, a server-only, Sensitive
 * Vercel variable. The key never reaches the browser: this module is
 * server-only and the variable has no NEXT_PUBLIC_ prefix.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  const config = getSupabaseConfig();
  const secretKey = optionalEnv("SUPABASE_SECRET_KEY");
  if (!isSupabaseAuthConfigured() || !config || !secretKey) return null;
  return createClient(config.url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** True when new people can accept invitations by choosing a password. */
export function canCreateInvitedAccounts(): boolean {
  return isSupabaseAuthConfigured() && !!optionalEnv("SUPABASE_SECRET_KEY");
}

/**
 * Changes a login's sign-in address once Dwello has confirmed the new one
 * (the person used the link sent to it). Supabase applies admin changes
 * directly and sends no email of its own.
 */
export async function updateSupabaseEmail(subject: string, email: string): Promise<"ok" | "in_use" | "failed"> {
  const admin = getSupabaseAdmin();
  if (!admin) return "failed";
  const { error } = await admin.auth.admin.updateUserById(subject, { email, email_confirm: true });
  if (!error) return "ok";
  if (error.code === "email_exists" || (error.status === 422 && /already/i.test(error.message))) return "in_use";
  console.error("auth: sign-in address not changed", { status: error.status, code: error.code });
  return "failed";
}
