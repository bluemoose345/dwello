import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withAnonymousScope } from "@/server/db/scope";
import { users } from "@/modules/identity/schema";
import { TEST_DATABASE_URL, createTestDatabase, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("sign-in support in the database", () => {
  let db: Database;
  let pool: Pool;

  beforeAll(() => {
    ({ db, pool } = createTestDatabase());
  });

  afterAll(async () => {
    await pool.end();
  });

  async function subjectOf(userId: string) {
    const [row] = await db.select({ provider: users.authProvider, subject: users.authSubject }).from(users).where(eq(users.id, userId));
    return row!;
  }

  async function lastSignIn(userId: string) {
    const [row] = await db.select({ at: users.lastSignInAt }).from(users).where(eq(users.id, userId));
    return row!.at;
  }

  it("stamps last_sign_in_at for an active user, through the runtime role", async () => {
    const userId = await createUser(db, "Signin Active");
    const { provider, subject } = await subjectOf(userId);
    await withAnonymousScope((tx) => tx.execute(sql`select identity.record_sign_in(${provider}, ${subject})`), db);
    expect(await lastSignIn(userId)).toBeInstanceOf(Date);
  });

  it("does not stamp suspended users or unknown subjects", async () => {
    const userId = await createUser(db, "Signin Suspended");
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, userId));
    const { provider, subject } = await subjectOf(userId);
    await withAnonymousScope(async (tx) => {
      await tx.execute(sql`select identity.record_sign_in(${provider}, ${subject})`);
      await tx.execute(sql`select identity.record_sign_in(${provider}, ${"no-such-subject"})`);
    }, db);
    expect(await lastSignIn(userId)).toBeNull();
  });

  it("lets only the web runtime role call the sign-in functions", async () => {
    const result = await db.execute<{ app: boolean; worker: boolean; resolve_worker: boolean }>(sql`
      select has_function_privilege('dwello_app', 'identity.record_sign_in(text, text)', 'EXECUTE') as app,
             has_function_privilege('dwello_worker', 'identity.record_sign_in(text, text)', 'EXECUTE') as worker,
             has_function_privilege('dwello_worker', 'identity.resolve_auth_subject(text, text)', 'EXECUTE') as resolve_worker`);
    expect(result.rows[0]).toEqual({ app: true, worker: false, resolve_worker: false });
  });

  it("pins search_path on every Dwello function", async () => {
    const result = await db.execute<{ name: string }>(sql`
      select n.nspname || '.' || p.proname as name
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('app', 'identity', 'portfolio', 'audit', 'automation', 'reference')
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')`);
    expect(result.rows).toEqual([]);
  });
});
