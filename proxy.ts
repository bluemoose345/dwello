import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { AUTH_COOKIE_OPTIONS, getSupabaseConfig, isSupabaseAuthConfigured } from "@/server/config/supabase";

/**
 * Keeps the Supabase session fresh: getClaims() refreshes an expiring access
 * token and the new cookies are written to both the request (so the page
 * being rendered sees them) and the response. This file does not decide who
 * may see what. Pages, API routes and jobs check identity and scope
 * themselves, and deny by default.
 */
export async function proxy(request: NextRequest) {
  const config = getSupabaseConfig();
  if (!config || !isSupabaseAuthConfigured()) return NextResponse.next();

  let response = NextResponse.next({ request });
  const supabase = createServerClient(config.url, config.publishableKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        // Responses that set session cookies must never be cached.
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });

  // Nothing may run between creating the client and getClaims(); see the
  // Supabase SSR guide. The result is not used here.
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|api/health|api/cron|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
