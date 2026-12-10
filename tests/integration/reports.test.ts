import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { canViewReports, periodRange, portfolioReport, type ReportPortal } from "@/modules/reports/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty, uniqueSuffix } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describe("report periods", () => {
  const at = new Date("2026-01-15T15:00:00Z");
  it("covers calendar months and years in the organization's time zone", () => {
    expect(periodRange("this_month", "America/New_York", at)).toEqual({ from: "2026-01-01", to: "2026-01-15" });
    expect(periodRange("last_month", "America/New_York", at)).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodRange("this_year", "America/New_York", at)).toEqual({ from: "2026-01-01", to: "2026-01-15" });
    expect(periodRange("last_year", "America/New_York", at)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    expect(periodRange("last_12_months", "America/New_York", at)).toEqual({ from: "2025-01-16", to: "2026-01-15" });
    expect(periodRange("last_month", "America/New_York", new Date("2026-03-31T12:00:00Z"))).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    // 03:00 UTC on Jan 1 is still Dec 31 in New York.
    expect(periodRange("this_year", "America/New_York", new Date("2026-01-01T03:00:00Z"))).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });
});

describeDb("portfolio reports", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "auditor" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "contractor" | "invoiceA", string>;
  const tag = uniqueSuffix().slice(0, 6).toUpperCase();

  async function report(userId: string, portal: ReportPortal, filter: { period?: string; propertyId?: string } = {}) {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => portfolioReport(tx, context, portal, filter), db);
  }

  async function context(userId: string): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!found) throw new Error("expected access context");
    return found;
  }

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Report Org")).id;
    ids.propA = await createProperty(db, ids.org, "Alpha Court");
    ids.propB = await createProperty(db, ids.org, "Bravo Row");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Report Admin", "org_admin");
    ids.pm = await member("Report Manager", "property_manager", { propertyId: ids.propA });
    ids.auditor = await member("Report Auditor", "auditor");
    ids.landlord = await member("Report Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Report Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await member("Report Tenant", "tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: await linkParty(db, ids.org, ids.tenant, "Report Tenant"), memberType: "primary_tenant" });

    const one = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query)).rows[0]!.id;
    ids.contractor = await one(sql`insert into contractors.contractors (organization_id, reference, name) values (${ids.org}::uuid, ${`CTR-${tag}`}, 'Kilo Heating') returning id`);
    let n = 0;
    const request = (propertyId: string, unitId: string | null, category: string, created: string, triaged: string | null, status = "reviewing") =>
      db.execute(sql`
        insert into maintenance.requests (organization_id, reference, property_id, unit_id, source, category, title, description, reported_priority, priority, status, created_at, triaged_at)
        values (${ids.org}::uuid, ${`MR-${tag}${++n}`}, ${propertyId}::uuid, ${unitId}::uuid, 'phone', ${category}, 'Problem', 'Details.', 'normal', 'normal', ${status},
          now() - ${created}::interval, ${triaged === null ? null : sql`now() - ${created}::interval + ${triaged}::interval`})`);
    await request(ids.propA, ids.unitA1, "plumbing", "2 days", "2 hours");
    await request(ids.propA, ids.unitA1, "plumbing", "1 day", "4 hours", "completed");
    await request(ids.propA, null, "electrical", "40 days", null, "submitted");
    await request(ids.propB, null, "roofing", "3 days", "6 hours");
    await request(ids.propA, null, "electrical", "800 days", null, "closed");

    const job = (propertyId: string, status: string, target: string | null, completedAgo: string | null) =>
      db.execute(sql`
        insert into maintenance.work_orders (organization_id, reference, property_id, category, title, description, priority, status, contractor_id, target_date, created_at, completed_at)
        values (${ids.org}::uuid, ${`WO-${tag}${++n}`}, ${propertyId}::uuid, 'plumbing', 'Job', 'Do it.', 'normal', ${status},
          ${status === "draft" ? null : ids.contractor}::uuid, ${target}::date, now() - interval '10 days',
          ${completedAgo === null ? null : sql`now() - ${completedAgo}::interval`})`);
    await job(ids.propA, "completed", "2999-01-01", "1 day");
    await job(ids.propA, "completed", "2000-01-01", "1 day");
    await job(ids.propA, "draft", null, null);
    await job(ids.propB, "verified", null, "2 days");

    ids.invoiceA = await one(sql`
      insert into finance.invoices (organization_id, reference, property_id, contractor_id, external_reference, invoice_date, received_on, currency, subtotal, total, status)
      values (${ids.org}::uuid, ${`INV-${tag}1`}, ${ids.propA}::uuid, ${ids.contractor}::uuid, ${`K-${tag}1`}, current_date - 1, current_date - 1, 'USD', 100, 100, 'verified') returning id`);
    await db.execute(sql`
      insert into finance.invoices (organization_id, reference, property_id, contractor_id, external_reference, invoice_date, received_on, currency, subtotal, total, status)
      values (${ids.org}::uuid, ${`INV-${tag}2`}, ${ids.propA}::uuid, ${ids.contractor}::uuid, ${`K-${tag}2`}, current_date - 2, current_date - 2, 'USD', 50, 50, 'voided'),
             (${ids.org}::uuid, ${`INV-${tag}3`}, ${ids.propB}::uuid, ${ids.contractor}::uuid, ${`K-${tag}3`}, current_date - 3, current_date - 3, 'USD', 200, 200, 'received')`);
    const payment = await one(sql`
      insert into finance.payments (organization_id, kind, property_id, contractor_id, paid_on, method, amount, currency)
      values (${ids.org}::uuid, 'payment', ${ids.propA}::uuid, ${ids.contractor}::uuid, current_date - 1, 'check', 60, 'USD') returning id`);
    await db.execute(sql`
      insert into finance.payment_allocations (organization_id, payment_id, invoice_id, amount) values (${ids.org}::uuid, ${payment}::uuid, ${ids.invoiceA}::uuid, 60)`);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("totals what an organization-wide manager sees", async () => {
    const result = (await report(ids.admin, "manager", { period: "last_12_months" }))!;
    expect(result.sections).toEqual({ maintenance: true, work: true, money: true });
    expect(result.properties.map((property) => property.name)).toEqual(["Alpha Court", "Bravo Row"]);
    expect(result.summary).toMatchObject({ received: 4, completed: 3, onTimePercent: 50, invoiced: 30000, paid: 6000, outstanding: 24000 });
    expect(result.summary.responseHours).toBeCloseTo(4, 5);
    const alpha = result.byProperty.find((row) => row.propertyName === "Alpha Court")!;
    expect(alpha).toMatchObject({ received: 3, openRequests: 2, completed: 2, onTime: 1, withTarget: 2, invoiced: 10000, paid: 6000, outstanding: 4000 });
    expect(result.backlog).toEqual([
      { kind: "requests", week: 2, month: 0, quarter: 1, older: 0 },
      { kind: "work_orders", week: 0, month: 1, quarter: 0, older: 0 },
    ]);
    expect(result.categories).toEqual([
      { category: "plumbing", count: 2 },
      { category: "electrical", count: 1 },
      { category: "roofing", count: 1 },
    ]);
    expect(result.repeats).toMatchObject([{ propertyName: "Alpha Court", unitNumber: "1", category: "plumbing", count: 2 }]);
    expect(result.contractors).toMatchObject([{ name: "Kilo Heating", completed: 3, onTime: 1, withTarget: 2, reopened: 0, invoiced: 30000 }]);
  });

  it("keeps a property manager to their properties", async () => {
    const result = (await report(ids.pm, "manager", { period: "last_12_months", propertyId: ids.propB }))!;
    expect(result.properties.map((property) => property.name)).toEqual(["Alpha Court"]);
    expect(result.propertyId).toBeNull();
    expect(result.byProperty.map((row) => row.propertyName)).toEqual(["Alpha Court"]);
    expect(result.summary).toMatchObject({ received: 3, completed: 2, invoiced: 10000 });
    expect(result.contractors).toMatchObject([{ completed: 2, invoiced: 10000 }]);
  });

  it("filters to one property", async () => {
    const result = (await report(ids.admin, "manager", { period: "last_12_months", propertyId: ids.propB }))!;
    expect(result.propertyId).toBe(ids.propB);
    expect(result.byProperty.map((row) => row.propertyName)).toEqual(["Bravo Row"]);
    expect(result.summary).toMatchObject({ received: 1, completed: 1, invoiced: 20000, paid: 0 });
  });

  it("gives landlords their own properties, without drafts", async () => {
    const result = (await report(ids.landlord, "landlord", { period: "last_12_months" }))!;
    expect(result.properties.map((property) => property.name)).toEqual(["Alpha Court"]);
    expect(result.summary).toMatchObject({ received: 3, completed: 2, invoiced: 10000 });
    expect(result.backlog.find((row) => row.kind === "work_orders")).toEqual({ kind: "work_orders", week: 0, month: 0, quarter: 0, older: 0 });
    expect(await report(ids.landlord, "manager")).toBeNull();
  });

  it("follows the period", async () => {
    const result = (await report(ids.admin, "manager", { period: "last_year" }))!;
    expect(result.summary).toMatchObject({ received: 0, completed: 0, invoiced: 0, paid: 0, outstanding: 24000 });
    const fallback = (await report(ids.admin, "manager", { period: "forever" }))!;
    expect(fallback.period).toBe("this_year");
  });

  it("refuses tenants and shows auditors the read-only totals", async () => {
    const tenant = await context(ids.tenant);
    expect([canViewReports(tenant, "manager"), canViewReports(tenant, "landlord")]).toEqual([false, false]);
    expect(await report(ids.tenant, "landlord")).toBeNull();
    const auditor = (await report(ids.auditor, "manager", { period: "last_12_months" }))!;
    expect(auditor.sections).toEqual({ maintenance: true, work: true, money: true });
    expect(auditor.summary.invoiced).toBe(30000);
  });
});
