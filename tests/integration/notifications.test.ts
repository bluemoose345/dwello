import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createContractor } from "@/modules/contractors/service";
import { addRequestComment, cancelOwnRequest, changeRequestStatus, createRequest, getRequest } from "@/modules/maintenance/requests";
import { assignContractor, changeWorkOrderStatus, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { appointmentsForRequest, respondToAppointment, scheduleAppointment } from "@/modules/maintenance/appointments";
import {
  listNotifications,
  markAllNotificationsRead,
  notificationPath,
  openNotification,
  unreadNotificationCount,
  type NotificationView,
} from "@/modules/notifications/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

describeDb("notifications", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "otherOrg" | "admin" | "pm" | "auditor" | "landlord" | "tenant" | "housemate" | "neighbour" | "otherAdmin" | "propA" | "propB" | "unitA1" | "unitA2" | "acme" | "beta",
    string
  >;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  const inbox = (userId: string, organizationId = ids.org) => as(userId, (tx, context) => listNotifications(tx, context), organizationId);
  const about = (items: NotificationView[], resourceId: string) => items.filter((item) => item.resourceId === resourceId).map((item) => item.title);

  async function household(unitId: string, names: string[]) {
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    const users: string[] = [];
    for (const [index, name] of names.entries()) {
      const userId = await createUser(db, name);
      await assignRole(db, ids.org, await addMember(db, ids.org, userId), "tenant");
      const party = await linkParty(db, ids.org, userId, name);
      await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: index === 0 ? "primary_tenant" : "tenant" });
      users.push(userId);
    }
    return users;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Notice Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Notice Org")).id;
    ids.propA = await createProperty(db, ids.org, "Hotel Heights");
    ids.propB = await createProperty(db, ids.org, "India Inn");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.admin = await createUser(db, "Notice Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await createUser(db, "Notice Manager");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.propB });
    ids.auditor = await createUser(db, "Notice Auditor");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.auditor), "auditor");
    ids.landlord = await createUser(db, "Notice Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "Notice Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: owner, startsOn: "2020-01-01" });
    [ids.tenant, ids.housemate] = (await household(ids.unitA1, ["Notice Tenant", "Notice Housemate"])) as [string, string];
    [ids.neighbour] = (await household(ids.unitA2, ["Notice Neighbour"])) as [string];
    ids.otherAdmin = await createUser(db, "Other Notice Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Hotel Plumbing", trades: ["plumbing"], phone: "216-555-0120" }))).id;
    ids.beta = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "India Drains", trades: ["plumbing"] }))).id;
  });

  afterAll(async () => {
    await pool?.end();
  });

  const report = (title: string, priority = "normal", userId = ids.tenant) =>
    as(userId, (tx, context) => createRequest(tx, context, { category: "plumbing", title, description: "Water.", priority, unitId: ids.unitA1 }));
  const rowVersion = async (requestId: string) => (await as(ids.admin, (tx, context) => getRequest(tx, context, requestId)))!.rowVersion;

  it("tells staff who cover the property about a new request, and nobody else", async () => {
    const request = await report("Dripping Tap");
    const [adminNotice] = (await inbox(ids.admin)).filter((item) => item.resourceId === request.id);
    expect(adminNotice).toMatchObject({ portal: "manager", title: "New Request", resourceType: "maintenance_request", read: false });
    expect(adminNotice!.detail).toBe(`${request.reference} · Dripping Tap`);
    for (const userId of [ids.pm, ids.auditor, ids.landlord, ids.tenant, ids.housemate, ids.neighbour]) {
      expect(about(await inbox(userId), request.id)).toEqual([]);
    }
    expect(await inbox(ids.otherAdmin, ids.otherOrg)).toEqual([]);
  });

  it("alerts staff and the owner about an emergency", async () => {
    const request = await report("Burst Pipe", "emergency");
    expect(about(await inbox(ids.admin), request.id)).toEqual(["Emergency Request"]);
    const [landlordNotice] = (await inbox(ids.landlord)).filter((item) => item.resourceId === request.id);
    expect(landlordNotice).toMatchObject({ portal: "landlord", title: "Emergency Request" });
    expect(about(await inbox(ids.neighbour), request.id)).toEqual([]);
  });

  it("tells the household about status changes and staff replies, never internal notes", async () => {
    const request = await report("Loose Railing");
    await as(ids.admin, async (tx, context) => changeRequestStatus(tx, context, { requestId: request.id, status: "reviewing", rowVersion: await rowVersion(request.id) }));
    await as(ids.admin, (tx, context) => addRequestComment(tx, context, { requestId: request.id, body: "Internal only.", internal: true }));
    await as(ids.admin, (tx, context) => addRequestComment(tx, context, { requestId: request.id, body: "We'll come Tuesday." }));
    for (const userId of [ids.tenant, ids.housemate]) {
      const items = await inbox(userId);
      expect(about(items, request.id)).toEqual(["New Message", "Request In Review"]);
      expect(items.every((item) => item.portal === "tenant")).toBe(true);
    }
    expect(about(await inbox(ids.neighbour), request.id)).toEqual([]);
    expect(about(await inbox(ids.landlord), request.id)).toEqual([]);
    expect(about(await inbox(ids.admin), request.id)).toEqual(["New Request"]);

    await as(ids.tenant, (tx, context) => addRequestComment(tx, context, { requestId: request.id, body: "Thanks." }));
    expect(about(await inbox(ids.admin), request.id)).toEqual(["New Message", "New Request"]);
    expect(about(await inbox(ids.housemate), request.id)).toEqual(["New Message", "Request In Review"]);
  });

  it("tells staff and the household when a tenant cancels", async () => {
    const request = await report("Wrong Unit");
    await as(ids.tenant, (tx, context) => cancelOwnRequest(tx, context, request.id));
    expect(about(await inbox(ids.admin), request.id)).toEqual(["Request Cancelled", "New Request"]);
    expect(about(await inbox(ids.housemate), request.id)).toEqual(["Request Cancelled"]);
    expect(about(await inbox(ids.tenant), request.id)).toEqual([]);
  });

  it("tells the household about the contractor, visits and completion, and staff about replies", async () => {
    const request = await report("Leaking Toilet");
    const workOrder = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Fix Toilet", description: "Replace the seal.", priority: "normal", propertyId: ids.propA, unitId: ids.unitA1, contractorId: ids.acme, requestId: request.id }),
    );
    expect(about(await inbox(ids.tenant), request.id)).toEqual(["Contractor Assigned"]);

    await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: workOrder.id, date: day(4), startTime: "09:00", endTime: "11:00" }));
    const [booked] = (await inbox(ids.tenant)).filter((item) => item.resourceId === request.id);
    expect(booked!.title).toBe("Visit Booked");
    expect(booked!.detail).toMatch(/9:00\sAM – 11:00\sAM$/);

    const [visit] = await as(ids.tenant, (tx, context) => appointmentsForRequest(tx, context, request.id));
    await as(ids.tenant, (tx, context) => respondToAppointment(tx, context, { requestId: request.id, appointmentId: visit!.id, response: "confirmed" }));
    const [confirmed] = (await inbox(ids.admin)).filter((item) => item.resourceId === workOrder.id);
    expect(confirmed).toMatchObject({ portal: "manager", title: "Visit Confirmed", resourceType: "work_order" });
    expect(notificationPath("notice-org", confirmed!)).toBe(`/o/notice-org/manager/work-orders/${workOrder.id}`);
    expect(about(await inbox(ids.housemate), workOrder.id)).toEqual([]);

    // A new contractor drops the booked visit.
    const current = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrder.id)))!;
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: workOrder.id, contractorId: ids.beta, rowVersion: current.rowVersion }));
    expect(about(await inbox(ids.housemate), request.id).slice(0, 2).sort()).toEqual(["Contractor Assigned", "Visit Cancelled"]);

    for (const status of ["in_progress", "completed"] as const) {
      const latest = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrder.id)))!;
      await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: workOrder.id, status, rowVersion: latest.rowVersion }));
    }
    expect(about(await inbox(ids.tenant), request.id)[0]).toBe("Request Completed");
    expect(about(await inbox(ids.landlord), request.id)).toEqual([]);
  });

  it("lets people read and mark only their own notifications", async () => {
    const request = await report("Squeaky Door");
    const [adminNotice] = (await inbox(ids.admin)).filter((item) => item.resourceId === request.id);
    expect(await as(ids.tenant, (tx, context) => openNotification(tx, context, adminNotice!.id))).toBeNull();
    expect(await as(ids.otherAdmin, (tx, context) => openNotification(tx, context, adminNotice!.id), ids.otherOrg)).toBeNull();
    expect(await as(ids.tenant, (tx, context) => openNotification(tx, context, "not-an-id"))).toBeNull();
    // Row level security hides other people's rows even from a raw query.
    const seen = await withScope({ userId: ids.tenant, organizationId: ids.org }, (tx) =>
      tx.execute<{ count: string }>(sql`select count(*) as count from messaging.notifications where recipient_user_id = ${ids.admin}::uuid`), db);
    expect(Number(seen.rows[0]!.count)).toBe(0);
    const marked = await withScope({ userId: ids.tenant, organizationId: ids.org }, (tx) =>
      tx.execute(sql`update messaging.notifications set read_at = now() where recipient_user_id = ${ids.admin}::uuid`), db);
    expect(marked.rowCount).toBe(0);

    expect((await inbox(ids.admin)).find((item) => item.id === adminNotice!.id)?.read).toBe(false);
    const target = await as(ids.admin, (tx, context) => openNotification(tx, context, adminNotice!.id));
    expect(target).toEqual({ portal: "manager", resourceType: "maintenance_request", resourceId: request.id });
    expect((await inbox(ids.admin)).find((item) => item.id === adminNotice!.id)?.read).toBe(true);

    expect(await as(ids.housemate, (tx, context) => unreadNotificationCount(tx, context))).toBeGreaterThan(0);
    const before = await as(ids.tenant, (tx, context) => unreadNotificationCount(tx, context));
    await as(ids.housemate, (tx, context) => markAllNotificationsRead(tx, context));
    expect(await as(ids.housemate, (tx, context) => unreadNotificationCount(tx, context))).toBe(0);
    expect(await as(ids.tenant, (tx, context) => unreadNotificationCount(tx, context))).toBe(before);
  });

  it("only lets the runtime role mark notifications read", async () => {
    const attempt = (statement: ReturnType<typeof sql>) => withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db);
    const denied = { cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }) };
    await expect(attempt(sql`update messaging.notifications set title = 'Changed' where recipient_user_id = ${ids.admin}::uuid`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`delete from messaging.notifications where recipient_user_id = ${ids.admin}::uuid`)).rejects.toMatchObject(denied);
  });
});
