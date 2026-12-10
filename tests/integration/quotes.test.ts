import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createContractor, getContractor, updateContractor } from "@/modules/contractors/service";
import { assignContractor, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { declineQuote, getQuote, localToday, quotesForWorkOrder, recordQuoteVersion, requestQuote, selectQuote } from "@/modules/finance/quotes";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

function day(offset: number): string {
  return localToday("America/New_York", new Date(Date.now() + offset * 86_400_000));
}

describeDb("quotes", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "otherOrg" | "admin" | "pm" | "accounts" | "auditor" | "tech" | "landlord" | "tenant" | "otherAdmin" | "propA" | "propB" | "unitA1" | "acme" | "beta" | "gamma" | "banned",
    string
  >;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  async function staff(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Quote Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Quote Org")).id;
    ids.propA = await createProperty(db, ids.org, "Juliet Court");
    ids.propB = await createProperty(db, ids.org, "Kilo Place");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await staff("Quote Admin", "org_admin");
    ids.pm = await staff("Quote Manager", "property_manager", { propertyId: ids.propB });
    ids.accounts = await staff("Quote Accounts", "accounts_officer");
    ids.auditor = await staff("Quote Auditor", "auditor");
    ids.tech = await staff("Quote Tech", "technician");
    ids.landlord = await staff("Quote Landlord", "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "Quote Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: owner, startsOn: "2020-01-01" });
    ids.tenant = await staff("Quote Tenant", "tenant");
    const party = await linkParty(db, ids.org, ids.tenant, "Quote Tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    ids.otherAdmin = await createUser(db, "Other Quote Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Juliet Roofing", trades: ["roofing"] }))).id;
    ids.beta = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Kilo Roofs" }))).id;
    ids.gamma = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Lima Gutters" }))).id;
    ids.banned = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Mike Never" }))).id;
    const banned = (await as(ids.admin, (tx, context) => getContractor(tx, context, ids.banned)))!;
    await as(ids.admin, (tx, context) => updateContractor(tx, context, ids.banned, { name: "Mike Never", status: "do_not_use" }, banned.rowVersion));
  });

  afterAll(async () => {
    await pool?.end();
  });

  const newWorkOrder = (propertyId = ids.propA) =>
    as(ids.admin, (tx, context) => createWorkOrder(tx, context, { category: "roofing", title: "Roof Leak", description: "Shingles missing.", priority: "normal", propertyId }));
  const workOrderStatus = async (id: string) => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!.status;
  const ask = (workOrderId: string, contractorId: string, userId = ids.admin) => as(userId, (tx, context) => requestQuote(tx, context, { workOrderId, contractorId, dueOn: day(7) }));
  const record = (quoteId: string, amounts: Record<string, string>, extra: Record<string, string> = {}, userId = ids.admin) =>
    as(userId, (tx, context) => recordQuoteVersion(tx, context, { quoteId, receivedOn: day(0), validUntil: day(30), scope: "Replace flashing.", amounts, ...extra }));
  const quote = (quoteId: string, userId = ids.admin) => as(userId, (tx, context) => getQuote(tx, context, quoteId));

  it("asks contractors for quotes and moves a draft work order to Awaiting Quote", async () => {
    const workOrder = await newWorkOrder();
    expect(await workOrderStatus(workOrder.id)).toBe("draft");
    const first = await ask(workOrder.id, ids.acme);
    expect(first.reference).toMatch(/^QT-\d{6}$/);
    expect(await workOrderStatus(workOrder.id)).toBe("awaiting_quote");
    await expect(ask(workOrder.id, ids.acme)).rejects.toMatchObject({ code: "conflict" });
    await expect(ask(workOrder.id, ids.banned)).rejects.toMatchObject({ code: "validation_failed", message: "This contractor can't be used." });
    await ask(workOrder.id, ids.beta);
    const list = await as(ids.admin, (tx, context) => quotesForWorkOrder(tx, context, { id: workOrder.id, propertyId: ids.propA }));
    expect(list.map((item) => [item.contractorName, item.status, item.latest])).toEqual([
      ["Juliet Roofing", "requested", null],
      ["Kilo Roofs", "requested", null],
    ]);
    const detail = await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrder.id));
    expect(detail!.events.filter((event) => event.eventType === "quote_requested").map((event) => event.toValue)).toEqual(["Juliet Roofing", "Kilo Roofs"]);
  });

  it("records each figure as a new version with an exact total", async () => {
    const workOrder = await newWorkOrder();
    const { id } = await ask(workOrder.id, ids.acme);
    await record(id, { labour: "1,200.50", materials: "300", discount: "100.5", tax: "84" });
    let detail = await quote(id);
    expect(detail!.status).toBe("received");
    expect(detail!.latest).toMatchObject({ version: 1, total: 148400, amounts: { labour: 120050, materials: 30000, equipment: 0, travel: 0, discount: 10050, tax: 8400 }, currency: "USD" });
    await record(id, { labour: "1100", materials: "300", tax: "84" }, { externalReference: "JR-77" });
    detail = await quote(id);
    expect(detail!.versions.map((version) => [version.version, version.total])).toEqual([
      [2, 148400],
      [1, 148400],
    ]);
    expect(detail!.latest!.externalReference).toBe("JR-77");

    await expect(record(id, { labour: "12.345" })).rejects.toMatchObject({ code: "validation_failed", message: "Enter amounts like 1250.00." });
    await expect(record(id, {})).rejects.toMatchObject({ message: "Enter the quoted amounts." });
    await expect(record(id, { labour: "10", discount: "20" })).rejects.toMatchObject({ message: "The discount is more than the quote." });
    await expect(record(id, { labour: "10" }, { validUntil: day(-1) })).rejects.toMatchObject({ code: "validation_failed", message: "Valid Until must be on or after the date received." });
    // The database refuses a total that doesn't add up, whatever the caller.
    await expect(
      db.execute(sql`insert into finance.quote_versions (organization_id, quote_id, version, received_on, currency, labour, total, scope)
        values (${ids.org}::uuid, ${id}::uuid, 99, current_date, 'USD', 10, 11, 'x')`),
    ).rejects.toMatchObject({ cause: expect.objectContaining({ constraint: "quote_versions_total_check" }) });
  });

  it("shows quotes to staff and owners of the property only", async () => {
    const workOrder = await newWorkOrder();
    const { id } = await ask(workOrder.id, ids.acme);
    await record(id, { labour: "500" });
    const target = { id: workOrder.id, propertyId: ids.propA };
    for (const userId of [ids.admin, ids.accounts, ids.auditor, ids.landlord]) {
      expect((await as(userId, (tx, context) => quotesForWorkOrder(tx, context, target))).length).toBe(1);
      expect((await quote(id, userId))?.latest?.total).toBe(50000);
    }
    for (const userId of [ids.pm, ids.tech, ids.tenant]) {
      expect(await as(userId, (tx, context) => quotesForWorkOrder(tx, context, target))).toEqual([]);
      expect(await quote(id, userId)).toBeNull();
    }
    expect(await as(ids.otherAdmin, (tx, context) => getQuote(tx, context, id), ids.otherOrg)).toBeNull();
    expect((await quote(id, ids.admin))!.canManage).toBe(true);
    expect((await quote(id, ids.landlord))!.canManage).toBe(false);
  });

  it("lets only quote managers change quotes", async () => {
    const workOrder = await newWorkOrder();
    await expect(ask(workOrder.id, ids.acme, ids.accounts)).rejects.toMatchObject({ code: "forbidden" });
    await expect(ask(workOrder.id, ids.acme, ids.landlord)).rejects.toMatchObject({ code: "forbidden" });
    await expect(ask(workOrder.id, ids.acme, ids.tenant)).rejects.toMatchObject({ code: "not_found" });
    await expect(ask(workOrder.id, ids.acme, ids.pm)).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.otherAdmin, (tx, context) => requestQuote(tx, context, { workOrderId: workOrder.id, contractorId: ids.acme }), ids.otherOrg)).rejects.toMatchObject({ code: "not_found" });
  });

  it("selects one with a reason and keeps the rest open until the work is authorized", async () => {
    const workOrder = await newWorkOrder();
    const acme = await ask(workOrder.id, ids.acme);
    const beta = await ask(workOrder.id, ids.beta);
    const gamma = await ask(workOrder.id, ids.gamma);
    await record(acme.id, { labour: "285" });
    await record(beta.id, { labour: "250" });
    const latest = (await quote(acme.id))!;

    await expect(as(ids.admin, (tx, context) => selectQuote(tx, context, { quoteId: acme.id, versionId: latest.latest!.id, rowVersion: latest.rowVersion, note: "" }))).rejects.toMatchObject({
      message: "Give the reason for choosing it.",
    });
    await expect(
      as(ids.admin, (tx, context) => selectQuote(tx, context, { quoteId: gamma.id, versionId: latest.latest!.id, rowVersion: 1, note: "Fast." })),
    ).rejects.toMatchObject({ message: "Record the quote first." });
    await as(ids.admin, (tx, context) => selectQuote(tx, context, { quoteId: acme.id, versionId: latest.latest!.id, rowVersion: latest.rowVersion, note: "Earliest start; warranty." }));

    let list = await as(ids.admin, (tx, context) => quotesForWorkOrder(tx, context, { id: workOrder.id, propertyId: ids.propA }));
    expect(list.map((item) => [item.contractorName, item.status, item.decisionNote])).toEqual([
      ["Juliet Roofing", "selected", "Earliest start; warranty."],
      ["Kilo Roofs", "received", null],
      ["Lima Gutters", "requested", null],
    ]);
    expect(list[0]!.selectedVersionId).toBe(latest.latest!.id);
    expect(list[1]!.latest!.total).toBe(25000);
    expect(await workOrderStatus(workOrder.id)).toBe("awaiting_authorization");
    await expect(record(acme.id, { labour: "300" })).rejects.toMatchObject({ code: "conflict", message: "This quote is closed." });

    // Switching the choice puts the first one back.
    const other = (await quote(beta.id))!;
    await as(ids.admin, (tx, context) => selectQuote(tx, context, { quoteId: beta.id, versionId: other.latest!.id, rowVersion: other.rowVersion, note: "Cheaper." }));
    list = await as(ids.admin, (tx, context) => quotesForWorkOrder(tx, context, { id: workOrder.id, propertyId: ids.propA }));
    expect(list.map((item) => item.status)).toEqual(["received", "selected", "requested"]);

    // Assigning the selected contractor authorizes the work; the rest are declined and kept.
    const current = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrder.id)))!;
    await expect(as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: workOrder.id, contractorId: ids.acme, rowVersion: current.rowVersion }))).rejects.toMatchObject({
      message: "Assign Kilo Roofs, whose quote was selected.",
    });
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: workOrder.id, contractorId: ids.beta, rowVersion: current.rowVersion }));
    list = await as(ids.admin, (tx, context) => quotesForWorkOrder(tx, context, { id: workOrder.id, propertyId: ids.propA }));
    expect(list.map((item) => [item.contractorName, item.status, item.decisionNote])).toEqual([
      ["Juliet Roofing", "declined", "Another quote selected."],
      ["Kilo Roofs", "selected", "Cheaper."],
      ["Lima Gutters", "declined", "Another quote selected."],
    ]);
  });

  it("refuses an expired or outdated version", async () => {
    const workOrder = await newWorkOrder();
    const { id } = await ask(workOrder.id, ids.acme);
    await record(id, { labour: "100" }, { receivedOn: day(-10), validUntil: day(-1) });
    let detail = (await quote(id))!;
    expect(detail.latest!.expired).toBe(true);
    await expect(as(ids.admin, (tx, context) => selectQuote(tx, context, { quoteId: id, versionId: detail.latest!.id, rowVersion: detail.rowVersion, note: "Cheap." }))).rejects.toMatchObject({
      message: "This quote has expired. Record a new version first.",
    });
    const stale = detail.latest!.id;
    await record(id, { labour: "110" });
    detail = (await quote(id))!;
    await expect(as(ids.admin, (tx, context) => selectQuote(tx, context, { quoteId: id, versionId: stale, rowVersion: detail.rowVersion, note: "Cheap." }))).rejects.toMatchObject({
      code: "version_conflict",
    });
    await as(ids.admin, (tx, context) => declineQuote(tx, context, { quoteId: id, rowVersion: detail.rowVersion, note: "Too slow." }));
    expect((await quote(id))!).toMatchObject({ status: "declined", decisionNote: "Too slow." });
  });

  it("closes quoting once the work is assigned", async () => {
    const workOrder = await newWorkOrder();
    await ask(workOrder.id, ids.acme);
    const current = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrder.id)))!;
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: workOrder.id, contractorId: ids.acme, rowVersion: current.rowVersion }));
    await expect(ask(workOrder.id, ids.beta)).rejects.toMatchObject({ code: "conflict", message: "Quotes can't be changed at this stage." });
  });

  it("keeps versions immutable and quotes undeletable for the app", async () => {
    const attempt = (statement: ReturnType<typeof sql>) => withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db);
    const denied = { cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }) };
    await expect(attempt(sql`update finance.quote_versions set total = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.quotes set contractor_id = contractor_id`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`delete from finance.quotes`)).rejects.toMatchObject(denied);
  });
});
