import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { authorizationUrl, googleClientConfig } from "@/server/google/api";
import { FLOW_COOKIE, FLOW_MAX_AGE, FLOW_PATH, newFlow, redirectUri, returnUrl, safeReturnPath, sealFlow } from "@/server/google/oauth-flow";

export const dynamic = "force-dynamic";

/** Starts Connect Google for the signed-in person: Google asks them to allow Gmail sending and the Dwello calendar. */
export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/sign-in", request.url));
  const back = safeReturnPath(request.nextUrl.searchParams.get("return"));
  const config = googleClientConfig();
  if (!config) return NextResponse.redirect(returnUrl(request.url, back, "unavailable"));

  const flow = newFlow(user.id, back);
  const response = NextResponse.redirect(authorizationUrl(config, { redirectUri: await redirectUri(), state: flow.state, codeChallenge: flow.challenge }));
  response.cookies.set(FLOW_COOKIE, sealFlow(flow), {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: FLOW_PATH,
    maxAge: FLOW_MAX_AGE,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
