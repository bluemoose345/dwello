import "server-only";
import { sql } from "drizzle-orm";
import { withAnonymousScope } from "@/server/db/scope";

export interface DwelloAccount {
  userId: string;
  status: string;
}

/** The Dwello user linked to a verified provider subject, whatever its status. */
export async function findDwelloAccount(provider: string, subject: string): Promise<DwelloAccount | null> {
  const rows = await withAnonymousScope(async (tx) => {
    const result = await tx.execute<{ user_id: string; status: string }>(
      sql`select user_id, status from identity.resolve_auth_subject(${provider}, ${subject})`,
    );
    return result.rows;
  });
  const row = rows[0];
  return row ? { userId: row.user_id, status: row.status } : null;
}

/** Stamps last_sign_in_at once the provider has accepted the credentials. */
export async function recordSignIn(provider: string, subject: string): Promise<void> {
  await withAnonymousScope(async (tx) => {
    await tx.execute(sql`select identity.record_sign_in(${provider}, ${subject})`);
  });
}
