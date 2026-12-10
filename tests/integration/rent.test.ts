import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { canImportRent, canViewRent, importRent, previewRentImport, rentOverview } from "@/modules/rent/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;
const sample = readFileSync(join(__dirname, "../fixtures/apartments-payments.csv"), "utf8");

describeDb("rent import from Apartments.com", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "otherOrg" | "admin" | "pm" | "tech" | "auditor" | "otherAdmin" | "alder" | "birch" | "unit1A" | "unit2", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org): Promise<T> {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("no context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  async function errorOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
      return "none";
    } catch (error) {
      return (error as { code?: string }).code ?? "other";
    }
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Rent Org")).id;
    ids.otherOrg = (await createOrganization(db, "Rent Other Org")).id;
    ids.alder = await createProperty(db, ids.org, "Alder Court");
    ids.birch = await createProperty(db, ids.org, "Birch Row");
    await db.execute(sql`update portfolio.properties set address_line1 = '10 Alder Ct', city = 'Springfield' where id = ${ids.alder}::uuid`);
    await db.execute(sql`update portfolio.properties set address_line1 = '22 Birch Row', city = 'Springfield' where id = ${ids.birch}::uuid`);
    ids.unit1A = await createUnit(db, ids.org, ids.alder, "1A");
    ids.unit2 = await createUnit(db, ids.org, ids.birch, "2");
    const member = async (name: string, role: string, propertyId?: string, org = ids.org) => {
      const user = await createUser(db, name);
      await assignRole(db, org, await addMember(db, org, user), role, propertyId ? { propertyId } : {});
      return user;
    };
    ids.admin = await member("Rent Admin", "org_admin");
    ids.pm = await member("Rent PM", "property_manager", ids.alder);
    ids.tech = await member("Rent Tech", "technician");
    ids.auditor = await member("Rent Auditor", "auditor");
    ids.otherAdmin = await member("Other Rent Admin", "org_admin", undefined, ids.otherOrg);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("previews what is new, not matched and unreadable", async () => {
    const preview = await as(ids.admin, (tx, context) => previewRentImport(tx, context, sample));
    expect(preview.counts).toEqual({ new: 8, updated: 0, duplicate: 0, unmatched: 2, invalid: 1 });
    expect(preview.rows.find((row) => row.line === 10)).toMatchObject({ outcome: "unmatched", place: "Birch Row, Unit 9" });
    expect(preview.rows.find((row) => row.line === 11)).toMatchObject({ outcome: "unmatched", place: "99 Nowhere Street, Unit 1" });
    expect(preview.rows.find((row) => row.line === 2)).toMatchObject({ outcome: "new", place: "Alder Court, Unit 1A", payment: 95000 });
    expect(await db.execute(sql`select 1 from finance.rent_entries where organization_id = ${ids.org}::uuid`).then((result) => result.rows.length)).toBe(0);
  });

  it("imports once; a second import finds only duplicates", async () => {
    expect(await as(ids.admin, (tx, context) => importRent(tx, context, sample, "export.csv"))).toEqual({ added: 8, updated: 0, skipped: 3 });
    expect(await as(ids.admin, (tx, context) => importRent(tx, context, sample, "export.csv"))).toEqual({ added: 0, updated: 0, skipped: 11 });
    const preview = await as(ids.admin, (tx, context) => previewRentImport(tx, context, sample));
    expect(preview.counts).toMatchObject({ new: 0, duplicate: 8 });
    const audit = await db.execute<{ n: number }>(sql`select count(*)::int as n from audit.audit_logs where organization_id = ${ids.org}::uuid and action = 'rent.imported'`);
    expect(audit.rows[0]!.n).toBe(2);
  });

  it("moves a status when a later export changes it", async () => {
    const later = sample.replace("Payment,Move In Cost,Pending,2026-10-15,,1200.00", "Payment,Move In Cost,Completed,2026-10-15,2026-10-17,1200.00");
    const preview = await as(ids.admin, (tx, context) => previewRentImport(tx, context, later));
    expect(preview.counts).toMatchObject({ new: 0, updated: 1 });
    expect(await as(ids.admin, (tx, context) => importRent(tx, context, later, null))).toMatchObject({ added: 0, updated: 1 });
    const row = await db.execute<{ status: string; completed_on: string }>(sql`
      select status, completed_on::text from finance.rent_entries where organization_id = ${ids.org}::uuid and reference_id = 'ST-TEST000003'`);
    expect(row.rows[0]).toEqual({ status: "completed", completed_on: "2026-10-17" });
    // The older export never moves it back to pending.
    expect(await as(ids.admin, (tx, context) => importRent(tx, context, sample, null))).toMatchObject({ added: 0, updated: 0 });
  });

  it("balances count posted charges and completed payments only", async () => {
    const { balances, entries } = await as(ids.admin, (tx, context) => rentOverview(tx, context, null));
    const alder = balances.find((balance) => balance.unitId === ids.unit1A)!;
    // Charges 950 + 950 + 1200; payments 950 + 950 + 1200 (the failed one doesn't count).
    expect(alder).toMatchObject({ charges: 310000, payments: 310000, balance: 0, tenant: "Pat Tenant", lastPaymentOn: "2026-12-02", place: "Alder Court, Unit 1A" });
    const birch = balances.find((balance) => balance.unitId === ids.unit2)!;
    expect(birch).toMatchObject({ charges: 70000, payments: 0, balance: 70000 });
    expect(entries).toHaveLength(8);
    const one = await as(ids.admin, (tx, context) => rentOverview(tx, context, ids.unit2));
    expect(one.entries).toHaveLength(1);
  });

  it("limits rent to the properties a person manages", async () => {
    const pm = await as(ids.pm, (tx, context) => rentOverview(tx, context, null));
    expect(pm.balances.map((balance) => balance.propertyId)).toEqual([ids.alder]);
    // Birch Row lines don't match for a manager of Alder Court only.
    const preview = await as(ids.pm, (tx, context) => previewRentImport(tx, context, sample));
    expect(preview.counts).toMatchObject({ unmatched: 3, duplicate: 7 });
  });

  it("is hidden from people without rent access and from other workspaces", async () => {
    expect(await as(ids.tech, async (_tx, context) => [canViewRent(context), canImportRent(context)])).toEqual([false, false]);
    expect(await errorOf(as(ids.tech, (tx, context) => rentOverview(tx, context, null)))).toBe("forbidden");
    expect(await errorOf(as(ids.tech, (tx, context) => importRent(tx, context, sample, null)))).toBe("forbidden");
    expect(await as(ids.auditor, async (_tx, context) => [canViewRent(context), canImportRent(context)])).toEqual([true, false]);
    expect(await errorOf(as(ids.auditor, (tx, context) => importRent(tx, context, sample, null)))).toBe("forbidden");
    const other = await as(ids.otherAdmin, (tx, context) => rentOverview(tx, context, null), ids.otherOrg);
    expect(other.entries).toEqual([]);
  });

  it("refuses a file that isn't the export", async () => {
    expect(await errorOf(as(ids.admin, (tx, context) => previewRentImport(tx, context, "Name,Email\nA,b\n")))).toBe("validation_failed");
  });
});
