import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { propertyOwnerships } from "@/modules/portfolio/schema";
import { createContractor } from "@/modules/contractors/service";
import { assignContractor, changeWorkOrderStatus, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { authorizeWork, saveLimits } from "@/modules/finance/approvals";
import { getInvoice, recordInvoice, voidInvoice } from "@/modules/finance/invoices";
import { budgetProperties, createBudget, getBudget, listBudgets, reviseBudget } from "@/modules/finance/budgets";
import { localToday } from "@/modules/finance/quotes";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser, linkParty, pgErrorCode } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("budgets", () => {
  let db: Database;
  let pool: Pool;
  let today: string;
  let year: number;
  const ids = {} as Record<"org" | "admin" | "pm" | "mc" | "auditor" | "landlord" | "otherLandlord" | "prop" | "otherProp" | "spare" | "acme", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Budget Org")).id;
    ids.prop = await createProperty(db, ids.org, "Victor Villas");
    ids.otherProp = await createProperty(db, ids.org, "Whiskey Walk");
    ids.spare = await createProperty(db, ids.org, "Xray Crossing");
    ids.admin = await member("Budget Admin", "org_admin");
    ids.pm = await member("Budget Manager", "property_manager", { propertyId: ids.prop });
    ids.mc = await member("Budget Coordinator", "maintenance_coordinator", { propertyId: ids.prop });
    ids.auditor = await member("Budget Auditor", "auditor");
    ids.landlord = await member("Budget Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.prop, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Budget Landlord"), startsOn: "2020-01-01" });
    ids.otherLandlord = await member("Other Budget Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.otherProp, ownerPartyId: await linkParty(db, ids.org, ids.otherLandlord, "Other Budget Landlord"), startsOn: "2020-01-01" });
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Victor Roofing" }))).id;
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.prop, delegatedLimit: "10000", emergencyLimit: "", quotesRequired: 1, rowVersion: null }));
    const context = await withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => loadAccessContext(tx, ids.admin, ids.org), db);
    today = localToday(context!.organization.timezone);
    year = Number(today.slice(0, 4));
  });

  afterAll(async () => {
    await pool?.end();
  });

  const workOrder = async (id: string) => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
  /** An authorized, assigned job at Victor Villas. */
  const job = async (category: string, amount: string) => {
    const { id } = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { category, title: "Budget Job", description: "Fix it.", priority: "normal", propertyId: ids.prop }));
    let current = await workOrder(id);
    await as(ids.admin, (tx, context) => authorizeWork(tx, context, { workOrderId: id, rowVersion: current.rowVersion, amount }));
    current = await workOrder(id);
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, rowVersion: current.rowVersion }));
    return id;
  };
  let number = 0;
  const invoice = (workOrderId: string, price: string, invoiceDate = today) =>
    as(ids.admin, (tx, context) =>
      recordInvoice(tx, context, { workOrderId, externalReference: `V-${++number}`, invoiceDate, lines: [{ kind: "labour", description: "Work.", quantity: "1", unitPrice: price }] }),
    );
  const create = (values: Record<string, unknown>, userId = ids.admin) =>
    as(userId, (tx, context) => createBudget(tx, context, { propertyId: ids.prop, periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`, ...values }));
  const budget = async (id: string, userId = ids.admin) => as(userId, (tx, context) => getBudget(tx, context, id));
  const revise = async (id: string, amounts: Record<string, string>, note?: string, userId = ids.admin) => {
    const current = (await budget(id))!;
    return as(userId, (tx, context) => reviseBudget(tx, context, { budgetId: id, rowVersion: current.rowVersion, amounts, note }));
  };
  const line = (detail: { lines: { category: string }[] }, category: string) => detail.lines.find((entry) => entry.category === category);

  it("sets a budget per category and refuses overlapping periods", async () => {
    await expect(create({ amounts: {} })).rejects.toMatchObject({ message: "Enter at least one amount." });
    await expect(create({ amounts: { roofing: "abc" } })).rejects.toMatchObject({ message: "Enter amounts like 1250.00." });
    await expect(create({ periodEnd: `${year - 1}-12-31`, amounts: { roofing: "1" } })).rejects.toMatchObject({ message: "The end can't be before the start." });
    const { id } = await create({ amounts: { roofing: "1,000", plumbing: "500.50", electrical: "0", other: "" } });
    const detail = (await budget(id))!;
    expect(detail).toMatchObject({ propertyName: "Victor Villas", budget: 150050, spent: 0, committed: 0, remaining: 150050, current: true, currentRevision: 1, canManage: true });
    expect(detail.lines.map((entry) => [entry.category, entry.budget])).toEqual([
      ["plumbing", 50050],
      ["roofing", 100000],
    ]);
    expect(detail.amounts).toEqual({ plumbing: 50050, roofing: 100000 });
    expect(detail.revisions).toEqual([expect.objectContaining({ number: 1, total: 150050, actorName: "Budget Admin", changes: [] })]);
    await expect(create({ periodStart: `${year}-06-01`, periodEnd: `${year + 1}-05-31`, amounts: { roofing: "1" } })).rejects.toMatchObject({
      code: "conflict",
      message: "This property already has a budget for these dates.",
    });
    // The next year is free.
    await create({ periodStart: `${year + 1}-01-01`, periodEnd: `${year + 1}-12-31`, amounts: { roofing: "1" } });
    expect((await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).map((item) => item.id)).toContain(id);
    expect((await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).some((item) => item.periodStart === `${year + 1}-01-01`)).toBe(false);
  });

  it("counts spend and commitments once each", async () => {
    const id = (await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).find((item) => item.propertyId === ids.prop)!.id;
    const roof = await job("roofing", "300");
    expect(line((await budget(id))!, "roofing")).toMatchObject({ budget: 100000, spent: 0, committed: 30000, remaining: 70000 });
    // Invoiced moves from Committed to Spent.
    await invoice(roof, "200");
    expect(line((await budget(id))!, "roofing")).toMatchObject({ spent: 20000, committed: 10000, remaining: 70000 });
    // Invoiced beyond the authorization: committed never goes below zero.
    await invoice(roof, "150");
    expect(line((await budget(id))!, "roofing")).toMatchObject({ spent: 35000, committed: 0, remaining: 65000 });
    // A void invoice doesn't count.
    const { id: extra } = await invoice(roof, "75");
    const current = (await as(ids.admin, (tx, context) => getInvoice(tx, context, extra)))!;
    await as(ids.admin, (tx, context) => voidInvoice(tx, context, { invoiceId: extra, rowVersion: current.rowVersion, note: "Duplicate." }));
    expect(line((await budget(id))!, "roofing")).toMatchObject({ spent: 35000 });
    // An invoice dated before the period isn't this period's spend, but still settles the commitment.
    const old = await job("roofing", "100");
    await invoice(old, "100", `${year - 1}-06-01`);
    expect(line((await budget(id))!, "roofing")).toMatchObject({ spent: 35000, committed: 0 });
    // Spend in a category without a budget is shown, and cancelled work commits nothing.
    const pests = await job("pest_control", "80");
    expect(line((await budget(id))!, "pest_control")).toMatchObject({ budget: 0, committed: 8000, remaining: -8000 });
    const pestOrder = await workOrder(pests);
    await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: pests, status: "cancelled", rowVersion: pestOrder.rowVersion, note: "Not needed." }));
    expect(line((await budget(id))!, "pest_control")).toBeUndefined();
    const detail = (await budget(id))!;
    expect(detail).toMatchObject({ budget: 150050, spent: 35000, committed: 0, remaining: 115050 });
    expect((await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).find((item) => item.id === id)).toMatchObject({ spent: 35000, remaining: 115050 });
  });

  it("revises a budget with a reason and keeps the history", async () => {
    const id = (await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).find((item) => item.propertyId === ids.prop)!.id;
    await expect(revise(id, { roofing: "1200", plumbing: "500.50" })).rejects.toMatchObject({ message: "Give the reason." });
    await expect(revise(id, { roofing: "1000", plumbing: "500.50" }, "Same.")).rejects.toMatchObject({ message: "Nothing changed." });
    const stale = (await budget(id))!;
    await revise(id, { roofing: "1200", heating_cooling: "300" }, "Furnace service added.");
    await expect(
      as(ids.admin, (tx, context) => reviseBudget(tx, context, { budgetId: id, rowVersion: stale.rowVersion, amounts: { roofing: "1" }, note: "Late." })),
    ).rejects.toMatchObject({ code: "version_conflict" });
    const detail = (await budget(id))!;
    expect(detail).toMatchObject({ budget: 150000, currentRevision: 2 });
    expect(detail.amounts).toEqual({ roofing: 120000, heating_cooling: 30000 });
    expect(detail.revisions[0]).toMatchObject({
      number: 2,
      total: 150000,
      note: "Furnace service added.",
      changes: [
        { category: "plumbing", from: 50050, to: 0 },
        { category: "heating_cooling", from: 0, to: 30000 },
        { category: "roofing", from: 100000, to: 120000 },
      ],
    });
    expect(detail.revisions[1]).toMatchObject({ number: 1, total: 150050 });
  });

  it("shows budgets to finance staff and owners, and lets owners set their own", async () => {
    const id = (await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).find((item) => item.propertyId === ids.prop)!.id;
    expect(await budget(id, ids.landlord)).toMatchObject({ canManage: true });
    expect((await as(ids.landlord, (tx, context) => budgetProperties(tx, context))).map((property) => property.id)).toEqual([ids.prop]);
    await revise(id, { roofing: "1300", heating_cooling: "300" }, "Owner raised roofing.", ids.landlord);
    expect(await budget(id, ids.pm)).toMatchObject({ budget: 160000, canManage: true });
    expect(await budget(id, ids.auditor)).toMatchObject({ canManage: false });
    await expect(revise(id, { roofing: "1" }, "No.", ids.auditor)).rejects.toMatchObject({ code: "forbidden" });
    expect(await budget(id, ids.otherLandlord)).toBeNull();
    expect(await budget(id, ids.mc)).toBeNull();
    expect(await as(ids.mc, (tx, context) => listBudgets(tx, context))).toEqual([]);
    expect((await as(ids.otherLandlord, (tx, context) => listBudgets(tx, context))).some((item) => item.id === id)).toBe(false);
    await expect(revise(id, { roofing: "1" }, "No.", ids.otherLandlord)).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.otherLandlord, (tx, context) => createBudget(tx, context, { propertyId: ids.prop, periodStart: "2030-01-01", periodEnd: "2030-12-31", amounts: { roofing: "1" } }))).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(as(ids.auditor, (tx, context) => createBudget(tx, context, { propertyId: ids.spare, periodStart: "2030-01-01", periodEnd: "2030-12-31", amounts: { roofing: "1" } }))).rejects.toMatchObject({
      code: "forbidden",
    });
    // The property manager is scoped to Victor Villas only.
    expect((await as(ids.pm, (tx, context) => budgetProperties(tx, context))).map((property) => property.id)).toEqual([ids.prop]);
  });

  it("keeps revisions and lines insert-only for the app", async () => {
    const id = (await as(ids.admin, (tx, context) => listBudgets(tx, context, { current: true }))).find((item) => item.propertyId === ids.prop)!.id;
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`update finance.budget_lines set amount = 1 where budget_id = ${id}::uuid`)))).toBe("42501");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`update finance.budget_revisions set total = 1 where budget_id = ${id}::uuid`)))).toBe("42501");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`delete from finance.budgets where id = ${id}::uuid`)))).toBe("42501");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`update finance.budgets set period_end = period_start where id = ${id}::uuid`)))).toBe("42501");
    // The current revision must exist.
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`update finance.budgets set current_revision = 99 where id = ${id}::uuid`)))).toBe("23503");
  });
});
