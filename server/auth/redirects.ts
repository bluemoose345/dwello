import "server-only";
import { headers } from "next/headers";
import { optionalEnv } from "@/server/config/env";

export const DEFAULT_AFTER_SIGN_IN = "/workspaces";

/**
 * Only same-site relative paths are allowed as a post-sign-in destination, so
 * a crafted link can never bounce someone to another site (open redirect).
 */
export function safeNextPath(value: unknown, fallback: string = DEFAULT_AFTER_SIGN_IN): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/u.test(value)) return fallback;
  return value;
}

/**
 * The site's own origin, for links in emails sent by Supabase Auth. Uses
 * NEXT_PUBLIC_APP_URL when set; otherwise the request's host, which Supabase
 * still checks against the project's allowed redirect URLs.
 */
export async function appOrigin(): Promise<string> {
  const configured = optionalEnv("NEXT_PUBLIC_APP_URL");
  if (configured) return configured.replace(/\/+$/u, "");
  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "localhost:3000";
  const proto = headerList.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
