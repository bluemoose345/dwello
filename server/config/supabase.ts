import { optionalEnv } from "@/server/config/env";
import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * Supabase Auth settings. The URL and publishable key are public values (they
 * identify the project, they grant nothing on their own); the secret key is
 * never read here.
 */
export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

export function getSupabaseConfig(): SupabaseConfig | null {
  const url = optionalEnv("NEXT_PUBLIC_SUPABASE_URL");
  const publishableKey = optionalEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (!url || !publishableKey) return null;
  return { url, publishableKey };
}

/** True when AUTH_PROVIDER=supabase and the project URL and key are present. */
export function isSupabaseAuthConfigured(): boolean {
  return optionalEnv("AUTH_PROVIDER") === "supabase" && getSupabaseConfig() !== null;
}

/**
 * Session cookies are HttpOnly (spec 12.3): Dwello never reads them in the
 * browser, so script cannot steal them. SameSite=Lax plus the server action
 * origin check covers CSRF; Secure everywhere except local http development.
 */
export const AUTH_COOKIE_OPTIONS: CookieOptionsWithName = {
  path: "/",
  sameSite: "lax",
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
};
