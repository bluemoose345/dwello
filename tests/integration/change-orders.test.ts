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
import { authorizeWork, decideApproval, getApproval, saveLimits, withdrawApproval, workOrderAuthorization } from "@/modules/finance/approvals";
import { addChangeOrder, workOrderChanges } from "@/modules/finance/change-orders";
import { listNotifications } from "@/modules/notifications/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("change orders", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "mc" | "assistant" | "landlord" | "prop" | "contractor", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function staff(name: string, role: string) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, { propertyId: ids.prop });
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Change Org")).id;
    ids.prop = await createProperty(db, ids.org, "Quebec Street");
    ids.admin = await createUser(db, "Change Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await staff("Change Manager", "property_manager");
    ids.mc = await staff("Change Coordinator", "maintenance_coordinator");
    ids.assistant = await staff("Change Assistant", "admin_assistant");
    ids.landlord = await createUser(db, "Change Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "Change Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.prop, ownerPartyId: owner, startsOn: "2020-01-01" });
    ids.contractor = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Quebec Plumbing" }))).id;
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.prop, delegatedLimit: "500", emergencyLimit: "2000", quotesRequired: 1, rowVersion: null }));
  });

  afterAll(async () => {
    await pool?.end();
  });

  const workOrder = async (id: string) => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
  /** A work order authorized for the amount given, with the contractor assigned. */
  const authorizedWork = async (amount: string, priority = "normal") => {
    const { id } = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Leaking Pipe", description: "Under the sink.", priority, propertyId: ids.prop }),
    );
    let current = await workOrder(id);
    await as(ids.pm, (tx, context) => authorizeWork(tx, context, { workOrderId: id, rowVersion: current.rowVersion, amount }));
    current = await workOrder(id);
    await as(ids.pm, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.contractor, rowVersion: current.rowVersion }));
    return id;
  };
  const change = async (workOrderId: string, userId: string, values: Record<string, string>) => {
    const current = await workOrder(workOrderId);
    return as(userId, (tx, context) => addChangeOrder(tx, context, { workOrderId, rowVersion: current.rowVersion, intent: "authorize", scope: "Replace the trap too.", ...values }));
  };
  const ledger = async (workOrderId: string) => (await as(ids.admin, async (tx, context) => workOrderAuthorization(tx, context, (await getWorkOrder(tx, context, workOrderId))!)))!;
  const changes = async (workOrderId: string, userId = ids.admin) => as(userId, async (tx, context) => workOrderChanges(tx, context, (await getWorkOrder(tx, context, workOrderId))!));
  const decide = async (approvalId: string, userId: string, values: Record<string, string>) => {
    const current = (await as(ids.admin, (tx, context) => getApproval(tx, context, approvalId)))!;
    return as(userId, (tx, context) => decideApproval(tx, context, { approvalId, rowVersion: current.rowVersion, ...values }));
  };

  it("adds a change within the limit: $285 + $25 = $310 authorized", async () => {
    const id = await authorizedWork("285");
    const added = await change(id, ids.pm, { amount: "25" });
    expect(added).toMatchObject({ number: 1, approvalId: null });
    const card = await ledger(id);
    expect(card.total).toBe(31000);
    expect(card.entries.map((entry) => [entry.kind, entry.amount, entry.changeOrderNumber])).toEqual([
      ["delegated", 28500, null],
      ["delegated", 2500, 1],
    ]);
    const list = (await changes(id))!;
    expect(list.items.map((item) => [item.number, item.amount, item.status])).toEqual([[1, 2500, "approved"]]);
    expect(list).toMatchObject({ canAuthorize: true, canRequest: true });
    expect((await workOrder(id)).events.some((event) => event.eventType === "change_order_added" && event.toValue === "Change 1 · $25.00")).toBe(true);
    expect((await workOrder(id)).status).toBe("assigned");
    // Numbers count up per work order.
    expect((await change(id, ids.pm, { amount: "10" })).number).toBe(2);
  });

  it("sends a change over the limit for approval and adds it once approved", async () => {
    const id = await authorizedWork("450");
    await expect(change(id, ids.pm, { amount: "100" })).rejects.toMatchObject({ code: "conflict", message: "This is over the approval limit. Request approval." });
    await expect(change(id, ids.mc, { amount: "100" })).rejects.toMatchObject({ code: "forbidden" });
    const { approvalId } = await change(id, ids.mc, { amount: "100", intent: "request", note: "Corroded valve." });
    expect(approvalId).not.toBeNull();
    expect((await workOrder(id)).status).toBe("assigned");
    expect((await changes(id))!.items[0]).toMatchObject({ status: "pending", approvalId });
    expect((await changes(id))!).toMatchObject({ canAuthorize: false, canRequest: false });
    await expect(change(id, ids.pm, { amount: "5" })).rejects.toMatchObject({ message: "Waiting for approval." });

    const detail = (await as(ids.landlord, (tx, context) => getApproval(tx, context, approvalId!)))!;
    expect(detail).toMatchObject({ amount: 10000, authorizedTotal: 45000, changeOrder: { number: 1, scope: "Replace the trap too." }, contractorName: "Quebec Plumbing", canDecide: true });
    const notices = await as(ids.landlord, (tx, context) => listNotifications(tx, context));
    expect(notices.find((notice) => notice.resourceId === approvalId)).toMatchObject({ title: "Change Approval", portal: "landlord" });

    await decide(approvalId!, ids.landlord, { decision: "approved", maximum: "120", conditions: "Brass valve." });
    const card = await ledger(id);
    expect(card.total).toBe(57000);
    expect(card.entries.at(-1)).toMatchObject({ kind: "approved", amount: 12000, changeOrderNumber: 1, conditions: "Brass valve." });
    expect((await changes(id))!.items[0]).toMatchObject({ status: "approved" });
    expect((await workOrder(id)).status).toBe("assigned");
    // Later requests show what was authorized when they were made.
    const second = await change(id, ids.mc, { amount: "30", intent: "request" });
    expect((await as(ids.admin, (tx, context) => getApproval(tx, context, second.approvalId!)))!.authorizedTotal).toBe(57000);
  });

  it("declines or withdraws a change without touching the work", async () => {
    const id = await authorizedWork("400");
    const declined = await change(id, ids.mc, { amount: "300", intent: "request" });
    await expect(decide(declined.approvalId!, ids.landlord, { decision: "declined" })).rejects.toMatchObject({ message: "Give the reason." });
    await decide(declined.approvalId!, ids.landlord, { decision: "declined", note: "Not needed." });
    expect((await changes(id))!.items[0]).toMatchObject({ status: "declined" });
    expect((await workOrder(id)).status).toBe("assigned");
    expect((await ledger(id)).total).toBe(40000);

    const withdrawn = await change(id, ids.mc, { amount: "300", intent: "request" });
    const current = (await as(ids.admin, (tx, context) => getApproval(tx, context, withdrawn.approvalId!)))!;
    await as(ids.mc, (tx, context) => withdrawApproval(tx, context, { approvalId: withdrawn.approvalId, rowVersion: current.rowVersion }));
    expect((await changes(id))!.items.map((item) => item.status)).toEqual(["declined", "withdrawn"]);
  });

  it("closes an open change when the work order is cancelled", async () => {
    const id = await authorizedWork("400");
    const { approvalId } = await change(id, ids.mc, { amount: "300", intent: "request" });
    const current = await workOrder(id);
    await as(ids.pm, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: "cancelled", rowVersion: current.rowVersion }));
    expect((await as(ids.admin, (tx, context) => getApproval(tx, context, approvalId!)))).toMatchObject({ status: "withdrawn", canDecide: false });
    expect((await changes(id))!.items[0]).toMatchObject({ status: "withdrawn" });
    expect((await changes(id))!).toMatchObject({ canAuthorize: false, canRequest: false });
  });

  it("documents an emergency change over the limit", async () => {
    const id = await authorizedWork("1500", "emergency");
    await expect(change(id, ids.pm, { amount: "1000" })).rejects.toMatchObject({ message: "Give the emergency reason." });
    await change(id, ids.pm, { amount: "1000", note: "Flooding." });
    expect((await ledger(id)).entries.at(-1)).toMatchObject({ kind: "emergency", amount: 100000, note: "Flooding.", changeOrderNumber: 1 });
  });

  it("checks the stage, the input and who can see changes", async () => {
    const { id } = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Dripping Tap", description: "Kitchen.", priority: "normal", propertyId: ids.prop }),
    );
    await expect(change(id, ids.pm, { amount: "25" })).rejects.toMatchObject({ message: "Changes can't be added at this stage." });
    expect((await changes(id))!).toMatchObject({ items: [], canAuthorize: false, canRequest: false });
    const authorized = await authorizedWork("100");
    await expect(change(authorized, ids.pm, { amount: "25", scope: " " })).rejects.toMatchObject({ message: "Describe the change." });
    await expect(change(authorized, ids.pm, { amount: "abc" })).rejects.toMatchObject({ message: "Enter amounts like 1250.00." });
    await expect(change(authorized, ids.pm, { amount: "0" })).rejects.toMatchObject({ message: "Enter the amount." });
    await expect(change(authorized, ids.assistant, { amount: "25" })).rejects.toMatchObject({ code: "forbidden" });
    expect(await changes(authorized, ids.assistant)).toBeNull();
  });

  it("keeps a change's scope and amount fixed for the app", async () => {
    const attempt = (statement: ReturnType<typeof sql>) => withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db);
    const denied = { cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }) };
    await expect(attempt(sql`update finance.change_orders set amount = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.change_orders set scope = 'x'`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`delete from finance.change_orders`)).rejects.toMatchObject(denied);
  });
});
