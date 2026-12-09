import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { requireEnv } from "@/server/config/env";
import type { IdentityProvider } from "@/server/auth/provider";

/**
 * LOCAL DEVELOPMENT ONLY. Lets a developer act as a seeded demo user
 * (auth_provider = 'dev'). getIdentityProvider() never returns this provider
 * when NODE_ENV is production, so it cannot run on Vercel.
 */
export const DEV_PROVIDER_ID = "dev";
const COOKIE_NAME = "dwello_dev_session";

function sign(subject: string): string {
  return createHmac("sha256", requireEnv("SESSION_SECRET")).update(`dev-session:${subject}`).digest("hex");
}

function verify(value: string): string | null {
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return null;
  const subject = value.slice(0, separator);
  const given = Buffer.from(value.slice(separator + 1), "hex");
  const expected = Buffer.from(sign(subject), "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return subject;
}

export const devIdentityProvider: IdentityProvider = {
  id: DEV_PROVIDER_ID,
  async getSubject() {
    const value = (await cookies()).get(COOKIE_NAME)?.value;
    const subject = value ? verify(value) : null;
    return subject ? { provider: DEV_PROVIDER_ID, subject } : null;
  },
};

export async function startDevSession(subject: string): Promise<void> {
  (await cookies()).set(COOKIE_NAME, `${subject}.${sign(subject)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    path: "/",
    maxAge: 60 * 60 * 8,
  });
}

export async function endDevSession(): Promise<void> {
  (await cookies()).delete(COOKIE_NAME);
}
