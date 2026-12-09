import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getIdentityProvider } from "@/server/auth/provider";
import { findDwelloAccount } from "@/server/auth/accounts";

export interface CurrentUser {
  id: string;
  status: string;
}

/**
 * The signed-in Dwello user for this request, or null. Only users whose
 * account status is "active" are returned; suspended, locked, deactivated
 * and archived accounts are treated as signed out on their very next request,
 * whatever the identity provider's session says.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const provider = getIdentityProvider();
  if (!provider) return null;
  const subject = await provider.getSubject();
  if (!subject) return null;

  const account = await findDwelloAccount(subject.provider, subject.subject);
  if (!account || account.status !== "active") return null;
  return { id: account.userId, status: account.status };
});

export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  return user;
}
