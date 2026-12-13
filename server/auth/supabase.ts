import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { AUTH_COOKIE_OPTIONS, getSupabaseConfig } from "@/server/config/supabase";
import type { IdentityProvider } from "@/server/auth/provider";

export const SUPABASE_PROVIDER_ID = "supabase";

/**
 * A request-scoped Supabase client that reads and writes the session cookies.
 * Create one per request; never share it between requests.
 */
export async function createSupabaseServerClient() {
  const config = getSupabaseConfig();
  if (!config) throw new Error("Supabase Auth is not configured. See .env.example.");
  const cookieStore = await cookies();
  return createServerClient(config.url, config.publishableKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Server Components cannot set cookies. proxy.ts refreshes the
          // session on every request, so a skipped write here is harmless.
        }
      },
    },
  });
}

/**
 * Supabase Auth only proves who someone is. The subject is the Supabase auth
 * user id, verified with getClaims() (JWT signature checked against the
 * project's published keys, never trusted from the cookie alone). Dwello's
 * own users, memberships and role assignments decide what they may do.
 */
export const supabaseIdentityProvider: IdentityProvider = {
  id: SUPABASE_PROVIDER_ID,
  async getSubject() {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.getClaims();
    if (error || !data) return null;
    const { sub, email, is_anonymous: isAnonymous } = data.claims;
    if (typeof sub !== "string" || sub.length === 0 || isAnonymous === true) return null;
    return {
      provider: SUPABASE_PROVIDER_ID,
      subject: sub,
      email: typeof email === "string" && email.length > 0 ? email.trim().toLowerCase() : undefined,
    };
  },
};

/**
 * Checks the signed-in person's password without touching their session
 * cookies (a sensitive change asks for it again). The check makes a session of
 * its own, which is ended at once.
 */
export async function passwordMatches(subject: string, email: string, password: string): Promise<"ok" | "wrong" | "limited"> {
  const config = getSupabaseConfig();
  if (!config) return "wrong";
  const client = createClient(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.user) return error?.status === 429 ? "limited" : "wrong";
  await client.auth.signOut({ scope: "local" });
  return data.user.id === subject ? "ok" : "wrong";
}
