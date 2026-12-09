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
