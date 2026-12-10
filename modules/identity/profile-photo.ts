import { sql } from "drizzle-orm";
import type { Transaction } from "@/server/db/scope";
import { MAX_DISPLAY_NAME } from "@/modules/identity/profile-limits";

/**
 * Profile photos (spec 12.1 avatar). Each person has at most one: a small
 * WebP kept on their own profile row, so a new photo overwrites the old one
 * and nothing is left behind in storage. Row level security limits changes
 * to the person's own row; the transaction must run as that user.
 */

export async function setProfilePhoto(tx: Transaction, userId: string, photo: Buffer | null): Promise<void> {
  await tx.execute(sql`
    update identity.user_profiles set photo = ${photo}::bytea, photo_updated_at = ${photo ? sql`now()` : sql`null`}
    where user_id = ${userId}::uuid`);
}

/** The photo bytes for a profile the transaction may read, or null. */
export async function profilePhoto(tx: Transaction, userId: string): Promise<Buffer | null> {
  const result = await tx.execute<{ photo: Buffer | null }>(sql`select photo from identity.user_profiles where user_id = ${userId}::uuid`);
  return result.rows[0]?.photo ?? null;
}


/** Changes the person's own name, shown across the app and on emails they send. Returns false when the name is empty or too long. */
export async function setDisplayName(tx: Transaction, userId: string, name: string): Promise<boolean> {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean || clean.length > MAX_DISPLAY_NAME) return false;
  const result = await tx.execute(sql`update identity.user_profiles set display_name = ${clean} where user_id = ${userId}::uuid`);
  return (result.rowCount ?? 0) === 1;
}
