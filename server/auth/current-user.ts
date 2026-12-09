import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { getIdentityProvider } from "@/server/auth/provider";
import { withAnonymousScope } from "@/server/db/scope";

export interface CurrentUser {
  id: string;
  status: string;
}

/**
 * The signed-in Dwello user for this request, or null. Only users whose
 * account status is "active" are returned; suspended, locked, deactivated
 * and archived accounts are treated as signed out.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const provider = getIdentityProvider();
  if (!provider) return null;
  const subject = await provider.getSubject();
  if (!subject) return null;

  const rows = await withAnonymousScope(async (tx) => {
    const result = await tx.execute<{ user_id: string; status: string }>(
      sql`select user_id, status from identity.resolve_auth_subject(${subject.provider}, ${subject.subject})`,
    );
    return result.rows;
  });
  const row = rows[0];
  if (!row || row.status !== "active") return null;
  return { id: row.user_id, status: row.status };
});

export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  return user;
}
