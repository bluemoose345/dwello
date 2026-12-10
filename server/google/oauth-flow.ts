import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appOrigin, safeNextPath } from "@/server/auth/redirects";
import { publicAppUrl } from "@/modules/google/service";

/**
 * The browser side of Connect Google: a short-lived, HTTP-only cookie holds
 * the state, the PKCE verifier, who started it and where to return, so the
 * callback only accepts the answer to a request this browser made for this
 * signed-in person.
 */

export const FLOW_COOKIE = "dwello_google";
export const FLOW_PATH = "/account/google";
export const FLOW_MAX_AGE = 600;

export interface FlowState {
  state: string;
  verifier: string;
  userId: string;
  returnTo: string;
}

/** Only workspace pages; anything else returns to the workspace list. */
export function safeReturnPath(value: unknown): string {
  const path = safeNextPath(value, "/workspaces");
  return path.startsWith("/o/") ? path : "/workspaces";
}

export function newFlow(userId: string, returnTo: string): FlowState & { challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return {
    state: randomBytes(24).toString("base64url"),
    verifier,
    userId,
    returnTo,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

export function sealFlow(flow: FlowState): string {
  return Buffer.from(JSON.stringify([flow.state, flow.verifier, flow.userId, flow.returnTo]), "utf8").toString("base64url");
}

export function openFlow(value: string | undefined): FlowState | null {
  if (!value || value.length > 2000) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 4 || !parsed.every((part) => typeof part === "string")) return null;
    const [state, verifier, userId, returnTo] = parsed as string[];
    return { state: state!, verifier: verifier!, userId: userId!, returnTo: safeReturnPath(returnTo) };
  } catch {
    return null;
  }
}

export function sameState(expected: string, received: string | null): boolean {
  if (!received) return false;
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(received).digest();
  return timingSafeEqual(a, b);
}

/** Must match an Authorized Redirect URI of the Google OAuth client exactly. */
export async function redirectUri(): Promise<string> {
  return `${publicAppUrl() ?? (await appOrigin())}${FLOW_PATH}/callback`;
}

/** Back to the page that started it, with ?google=<outcome> when there is something to show. */
export function returnUrl(origin: string, path: string, outcome?: "failed" | "unavailable"): URL {
  const url = new URL(path, origin);
  if (outcome) url.searchParams.set("google", outcome);
  return url;
}
