import "server-only";
import { eq } from "drizzle-orm";
import { findDwelloAccount, type DwelloAccount } from "@/server/auth/accounts";
import { getIdentityProvider } from "@/server/auth/provider";
import { withScope } from "@/server/db/scope";
import { users } from "@/modules/identity/schema";

export interface SignedInIdentity {
  provider: string;
  subject: string;
  /** Lower-case email: Dwello's record when there is one, otherwise the provider's. */
  email: string | null;
  /** The Dwello account for this identity, whatever its status, or null if there is none yet. */
  account: DwelloAccount | null;
}

/**
 * Who is signed in, including people who have proved their identity but have
 * no Dwello account yet (someone about to accept an invitation). Pages that
 * show workspace data use getCurrentUser() instead, which only returns active
 * Dwello accounts.
 */
export async function getSignedInIdentity(): Promise<SignedInIdentity | null> {
  const provider = getIdentityProvider();
  if (!provider) return null;
  const subject = await provider.getSubject();
  if (!subject) return null;

  const account = await findDwelloAccount(subject.provider, subject.subject);
  let email = subject.email ?? null;
  if (account) {
    const [row] = await withScope({ userId: account.userId }, (tx) =>
      tx.select({ email: users.email }).from(users).where(eq(users.id, account.userId)),
    );
    email = row?.email ?? email;
  }
  return { provider: subject.provider, subject: subject.subject, email, account };
}
