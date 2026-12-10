import { optionalEnv } from "@/server/config/env";
import { parseTokenKey } from "@/server/google/token-crypto";

/**
 * Google OAuth, Calendar and Gmail over plain HTTPS. Each person connects their
 * own Google account; Dwello asks only for:
 * - gmail.send: send email as them, when they press Send (no reading mail);
 * - calendar.app.created: a separate "Dwello" calendar it creates and fills
 *   (it can't see or change their other calendars).
 */

export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const GOOGLE_SCOPES = ["openid", "email", GMAIL_SEND_SCOPE, CALENDAR_SCOPE] as const;

const TIMEOUT_MS = 15_000;

export interface GoogleClientConfig {
  clientId: string;
  clientSecret: string;
}

/** The OAuth client, when Google is set up (client id, secret and token key all present). */
export function googleClientConfig(): GoogleClientConfig | null {
  const clientId = optionalEnv("GOOGLE_CLIENT_ID");
  const clientSecret = optionalEnv("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret || !parseTokenKey(process.env.GOOGLE_TOKEN_KEY)) return null;
  return { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
}

/** Test runs point every Google endpoint at a local fake; only loopback http origins are honored. */
function origins() {
  const test = optionalEnv("GOOGLE_TEST_ORIGIN");
  if (test && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/u.test(test)) {
    return { accounts: test, oauth: test, api: test, gmail: test };
  }
  return {
    accounts: "https://accounts.google.com",
    oauth: "https://oauth2.googleapis.com",
    api: "https://www.googleapis.com",
    gmail: "https://gmail.googleapis.com",
  };
}

export class GoogleError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
  ) {
    super(`Google request failed (${status} ${reason}).`);
  }
}

/** Google refused the refresh token: the person removed Dwello's access or it expired. */
export class GoogleAccessRevoked extends GoogleError {
  constructor() {
    super(400, "invalid_grant");
  }
}

async function call(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
}

async function failure(response: Response): Promise<GoogleError> {
  let reason = "error";
  try {
    const body = (await response.json()) as { error?: string | { status?: string; errors?: { reason?: string }[] } };
    if (typeof body.error === "string") reason = body.error;
    else if (body.error) reason = body.error.errors?.[0]?.reason ?? body.error.status ?? reason;
  } catch {
    // Not JSON.
  }
  if (response.status === 400 && reason === "invalid_grant") return new GoogleAccessRevoked();
  return new GoogleError(response.status, reason.slice(0, 60));
}

export function authorizationUrl(config: GoogleClientConfig, input: { redirectUri: string; state: string; codeChallenge: string }): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    // A refresh token is only issued with fresh consent.
    prompt: "consent",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${origins().accounts}/o/oauth2/v2/auth?${params.toString()}`;
}

export interface ConnectedAccount {
  refreshToken: string;
  accessToken: string;
  scopes: string[];
  subject: string;
  email: string;
}

function decodeIdToken(idToken: string): Record<string, unknown> {
  const payload = idToken.split(".")[1];
  if (!payload) throw new GoogleError(502, "bad_id_token");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

/**
 * Trades the authorization code (with its PKCE verifier) for tokens. The ID
 * token comes straight from Google's token endpoint over TLS, so its claims
 * are taken as issued (OpenID Connect Core 3.1.3.7); audience and issuer are
 * still checked.
 */
export async function exchangeCode(config: GoogleClientConfig, input: { code: string; codeVerifier: string; redirectUri: string }): Promise<ConnectedAccount> {
  const response = await call(`${origins().oauth}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: input.code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: input.redirectUri,
      grant_type: "authorization_code",
      code_verifier: input.codeVerifier,
    }),
  });
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { access_token?: string; refresh_token?: string; scope?: string; id_token?: string };
  if (!body.access_token || !body.refresh_token || !body.id_token) throw new GoogleError(502, "missing_tokens");
  const claims = decodeIdToken(body.id_token);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (!audience.includes(config.clientId) || !issuerOk || typeof claims.sub !== "string" || typeof claims.email !== "string") {
    throw new GoogleError(502, "bad_id_token");
  }
  return {
    refreshToken: body.refresh_token,
    accessToken: body.access_token,
    scopes: (body.scope ?? "").split(" ").filter(Boolean),
    subject: claims.sub,
    email: claims.email.toLowerCase(),
  };
}

export async function refreshAccessToken(config: GoogleClientConfig, refreshToken: string): Promise<string> {
  const response = await call(`${origins().oauth}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
  });
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) throw new GoogleError(502, "missing_tokens");
  return body.access_token;
}

/** Revokes the grant at Google (best effort: an already revoked token is fine). */
export async function revokeToken(token: string): Promise<void> {
  const response = await call(`${origins().oauth}/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  });
  if (!response.ok && response.status !== 400) throw await failure(response);
}

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

export interface CalendarEventBody {
  summary: string;
  location?: string;
  description?: string;
  start: { date: string } | { dateTime: string; timeZone: string };
  end: { date: string } | { dateTime: string; timeZone: string };
  transparency: "opaque" | "transparent";
  source?: { title: string; url: string };
}

function calendarUrl(path: string): string {
  return `${origins().api}/calendar/v3${path}`;
}

const json = (accessToken: string) => ({ authorization: `Bearer ${accessToken}`, "content-type": "application/json" });

export async function createCalendar(accessToken: string, summary: string, timeZone: string): Promise<string> {
  const response = await call(calendarUrl("/calendars"), { method: "POST", headers: json(accessToken), body: JSON.stringify({ summary, timeZone }) });
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { id?: string };
  if (!body.id) throw new GoogleError(502, "missing_calendar");
  return body.id;
}

/** Deletes the Dwello calendar and every event on it; already gone is fine. */
export async function deleteCalendar(accessToken: string, calendarId: string): Promise<void> {
  const response = await call(calendarUrl(`/calendars/${encodeURIComponent(calendarId)}`), { method: "DELETE", headers: json(accessToken) });
  if (!response.ok && response.status !== 404 && response.status !== 410) throw await failure(response);
}

/**
 * Creates or updates one event under a fixed id, so a repeat or a race never
 * makes a duplicate: an update of a missing event inserts it, and an insert of
 * an id that exists (or was deleted) updates it instead.
 */
export async function putEvent(accessToken: string, calendarId: string, eventId: string, body: CalendarEventBody, known: boolean): Promise<void> {
  const events = calendarUrl(`/calendars/${encodeURIComponent(calendarId)}/events`);
  const update = () => call(`${events}/${eventId}`, { method: "PUT", headers: json(accessToken), body: JSON.stringify({ ...body, status: "confirmed" }) });
  const insert = () => call(events, { method: "POST", headers: json(accessToken), body: JSON.stringify({ ...body, id: eventId }) });
  let response = await (known ? update() : insert());
  if (known && (response.status === 404 || response.status === 410)) response = await insert();
  else if (!known && response.status === 409) response = await update();
  if (!response.ok) throw await failure(response);
}

export async function deleteEvent(accessToken: string, calendarId: string, eventId: string): Promise<void> {
  const response = await call(calendarUrl(`/calendars/${encodeURIComponent(calendarId)}/events/${eventId}`), { method: "DELETE", headers: json(accessToken) });
  if (!response.ok && response.status !== 404 && response.status !== 410) throw await failure(response);
}

/** Whether a calendar error means the Dwello calendar itself is gone (the person deleted it). */
export function calendarMissing(error: unknown): boolean {
  return error instanceof GoogleError && (error.status === 404 || error.status === 410) && error.reason !== "invalid_grant";
}

// ---------------------------------------------------------------------------
// Gmail
// ---------------------------------------------------------------------------

/** Sends one RFC 2822 message (base64url) as the connected person; returns Gmail's message id. */
export async function sendMail(accessToken: string, raw: string): Promise<string> {
  const response = await call(`${origins().gmail}/gmail/v1/users/me/messages/send`, { method: "POST", headers: json(accessToken), body: JSON.stringify({ raw }) });
  if (!response.ok) throw await failure(response);
  const body = (await response.json()) as { id?: string };
  return body.id ?? "";
}
