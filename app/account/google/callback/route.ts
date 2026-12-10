import { NextResponse, after, type NextRequest } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { CALENDAR_SCOPE, GMAIL_SEND_SCOPE, exchangeCode, googleClientConfig, revokeToken } from "@/server/google/api";
import { FLOW_COOKIE, FLOW_PATH, openFlow, redirectUri, returnUrl, sameState } from "@/server/google/oauth-flow";
import { connectGoogle, googleDeps, syncCalendar } from "@/modules/google/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Google sends the person back here. Accepted only with this browser's own
 * flow cookie, for the same signed-in person, with a matching state; the code
 * is traded with the PKCE verifier. The cookie is cleared either way.
 */
export async function GET(request: NextRequest) {
  const flow = openFlow(request.cookies.get(FLOW_COOKIE)?.value);
  const user = await getCurrentUser();
  const finish = (path: string, outcome?: "failed" | "unavailable") => {
    const response = NextResponse.redirect(returnUrl(request.url, path, outcome));
    response.cookies.set(FLOW_COOKIE, "", { httpOnly: true, sameSite: "lax", path: FLOW_PATH, maxAge: 0 });
    response.headers.set("cache-control", "no-store");
    return response;
  };
  if (!user) return finish("/sign-in");
  if (!flow || flow.userId !== user.id || !sameState(flow.state, request.nextUrl.searchParams.get("state"))) return finish("/workspaces", "failed");

  const params = request.nextUrl.searchParams;
  // The person pressed Cancel at Google: nothing to show.
  if (params.get("error") === "access_denied") return finish(flow.returnTo);
  const code = params.get("code");
  const config = googleClientConfig();
  const deps = googleDeps();
  if (!config || !deps) return finish(flow.returnTo, "unavailable");
  if (!code || params.get("error")) return finish(flow.returnTo, "failed");

  try {
    const account = await exchangeCode(config, { code: code.slice(0, 2000), codeVerifier: flow.verifier, redirectUri: await redirectUri() });
    if (!account.scopes.includes(GMAIL_SEND_SCOPE) && !account.scopes.includes(CALENDAR_SCOPE)) {
      // Neither box ticked: nothing to keep.
      await revokeToken(account.refreshToken).catch(() => undefined);
      return finish(flow.returnTo, "failed");
    }
    await connectGoogle(user.id, account, deps);
  } catch (error) {
    console.error("google: connect failed", { error: error instanceof Error ? error.message : "unknown" });
    return finish(flow.returnTo, "failed");
  }
  after(async () => {
    try {
      await syncCalendar(user.id, deps);
    } catch (error) {
      console.error("google: first sync failed", { error: error instanceof Error ? error.message : "unknown" });
    }
  });
  return finish(flow.returnTo);
}
