import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { TEST_DATABASE_URL, createTestDatabase } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

/** Every schema that holds organization data. A new schema must be added here. */
const BUSINESS_SCHEMAS = ["identity", "portfolio", "maintenance", "contractors", "documents", "messaging", "finance", "assets", "preventive", "inspections", "audit", "automation", "reference"];
/** Global catalogs shared by every organization: no RLS, read-only for the app. */
const CATALOGS = ["identity.permissions", "identity.role_permissions", "identity.roles", "portfolio.property_types"];
/**
 * The only tables the app may delete from: a person's own Google connection and
 * calendar links (disconnecting removes the token), and removing a property from a group.
 */
const DELETABLE = ["identity.google_calendar_events", "identity.google_connections", "portfolio.property_group_members"];

describeDb("database guards", () => {
  let pool: Pool;
  let tables: { name: string; rls: boolean; forced: boolean; policies: number; canDelete: boolean; canTruncate: boolean; canWrite: boolean }[];

  beforeAll(async () => {
    ({ pool } = createTestDatabase());
    const result = await pool.query<{ name: string; rls: boolean; forced: boolean; policies: string; can_delete: boolean; can_truncate: boolean; can_write: boolean }>(
      `select n.nspname || '.' || c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
         (select count(*) from pg_policy p where p.polrelid = c.oid) as policies,
         has_table_privilege('dwello_app', c.oid, 'DELETE') as can_delete,
         has_table_privilege('dwello_app', c.oid, 'TRUNCATE') as can_truncate,
         has_table_privilege('dwello_app', c.oid, 'INSERT') or has_table_privilege('dwello_app', c.oid, 'UPDATE') as can_write
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and n.nspname = any($1)
       order by 1`,
      [BUSINESS_SCHEMAS],
    );
    tables = result.rows.map((row) => ({
      name: row.name,
      rls: row.rls,
      forced: row.forced,
      policies: Number(row.policies),
      canDelete: row.can_delete,
      canTruncate: row.can_truncate,
      canWrite: row.can_write,
    }));
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("forces row level security, with a policy, on every organization table", () => {
    expect(tables.length).toBeGreaterThan(20);
    const unguarded = tables.filter((table) => !CATALOGS.includes(table.name) && (!table.rls || !table.forced || table.policies === 0));
    expect(unguarded.map((table) => table.name)).toEqual([]);
  });

  it("keeps the shared catalogs read-only for the app", () => {
    const writable = tables.filter((table) => CATALOGS.includes(table.name) && (table.canWrite || table.canDelete));
    expect(writable.map((table) => table.name)).toEqual([]);
  });

  it("never lets the app delete or truncate history", () => {
    expect(tables.filter((table) => table.canDelete).map((table) => table.name)).toEqual(DELETABLE);
    expect(tables.filter((table) => table.canTruncate).map((table) => table.name)).toEqual([]);
  });

  it("keeps the business schemas closed to other database roles", async () => {
    const result = await pool.query<{ schema: string }>(
      `select n.nspname as schema from pg_namespace n
       where n.nspname = any($1) and (has_schema_privilege('public', n.oid, 'USAGE'))`,
      [BUSINESS_SCHEMAS],
    );
    expect(result.rows).toEqual([]);
  });
});
