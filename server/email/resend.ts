import { z } from "zod";
import { optionalEnv } from "@/server/config/env";
import { headerText } from "@/server/google/mime";
import { APP_NAME } from "@/server/config/brand";

/**
 * Resend (spec 10): Dwello's own sender for people who haven't connected
 * Google. Off unless RESEND_API_KEY and EMAIL_FROM (an address on a domain
 * verified in Resend) are both set. Plain text only; replies go to the person
 * who sent it.
 */

export interface ResendConfig {
  apiKey: string;
  /** The verified sending address, e.g. mail@example.com. */
  from: string;
}

const address = z.email().max(320);

export function resendConfig(): ResendConfig | null {
  const apiKey = optionalEnv("RESEND_API_KEY")?.trim();
  const from = optionalEnv("EMAIL_FROM")?.trim().toLowerCase();
  if (!apiKey || !from || !address.safeParse(from).success) return null;
  return { apiKey, from };
}

/** Test runs point Resend at a local fake; only loopback http origins are honored. */
function origin(): string {
  const test = optionalEnv("RESEND_TEST_ORIGIN");
  return test && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/u.test(test) ? test : "https://api.resend.com";
}

/** "Name" <address>, with the name cleaned of quotes and line breaks. */
function mailbox(email: string, name?: string | null): string {
  const display = name ? headerText(name).replace(/["\\<>]/gu, "") : "";
  return display ? `${display} <${email}>` : email;
}

export class ResendError extends Error {
  constructor(readonly status: number) {
    super(`Resend refused the email (${status})`);
    this.name = "ResendError";
  }
}

export interface ResendEmail {
  fromName: string | null;
  replyTo: string | null;
  to: string;
  toName?: string | null;
  subject: string;
  text: string;
}

/** Sends one plain-text email through Resend. Throws ResendError when Resend refuses it. */
export async function sendWithResend(config: ResendConfig, email: ResendEmail, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(`${origin()}/emails`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: mailbox(config.from, email.fromName ? `${email.fromName} via ${APP_NAME}` : APP_NAME),
      to: [mailbox(email.to, email.toName)],
      ...(email.replyTo ? { reply_to: email.replyTo } : {}),
      subject: headerText(email.subject),
      text: email.text,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new ResendError(response.status);
  const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
  return typeof body?.id === "string" ? body.id : "";
}
