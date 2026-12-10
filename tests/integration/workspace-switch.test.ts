import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { hasOtherWorkspace } from "@/server/auth/workspace";
import { TEST_DATABASE_URL, addMember, createOrganization, createTestDatabase, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("workspace switching", () => {
  let db: Database;
  let pool: Pool;

  beforeAll(() => {
    ({ db, pool } = createTestDatabase());
  });

  afterAll(async () => {
    await pool.end();
  });

  it("offers a switch only when another active workspace exists", async () => {
    const home = (await createOrganization(db, "Home Org")).id;
    const away = (await createOrganization(db, "Away Org")).id;
    const userId = await createUser(db, "Switcher");
    await addMember(db, home, userId);
    const other = () => withScope({ userId }, (tx) => hasOtherWorkspace(tx, userId, home), db);
    expect(await other()).toBe(false);
    await addMember(db, away, userId, "suspended");
    expect(await other()).toBe(false);
    const third = (await createOrganization(db, "Third Org")).id;
    await addMember(db, third, userId);
    expect(await other()).toBe(true);
    expect(await withScope({ userId }, (tx) => hasOtherWorkspace(tx, userId, third), db)).toBe(true);
  });
});
