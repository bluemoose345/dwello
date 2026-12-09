import "server-only";
import { optionalEnv } from "@/server/config/env";
import { devIdentityProvider } from "@/server/auth/dev-provider";

/**
 * Identity provider seam. The provider only proves who someone is (a stable
 * subject id). Dwello's own identity.users, memberships and role assignments
 * decide what they may do, so the provider can change without touching
 * authorization.
 *
 * Supabase Auth (chosen 2026-12-09) plugs in here as provider "supabase",
 * with auth_subject = the Supabase auth user id.
 */
export interface AuthenticatedSubject {
  provider: string;
  subject: string;
}

export interface IdentityProvider {
  readonly id: string;
  /** Verifies the request's session server-side; null when not signed in. */
  getSubject(): Promise<AuthenticatedSubject | null>;
}

export type AuthMode = "dev" | "unconfigured";

/** Development sign-in is impossible in production builds, whatever the env says. */
export function isDevAuthEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && optionalEnv("AUTH_PROVIDER") === "dev";
}

export function getAuthMode(): AuthMode {
  return isDevAuthEnabled() ? "dev" : "unconfigured";
}

export function getIdentityProvider(): IdentityProvider | null {
  return isDevAuthEnabled() ? devIdentityProvider : null;
}
