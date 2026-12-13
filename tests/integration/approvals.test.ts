import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createContractor } from "@/modules/contractors/service";
import { assignContractor, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { getQuote, localToday, quotesForWorkOrder, recordQuoteVersion, requestQuote, selectQuote } from "@/modules/finance/quotes";
import {
  authorizeWork,
  decideApproval,
  getApproval,
  listApprovals,
  pendingApprovalCount,
  propertyLimits,
  requestApproval,
  respondToApproval,
  saveLimits,
  withdrawApproval,
  workOrderAuthorization,
} from "@/modules/finance/approvals";
import { listNotifications } from "@/modules/notifications/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

function day(offset: number): string {
  return localToday("America/New_York", new Date(Date.now() + offset * 86_400_000));
}

describeDb("approvals", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "otherOrg" | "admin" | "pm" | "mc" | "assistant" | "accounts" | "landlord" | "otherLandlord" | "tenant" | "otherAdmin" | "propA" | "propB" | "propC" | "unitA1" | "acme" | "beta",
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
    ids.org = (await createOrganization(db, "Approval Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Approval Org")).id;
    ids.propA = await createProperty(db, ids.org, "November Court");
    ids.propB = await createProperty(db, ids.org, "Oscar Place");
    ids.propC = await createProperty(db, ids.org, "Papa House");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await staff("Approval Admin", "org_admin");
    ids.pm = await staff("Approval Manager", "property_manager", { propertyId: ids.propA });
    ids.mc = await staff("Approval Coordinator", "maintenance_coordinator", { propertyId: ids.propA });
    ids.accounts = await staff("Approval Accounts", "accounts_officer");
    ids.assistant = await staff("Approval Assistant", "admin_assistant");
    ids.landlord = await staff("Approval Landlord", "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "Approval Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: owner, startsOn: "2020-01-01" });
    ids.otherLandlord = await staff("Other Landlord", "landlord");
    const otherOwner = await linkParty(db, ids.org, ids.otherLandlord, "Other Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propB, ownerPartyId: otherOwner, startsOn: "2020-01-01" });
    ids.tenant = await staff("Approval Tenant", "tenant");
    const party = await linkParty(db, ids.org, ids.tenant, "Approval Tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    ids.otherAdmin = await createUser(db, "Other Approval Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "November Heating" }))).id;
    ids.beta = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Oscar Furnaces" }))).id;
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, delegatedLimit: "500", emergencyLimit: "2,000", quotesRequired: 2, rowVersion: null }));
  });

  afterAll(async () => {
    await pool?.end();
  });

  const newWorkOrder = (priority = "normal", propertyId = ids.propA) =>
    as(ids.admin, (tx, context) => createWorkOrder(tx, context, { category: "heating_cooling", title: "No Heat", description: "Furnace out.", priority, propertyId }));
  const workOrder = async (id: string) => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
  const quoted = async (workOrderId: string, contractorId: string, labour: string) => {
    const { id } = await as(ids.admin, (tx, context) => requestQuote(tx, context, { workOrderId, contractorId }));
    await as(ids.admin, (tx, context) => recordQuoteVersion(tx, context, { quoteId: id, receivedOn: day(0), validUntil: day(30), scope: "Replace igniter.", amounts: { labour } }));
    return id;
  };
  const select = async (quoteId: string, userId = ids.pm) => {
    const quote = (await as(ids.admin, (tx, context) => getQuote(tx, context, quoteId)))!;
    await as(userId, (tx, context) => selectQuote(tx, context, { quoteId, versionId: quote.latest!.id, rowVersion: quote.rowVersion, note: "Best value." }));
  };
  const authorize = async (workOrderId: string, userId: string, extra: Record<string, string> = {}) => {
    const current = await workOrder(workOrderId);
    return as(userId, (tx, context) => authorizeWork(tx, context, { workOrderId, rowVersion: current.rowVersion, ...extra }));
  };
  const askApproval = async (workOrderId: string, userId = ids.pm, extra: Record<string, string> = {}) => {
    const current = await workOrder(workOrderId);
    return as(userId, (tx, context) => requestApproval(tx, context, { workOrderId, rowVersion: current.rowVersion, note: "Over the limit.", ...extra }));
  };
  const approval = (id: string, userId = ids.admin) => as(userId, (tx, context) => getApproval(tx, context, id));
  const decide = async (id: string, userId: string, values: Record<string, string>) => {
    const current = (await approval(id))!;
    return as(userId, (tx, context) => decideApproval(tx, context, { approvalId: id, rowVersion: current.rowVersion, ...values }));
  };
  const ledger = async (workOrderId: string) => {
    const current = await workOrder(workOrderId);
    return (await as(ids.admin, (tx, context) => workOrderAuthorization(tx, context, current)))!;
  };
  const notices = (userId: string) => as(userId, (tx, context) => listNotifications(tx, context));

  it("authorizes work within the delegated limit and declines the other quotes", async () => {
    const { id } = await newWorkOrder();
    const acme = await quoted(id, ids.acme, "400");
    const beta = await quoted(id, ids.beta, "450");
    await select(acme);
    // The choice can change until the work is authorized.
    await select(beta);
    let quotes = await as(ids.admin, (tx, context) => quotesForWorkOrder(tx, context, { id, propertyId: ids.propA }));
    expect(quotes.map((quote) => quote.status)).toEqual(["received", "selected"]);
    await select(acme);

    await expect(authorize(id, ids.mc)).rejects.toMatchObject({ code: "forbidden" });
    await authorize(id, ids.pm);
    expect((await workOrder(id)).status).toBe("authorized");
    const card = await ledger(id);
    expect(card).toMatchObject({ authorized: true, total: 40000, open: null, canAuthorize: false, canRequest: false });
    expect(card.entries.map((entry) => [entry.kind, entry.amount, entry.quoteReference !== null])).toEqual([["delegated", 40000, true]]);
    quotes = await as(ids.admin, (tx, context) => quotesForWorkOrder(tx, context, { id, propertyId: ids.propA }));
    expect(quotes.map((quote) => [quote.status, quote.decisionNote])).toEqual([
      ["selected", "Best value."],
      ["declined", "Another quote selected."],
    ]);
    // Staff without approval access see the work order but no amounts.
    const assistantView = (await as(ids.assistant, (tx, context) => getWorkOrder(tx, context, id)))!;
    expect(assistantView.events.some((event) => event.eventType === "authorized")).toBe(false);
    expect((await workOrder(id)).events.some((event) => event.eventType === "authorized")).toBe(true);
    expect(await as(ids.assistant, (tx, context) => workOrderAuthorization(tx, context, assistantView))).toBeNull();
    // Only the selected contractor can be assigned.
    const current = await workOrder(id);
    await as(ids.pm, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, rowVersion: current.rowVersion }));
    expect((await workOrder(id)).status).toBe("assigned");
  });

  it("needs the owner's approval above the limit, with enough quotes", async () => {
    const { id } = await newWorkOrder();
    const acme = await quoted(id, ids.acme, "1200");
    await select(acme);
    await expect(authorize(id, ids.pm)).rejects.toMatchObject({ code: "conflict", message: "This is over the approval limit. Request approval." });
    await expect(askApproval(id)).rejects.toMatchObject({ code: "conflict", message: "Get at least 2 quotes first." });
    const beta = await quoted(id, ids.beta, "1500");
    const { id: approvalId, reference } = await askApproval(id, ids.mc);
    expect(reference).toMatch(/^APR-\d{6}$/);
    expect((await workOrder(id)).status).toBe("awaiting_authorization");

    // While it waits: no assignment, no switching quotes, no second request.
    const current = await workOrder(id);
    await expect(as(ids.pm, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, rowVersion: current.rowVersion }))).rejects.toMatchObject({
      message: "Waiting for approval.",
    });
    await expect(select(beta)).rejects.toMatchObject({ message: "Withdraw the approval request first." });
    await expect(askApproval(id)).rejects.toMatchObject({ message: "Waiting for approval." });

    // Owners of the property and administrators are asked; the requester isn't.
    expect((await notices(ids.landlord)).find((notice) => notice.resourceId === approvalId)).toMatchObject({ portal: "landlord", title: "Approval Needed" });
    expect((await notices(ids.admin)).find((notice) => notice.resourceId === approvalId)).toMatchObject({ portal: "manager", title: "Approval Needed" });
    expect((await notices(ids.otherLandlord)).some((notice) => notice.resourceId === approvalId)).toBe(false);
    expect(await as(ids.landlord, (tx, context) => pendingApprovalCount(tx, context))).toBeGreaterThanOrEqual(1);
    expect(await as(ids.otherLandlord, (tx, context) => pendingApprovalCount(tx, context))).toBe(0);

    const detail = (await approval(approvalId, ids.landlord))!;
    expect(detail).toMatchObject({ amount: 120000, status: "pending", quoteReference: expect.stringMatching(/^QT-/), quoteVersion: 1, canDecide: true, canWithdraw: false });
    await expect(decide(approvalId, ids.landlord, { decision: "approved", maximum: "1000" })).rejects.toMatchObject({
      message: "The maximum can't be less than the amount asked for.",
    });
    await decide(approvalId, ids.landlord, { decision: "approved", maximum: "1,300", conditions: "Finish by Friday." });

    expect((await workOrder(id)).status).toBe("authorized");
    const card = await ledger(id);
    expect(card.entries.map((entry) => [entry.kind, entry.amount, entry.approvalReference, entry.conditions])).toEqual([["approved", 130000, reference, "Finish by Friday."]]);
    const decided = (await approval(approvalId))!;
    expect(decided.status).toBe("approved");
    expect(decided.entries.map((entry) => [entry.action, entry.approvedAmount])).toEqual([
      ["requested", null],
      ["approved", 130000],
    ]);
    expect((await notices(ids.mc)).find((notice) => notice.resourceId === approvalId)).toMatchObject({ portal: "manager", title: "Work Approved" });
    // Approval numbers aren't shown: not on the timeline, not in notifications.
    const approvalEvents = (await workOrder(id)).events.filter((event) => event.eventType.startsWith("approval_"));
    expect(approvalEvents.map((event) => [event.eventType, event.toValue])).toEqual([
      ["approval_requested", "$1,200.00"],
      ["approval_approved", "$1,300.00"],
    ]);
    expect((await notices(ids.landlord)).filter((notice) => notice.resourceId === approvalId).every((notice) => !notice.detail?.includes("APR-"))).toBe(true);
    // Decided requests can't be decided again.
    await expect(decide(approvalId, ids.admin, { decision: "declined", note: "No." })).rejects.toMatchObject({ code: "conflict", message: "This approval is closed." });
  });

  it("asks a question, takes the answer and declines with a reason", async () => {
    const { id } = await newWorkOrder();
    const acme = await quoted(id, ids.acme, "900");
    await quoted(id, ids.beta, "950");
    await select(acme);
    const { id: approvalId } = await askApproval(id);
    await expect(decide(approvalId, ids.landlord, { decision: "info_requested" })).rejects.toMatchObject({ message: "Enter your question." });
    await decide(approvalId, ids.landlord, { decision: "info_requested", note: "Is the part under warranty?" });
    expect((await approval(approvalId))!.status).toBe("info_requested");
    expect((await notices(ids.pm)).find((notice) => notice.resourceId === approvalId && notice.title === "Question on Approval")).toBeTruthy();
    const stale = (await approval(approvalId))!.rowVersion;
    await as(ids.pm, async (tx, context) => respondToApproval(tx, context, { approvalId, rowVersion: stale, note: "Yes, one year." }));
    expect((await approval(approvalId))!.status).toBe("pending");
    // A decision made on what the approver saw before the answer is refused.
    await expect(as(ids.landlord, (tx, context) => decideApproval(tx, context, { approvalId, rowVersion: stale, decision: "approved" }))).rejects.toMatchObject({
      code: "version_conflict",
    });
    await expect(decide(approvalId, ids.landlord, { decision: "declined" })).rejects.toMatchObject({ message: "Give the reason." });
    await decide(approvalId, ids.landlord, { decision: "declined", note: "Too expensive." });
    expect((await workOrder(id)).status).toBe("awaiting_quote");
    const quote = (await as(ids.admin, (tx, context) => getQuote(tx, context, acme)))!;
    expect(quote).toMatchObject({ status: "declined", decisionNote: "Approval declined: Too expensive." });
    expect((await ledger(id)).authorized).toBe(false);
  });

  it("lets staff withdraw a request and choose again", async () => {
    const { id } = await newWorkOrder();
    const acme = await quoted(id, ids.acme, "800");
    const beta = await quoted(id, ids.beta, "700");
    await select(acme);
    const { id: approvalId } = await askApproval(id);
    const current = (await approval(approvalId))!;
    await expect(as(ids.landlord, (tx, context) => withdrawApproval(tx, context, { approvalId, rowVersion: current.rowVersion }))).rejects.toMatchObject({ code: "forbidden" });
    await as(ids.pm, (tx, context) => withdrawApproval(tx, context, { approvalId, rowVersion: current.rowVersion, note: "Cheaper option." }));
    expect((await approval(approvalId))!.status).toBe("withdrawn");
    await select(beta);
    const second = await askApproval(id);
    expect((await approval(second.id))!.amount).toBe(70000);
  });

  it("shows and decides approvals only for the property's owners and administrators", async () => {
    const { id } = await newWorkOrder();
    const acme = await quoted(id, ids.acme, "600");
    await quoted(id, ids.beta, "650");
    await select(acme);
    const { id: approvalId } = await askApproval(id);
    for (const userId of [ids.admin, ids.pm, ids.mc, ids.accounts, ids.landlord]) {
      expect((await approval(approvalId, userId))?.id).toBe(approvalId);
      expect((await as(userId, (tx, context) => listApprovals(tx, context))).some((item) => item.id === approvalId)).toBe(true);
    }
    for (const userId of [ids.otherLandlord, ids.tenant]) {
      expect(await approval(approvalId, userId)).toBeNull();
      expect((await as(userId, (tx, context) => listApprovals(tx, context))).some((item) => item.id === approvalId)).toBe(false);
    }
    expect(await as(ids.otherAdmin, (tx, context) => getApproval(tx, context, approvalId), ids.otherOrg)).toBeNull();
    expect((await approval(approvalId, ids.pm))!.canDecide).toBe(false);
    await expect(decide(approvalId, ids.pm, { decision: "approved" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(decide(approvalId, ids.accounts, { decision: "approved" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(decide(approvalId, ids.otherLandlord, { decision: "approved" })).rejects.toMatchObject({ code: "not_found" });
    await expect(decide(approvalId, ids.tenant, { decision: "approved" })).rejects.toMatchObject({ code: "not_found" });
    // An administrator may decide too.
    await decide(approvalId, ids.admin, { decision: "approved" });
    expect((await ledger(id)).total).toBe(60000);
  });

  it("documents emergency work over the limit without waiting for approval", async () => {
    const { id } = await newWorkOrder("emergency");
    await expect(authorize(id, ids.pm, { amount: "2500" })).rejects.toMatchObject({ message: "Give the emergency reason." });
    await authorize(id, ids.pm, { amount: "2500", note: "No heat at 10°F." });
    const card = await ledger(id);
    expect(card.entries.map((entry) => [entry.kind, entry.amount, entry.note])).toEqual([["emergency", 250000, "No heat at 10°F."]]);
    expect((await workOrder(id)).status).toBe("authorized");
    // Within the emergency limit it is an ordinary delegated authorization.
    const second = await newWorkOrder("emergency");
    await authorize(second.id, ids.pm, { amount: "1,500" });
    expect((await ledger(second.id)).entries[0]).toMatchObject({ kind: "delegated", amount: 150000 });
  });

  it("asks for an amount on unpriced work only where limits apply", async () => {
    const limited = await newWorkOrder();
    let current = await workOrder(limited.id);
    await expect(as(ids.pm, (tx, context) => assignContractor(tx, context, { workOrderId: limited.id, contractorId: ids.acme, rowVersion: current.rowVersion }))).rejects.toMatchObject({
      message: "Authorize an amount first.",
    });
    await expect(authorize(limited.id, ids.pm)).rejects.toMatchObject({ message: "Enter the amount." });
    await authorize(limited.id, ids.pm, { amount: "450" });
    current = await workOrder(limited.id);
    await as(ids.pm, (tx, context) => assignContractor(tx, context, { workOrderId: limited.id, contractorId: ids.acme, rowVersion: current.rowVersion }));

    // No limits at the property: assigning authorizes the work as before, unpriced.
    const open = await newWorkOrder("normal", ids.propC);
    current = await workOrder(open.id);
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: open.id, contractorId: ids.acme, rowVersion: current.rowVersion }));
    expect((await ledger(open.id)).entries.map((entry) => [entry.kind, entry.amount])).toEqual([["delegated", null]]);
    // Coordinators can't authorize, so they can't assign unauthorized work.
    const other = await newWorkOrder();
    current = await workOrder(other.id);
    await expect(as(ids.mc, (tx, context) => assignContractor(tx, context, { workOrderId: other.id, contractorId: ids.acme, rowVersion: current.rowVersion }))).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("lets owners and administrators set limits", async () => {
    const limits = (await as(ids.landlord, (tx, context) => propertyLimits(tx, context, ids.propA)))!;
    expect(limits).toMatchObject({ delegatedLimit: 50000, emergencyLimit: 200000, quotesRequired: 2, canManage: true });
    expect((await as(ids.pm, (tx, context) => propertyLimits(tx, context, ids.propA)))!.canManage).toBe(false);
    expect(await as(ids.otherLandlord, (tx, context) => propertyLimits(tx, context, ids.propA))).toBeNull();
    await expect(as(ids.pm, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, delegatedLimit: "9999", quotesRequired: 1, rowVersion: limits.rowVersion }))).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(as(ids.otherLandlord, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, quotesRequired: 1, rowVersion: limits.rowVersion }))).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(as(ids.landlord, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, delegatedLimit: "abc", quotesRequired: 1, rowVersion: limits.rowVersion }))).rejects.toMatchObject({
      message: "Enter amounts like 1250.00.",
    });
    await as(ids.landlord, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, delegatedLimit: "750", emergencyLimit: "", quotesRequired: 2, rowVersion: limits.rowVersion }));
    expect(await as(ids.admin, (tx, context) => propertyLimits(tx, context, ids.propA))).toMatchObject({ delegatedLimit: 75000, emergencyLimit: null });
    await expect(as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, quotesRequired: 1, rowVersion: limits.rowVersion }))).rejects.toMatchObject({
      code: "version_conflict",
    });
    // Put the limits back for the other tests.
    const now = (await as(ids.admin, (tx, context) => propertyLimits(tx, context, ids.propA)))!;
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, delegatedLimit: "500", emergencyLimit: "2000", quotesRequired: 2, rowVersion: now.rowVersion }));
  });

  it("keeps decisions and the authorization ledger immutable for the app", async () => {
    const attempt = (statement: ReturnType<typeof sql>) => withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db);
    const denied = { cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }) };
    await expect(attempt(sql`update finance.approval_decisions set note = 'x'`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.work_authorizations set amount = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.approval_requests set amount = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`delete from finance.approval_requests`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`delete from finance.work_authorizations`)).rejects.toMatchObject(denied);
  });
});
