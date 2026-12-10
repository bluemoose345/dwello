import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { requests, workOrders } from "@/modules/maintenance/schema";
import { createContractor, addContact, updateContractor, getContractor } from "@/modules/contractors/service";
import { createRequest, getRequest } from "@/modules/maintenance/requests";
import {
  addWorkOrderNote,
  assignContractor,
  changeWorkOrderStatus,
  createWorkOrder,
  getOwnerWorkOrder,
  getWorkOrder,
  linkRequest,
  listWorkOrders,
  workOrderOptions,
  workOrderSummary,
  workOrdersForRequest,
} from "@/modules/maintenance/work-orders";
import {
  TEST_DATABASE_URL,
  addMember,
  assignRole,
  createOrganization,
  createProperty,
  createTestDatabase,
  createUnit,
  createUser,
  linkParty,
  pgErrorCode,
} from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("work orders", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "admin" | "pm" | "assistant" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "acme" | "acmeContact" | "banned" | "otherOrg" | "otherAdmin",
    string
  >;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  const base = { category: "plumbing", title: "Fix Leak", description: "Replace trap.", priority: "normal" };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "WO Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other WO Org")).id;
    ids.propA = await createProperty(db, ids.org, "Delta Row");
    ids.propB = await createProperty(db, ids.org, "Echo House");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");

    ids.admin = await createUser(db, "WO Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await createUser(db, "WO Manager");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.propB });
    ids.assistant = await createUser(db, "WO Assistant");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.assistant), "admin_assistant");
    ids.landlord = await createUser(db, "WO Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "WO Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: owner, startsOn: "2020-01-01" });
    ids.tenant = await createUser(db, "WO Tenant");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.tenant), "tenant");
    const tenantParty = await linkParty(db, ids.org, ids.tenant, "WO Tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: tenantParty, memberType: "primary_tenant" });
    ids.otherAdmin = await createUser(db, "Other WO Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");

    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Delta Plumbing", trades: ["plumbing"], phone: "216-555-0110" }))).id;
    ids.acmeContact = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.acme, name: "Pat Plumber", role: "technician", phone: "216-555-0111" }))).id;
    ids.banned = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Never Again Co" }))).id;
    const banned = (await as(ids.admin, (tx, context) => getContractor(tx, context, ids.banned)))!;
    await as(ids.admin, (tx, context) => updateContractor(tx, context, ids.banned, { name: "Never Again Co", status: "do_not_use" }, banned.rowVersion));
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("creates a draft, and assigning records a delegated authorization", async () => {
    const { id, reference } = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, unitId: ids.unitA1 }));
    expect(reference).toMatch(/^WO-\d{6}$/);
    let detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
    expect(detail.status).toBe("draft");
    expect(detail.nextStatuses).toContain("assigned");

    await expect(
      as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: "assigned", rowVersion: detail.rowVersion })),
    ).rejects.toMatchObject({ code: "conflict", message: "Assign a contractor first." });

    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, contractorContactId: ids.acmeContact, rowVersion: detail.rowVersion }));
    detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
    expect(detail).toMatchObject({ status: "assigned", contractorName: "Delta Plumbing", contactName: "Pat Plumber", contractorPhone: "2165550111", authorizedByName: "WO Admin" });
    const authorized = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, "work_order.authorized")));
    expect(authorized).toHaveLength(1);
  });

  it("refuses contractors marked Do Not Use and contacts of other contractors", async () => {
    await expect(
      as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, contractorId: ids.banned })),
    ).rejects.toMatchObject({ code: "conflict", message: "Never Again Co isn't available for work." });
    const other = await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Foxtrot Electric", trades: ["electrical"] }));
    await expect(
      as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, contractorId: other.id, contractorContactId: ids.acmeContact })),
    ).rejects.toMatchObject({ code: "validation_failed", message: "Select a contact." });
    const options = await as(ids.admin, (tx, context) => workOrderOptions(tx, context));
    expect(options.contractors.map((contractor) => contractor.name)).not.toContain("Never Again Co");
  });

  it("enforces transitions all the way to closed, and reopening", async () => {
    const { id } = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, contractorId: ids.acme }));
    const step = async (status: string) => {
      const detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
      await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status, rowVersion: detail.rowVersion }));
    };
    const detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
    expect(detail.status).toBe("assigned");
    await expect(
      as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: "closed", rowVersion: detail.rowVersion })),
    ).rejects.toMatchObject({ code: "conflict" });
    await step("in_progress");
    await step("completed");
    await step("verified");
    await step("closed");
    let row = (await db.select().from(workOrders).where(eq(workOrders.id, id)))[0]!;
    expect(row.completedAt).not.toBeNull();
    expect(row.verifiedBy).toBe(ids.admin);
    expect(row.closedAt).not.toBeNull();
    await step("reopened");
    row = (await db.select().from(workOrders).where(eq(workOrders.id, id)))[0]!;
    expect(row.closedAt).toBeNull();
    expect(row.completedAt).toBeNull();
    await expect(
      as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: "in_progress", rowVersion: 1 })),
    ).rejects.toMatchObject({ code: "version_conflict" });
  });

  it("keeps a contractor on any job that is assigned or later (database check)", async () => {
    const { id } = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, contractorId: ids.acme }));
    expect(await pgErrorCode(db.update(workOrders).set({ contractorId: null }).where(eq(workOrders.id, id)))).toBe("23514");
  });

  it("moves linked requests along: In Progress on assignment, Completed when the job is done", async () => {
    const request = await as(ids.tenant, (tx, context) => createRequest(tx, context, { category: "plumbing", title: "Dripping Tap", description: "Drips.", priority: "low", unitId: ids.unitA1 }));
    const { id } = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, unitId: ids.unitA1, requestId: request.id }));
    expect((await db.select().from(requests).where(eq(requests.id, request.id)))[0]!.status).toBe("submitted");

    let detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
    expect(detail.requests.map((linked) => linked.id)).toEqual([request.id]);
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, contractorContactId: ids.acmeContact, rowVersion: detail.rowVersion }));
    expect((await db.select().from(requests).where(eq(requests.id, request.id)))[0]!.status).toBe("in_progress");

    // The tenant sees who is coming and how to reach them, nothing else.
    const tenantRequest = (await as(ids.tenant, (tx, context) => getRequest(tx, context, request.id)))!;
    const tenantView = await as(ids.tenant, (tx, context) => workOrdersForRequest(tx, context, { id: request.id, propertyId: ids.propA, basis: tenantRequest.basis }));
    expect(tenantView).toEqual([{ id: null, reference: null, title: null, status: "assigned", contractorName: "Delta Plumbing", contractorPhone: "2165550111" }]);
    expect(tenantRequest.events.map((event) => event.toValue)).toContain("in_progress");

    detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
    await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: "in_progress", rowVersion: detail.rowVersion }));
    detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
    await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: "completed", rowVersion: detail.rowVersion }));
    expect((await db.select().from(requests).where(eq(requests.id, request.id)))[0]!.status).toBe("completed");
    const afterView = await as(ids.tenant, (tx, context) => workOrdersForRequest(tx, context, { id: request.id, propertyId: ids.propA, basis: "occupant" }));
    expect(afterView).toEqual([]);
  });

  it("waits for every open job before completing a request", async () => {
    const request = await as(ids.admin, (tx, context) => createRequest(tx, context, { category: "roofing", title: "Roof And Gutter", description: "Both.", priority: "normal", propertyId: ids.propA }));
    const roof = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, category: "roofing", propertyId: ids.propA, requestId: request.id, contractorId: ids.acme }));
    const gutter = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, category: "exterior", propertyId: ids.propA, contractorId: ids.acme }));
    await as(ids.admin, (tx, context) => linkRequest(tx, context, { workOrderId: gutter.id, requestId: request.id }));
    await as(ids.admin, (tx, context) => linkRequest(tx, context, { workOrderId: gutter.id, requestId: request.id }));
    for (const status of ["in_progress", "completed"]) {
      const detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, roof.id)))!;
      await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: roof.id, status, rowVersion: detail.rowVersion }));
    }
    expect((await db.select().from(requests).where(eq(requests.id, request.id)))[0]!.status).toBe("in_progress");
    for (const status of ["in_progress", "completed"]) {
      const detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, gutter.id)))!;
      await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: gutter.id, status, rowVersion: detail.rowVersion }));
    }
    expect((await db.select().from(requests).where(eq(requests.id, request.id)))[0]!.status).toBe("completed");
    const gutterDetail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, gutter.id)))!;
    expect(gutterDetail.requests).toHaveLength(1);
  });

  it("scopes work orders to staff with access to the property", async () => {
    const onA = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, title: "Alpha Job", propertyId: ids.propA }));
    const onB = await as(ids.pm, (tx, context) => createWorkOrder(tx, context, { ...base, title: "Bravo Job", propertyId: ids.propB }));
    expect((await as(ids.pm, (tx, context) => listWorkOrders(tx, context, { view: "all" }))).every((item) => item.propertyId === ids.propB)).toBe(true);
    expect(await as(ids.pm, (tx, context) => getWorkOrder(tx, context, onA.id))).toBeNull();
    await expect(as(ids.pm, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA }))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.pm, (tx, context) => addWorkOrderNote(tx, context, { workOrderId: onA.id, body: "x" }))).rejects.toMatchObject({ code: "not_found" });

    // View-only staff read but can't change anything.
    const assistantView = (await as(ids.assistant, (tx, context) => getWorkOrder(tx, context, onB.id)))!;
    expect(assistantView.canManage).toBe(false);
    expect(assistantView.nextStatuses).toEqual([]);
    await expect(as(ids.assistant, (tx, context) => addWorkOrderNote(tx, context, { workOrderId: onB.id, body: "x" }))).rejects.toMatchObject({ code: "forbidden" });

    // Owners and tenants never reach work orders directly.
    for (const user of [ids.landlord, ids.tenant]) {
      expect(await as(user, (tx, context) => listWorkOrders(tx, context, { view: "all" }))).toEqual([]);
      expect(await as(user, (tx, context) => getWorkOrder(tx, context, onA.id))).toBeNull();
      await expect(as(user, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA }))).rejects.toMatchObject({ code: "not_found" });
    }
    expect(await as(ids.otherAdmin, (tx, context) => getWorkOrder(tx, context, onA.id), ids.otherOrg)).toBeNull();
  });

  it("refuses linking a request from another property", async () => {
    const onB = await as(ids.admin, (tx, context) => createRequest(tx, context, { category: "other", title: "Bravo Request", description: "x", priority: "low", propertyId: ids.propB }));
    const job = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA }));
    await expect(as(ids.admin, (tx, context) => linkRequest(tx, context, { workOrderId: job.id, requestId: onB.id }))).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("summarizes open, overdue and unassigned jobs", async () => {
    await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA, targetDate: "2020-01-01" }));
    const summary = await as(ids.admin, (tx, context) => workOrderSummary(tx, context));
    expect(summary.overdue).toBeGreaterThanOrEqual(1);
    expect(summary.unassigned).toBeGreaterThanOrEqual(1);
    const overdue = (await as(ids.admin, (tx, context) => listWorkOrders(tx, context))).filter((item) => item.overdue);
    expect(overdue.length).toBeGreaterThanOrEqual(1);
  });

  it("shows owners their own work orders without notes or access details", async () => {
    const job = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { ...base, propertyId: ids.propA, contractorId: ids.acme, accessNotes: "Key under the mat.", targetDate: "2099-01-01" }),
    );
    await as(ids.admin, (tx, context) => addWorkOrderNote(tx, context, { workOrderId: job.id, body: "Internal only." }));
    const onB = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propB }));
    const draft = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA }));
    expect((await as(ids.admin, (tx, context) => getWorkOrder(tx, context, draft.id)))!.status).toBe("draft");

    const owned = await as(ids.landlord, (tx, context) => listWorkOrders(tx, context, { view: "all", owners: true }));
    expect(owned.map((item) => item.id)).toContain(job.id);
    // Drafts stay with staff.
    expect(owned.map((item) => item.id)).not.toContain(draft.id);
    expect(owned.some((item) => item.status === "draft")).toBe(false);
    expect(await as(ids.landlord, (tx, context) => getOwnerWorkOrder(tx, context, draft.id))).toBeNull();
    expect(owned.every((item) => item.propertyId === ids.propA)).toBe(true);
    const detail = (await as(ids.landlord, (tx, context) => getOwnerWorkOrder(tx, context, job.id)))!;
    expect(detail).toMatchObject({ id: job.id, description: "Replace trap.", contractorName: "Delta Plumbing", completedAt: null });
    expect(detail).not.toHaveProperty("accessNotes");
    expect(detail).not.toHaveProperty("contractorPhone");
    expect(detail.events.map((event) => event.eventType)).not.toContain("note");
    expect(detail.events.every((event) => event.body === null)).toBe(true);
    expect(await as(ids.landlord, (tx, context) => getOwnerWorkOrder(tx, context, onB.id))).toBeNull();
    // Tenants never see work orders; staff use the full view.
    expect(await as(ids.tenant, (tx, context) => listWorkOrders(tx, context, { view: "all", owners: true }))).toEqual([]);
    expect(await as(ids.tenant, (tx, context) => getOwnerWorkOrder(tx, context, job.id))).toBeNull();
    expect(await as(ids.admin, (tx, context) => getOwnerWorkOrder(tx, context, job.id))).toBeNull();

    const before = await as(ids.landlord, (tx, context) => workOrderSummary(tx, context, { owners: true }));
    expect(before.open).toBe(owned.filter((item) => !["completed", "verified", "closed", "cancelled"].includes(item.status)).length);
    for (const status of ["in_progress", "completed"]) {
      const current = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, job.id)))!;
      await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: job.id, status, rowVersion: current.rowVersion }));
    }
    const after = await as(ids.landlord, (tx, context) => workOrderSummary(tx, context, { owners: true }));
    expect(after).toMatchObject({ open: before.open - 1, completedWithTarget: before.completedWithTarget + 1, completedOnTime: before.completedOnTime + 1 });
    expect((await as(ids.landlord, (tx, context) => getOwnerWorkOrder(tx, context, job.id)))!.completedAt).not.toBeNull();
    // Without owners: true the landlord sees nothing (staff-only views stay staff-only).
    expect(await as(ids.landlord, (tx, context) => workOrderSummary(tx, context))).toMatchObject({ open: 0, completedWithTarget: 0 });
  });
});
