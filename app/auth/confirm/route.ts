import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { getAuthMode } from "@/server/auth/provider";
import { createSupabaseServerClient } from "@/server/auth/supabase";
import { safeNextPath } from "@/server/auth/redirects";

/** Link types Dwello accepts from Supabase Auth emails. Sign-up links are not used: Dwello is invite-only. */
const ACCEPTED_TYPES = new Set<EmailOtpType>(["recovery"]);

/**
 * Landing point for links in Supabase Auth emails. Accepts either a one-time
 * token hash (works on any device) or a PKCE code (works in the browser that
 * asked for the email), turns it into a session, then continues to `next`.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const failure = new URL("/sign-in?notice=link-invalid", url.origin);
  if (getAuthMode() !== "supabase") return NextResponse.redirect(failure, 303);

  const next = safeNextPath(url.searchParams.get("next"));
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const code = url.searchParams.get("code");
  const supabase = await createSupabaseServerClient();

  let verified = false;
  if (tokenHash && type && ACCEPTED_TYPES.has(type)) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    verified = !error;
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    verified = !error;
  }

  const response = NextResponse.redirect(verified ? new URL(next, url.origin) : failure, 303);
  response.headers.set("cache-control", "private, no-store");
  return response;
}
