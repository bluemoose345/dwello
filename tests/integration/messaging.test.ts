import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import type { Portal } from "@/server/authz/catalog";
import { notifications } from "@/modules/notifications/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createWorkOrder } from "@/modules/maintenance/work-orders";
import {
  getConversation,
  listConversations,
  messageLocations,
  sendMessage,
  setConversationFlag,
  startConversation,
  unreadConversationCount,
  type InboxView,
} from "@/modules/messaging/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("messaging", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "otherOrg" | "admin" | "otherAdmin" | "pm" | "otherPm" | "auditor" | "tech" | "landlord" | "otherLandlord" | "tenant" | "neighbour" | "propA" | "propB" | "unitA1" | "unitA2" | "unitA3",
    string
  >;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  async function member(name: string, role: string, scope?: { propertyId: string }, organizationId = ids.org) {
    const userId = await createUser(db, name);
    await assignRole(db, organizationId, await addMember(db, organizationId, userId), role, scope);
    return userId;
  }

  async function tenantOf(unitId: string, name: string) {
    const userId = await member(name, "tenant");
    const party = await linkParty(db, ids.org, userId, name);
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Message Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Message Org")).id;
    ids.propA = await createProperty(db, ids.org, "Juliet Junction");
    ids.propB = await createProperty(db, ids.org, "Kilo Keys");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.unitA3 = await createUnit(db, ids.org, ids.propA, "3");
    ids.admin = await member("Message Admin", "org_admin");
    ids.pm = await member("Message Manager", "property_manager", { propertyId: ids.propA });
    ids.otherPm = await member("Other Message Manager", "property_manager", { propertyId: ids.propB });
    ids.auditor = await member("Message Auditor", "auditor");
    ids.tech = await member("Message Technician", "technician");
    ids.landlord = await member("Message Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Message Landlord"), startsOn: "2020-01-01" });
    ids.otherLandlord = await member("Other Message Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propB, ownerPartyId: await linkParty(db, ids.org, ids.otherLandlord, "Other Message Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await tenantOf(ids.unitA1, "Message Tenant");
    ids.neighbour = await tenantOf(ids.unitA2, "Message Neighbour");
    ids.otherAdmin = await member("Other Message Admin", "org_admin", undefined, ids.otherOrg);
  });

  afterAll(async () => {
    await pool?.end();
  });

  const start = (userId: string, portal: Portal, values: Record<string, unknown>) =>
    as(userId, (tx, context) => startConversation(tx, context, portal, { subject: "", body: "Hello", ...values }));
  const send = (userId: string, portal: Portal, conversationId: string, body: string) =>
    as(userId, (tx, context) => sendMessage(tx, context, portal, { conversationId, body }));
  const open = (userId: string, portal: Portal, conversationId: string) => as(userId, (tx, context) => getConversation(tx, context, portal, conversationId));
  const subjects = async (userId: string, portal: Portal, view: InboxView = "inbox", search?: string) =>
    (await as(userId, (tx, context) => listConversations(tx, context, { portal, view, search }))).map((item) => item.subject);
  const unread = (userId: string, portal: Portal) => as(userId, (tx, context) => unreadConversationCount(tx, context, portal));
  const notices = async (userId: string, conversationId: string) =>
    db
      .select({ portal: notifications.portal, title: notifications.title, readAt: notifications.readAt })
      .from(notifications)
      .where(and(eq(notifications.recipientUserId, userId), eq(notifications.resourceId, conversationId)));

  it("keeps a tenant conversation between staff on the property and that household", async () => {
    const { id } = await start(ids.pm, "manager", { kind: "tenant", location: `u:${ids.unitA1}`, subject: "Water Shutoff", body: "Water is off Tuesday." });

    expect(await subjects(ids.tenant, "tenant")).toContain("Water Shutoff");
    expect(await subjects(ids.admin, "manager")).toContain("Water Shutoff");
    expect(await subjects(ids.auditor, "manager")).toContain("Water Shutoff");
    expect(await subjects(ids.neighbour, "tenant")).not.toContain("Water Shutoff");
    expect(await subjects(ids.landlord, "landlord")).not.toContain("Water Shutoff");
    expect(await subjects(ids.otherPm, "manager")).not.toContain("Water Shutoff");
    expect(await subjects(ids.tech, "manager")).not.toContain("Water Shutoff");
    expect(await as(ids.otherAdmin, (tx, context) => listConversations(tx, context, { portal: "manager" }), ids.otherOrg)).toEqual([]);
    await expect(as(ids.otherAdmin, (tx, context) => getConversation(tx, context, "manager", id), ids.otherOrg)).resolves.toBeNull();
    expect(await open(ids.neighbour, "tenant", id)).toBeNull();
    expect(await open(ids.landlord, "landlord", id)).toBeNull();
    expect(await open(ids.otherPm, "manager", id)).toBeNull();
    // Staff can't read it in the tenant portal either.
    expect(await open(ids.pm, "tenant", id)).toBeNull();

    // The household hears about it; staff who didn't take part don't.
    expect(await notices(ids.tenant, id)).toEqual([{ portal: "tenant", title: "New Message", readAt: null }]);
    expect(await notices(ids.admin, id)).toEqual([]);

    expect(await unread(ids.tenant, "tenant")).toBeGreaterThanOrEqual(1);
    const seenByTenant = (await open(ids.tenant, "tenant", id))!;
    expect(seenByTenant).toMatchObject({ subject: "Water Shutoff", kind: "tenant", household: null, canSend: true, seen: false });
    expect(seenByTenant.messages).toEqual([expect.objectContaining({ body: "Water is off Tuesday.", senderName: "Message Manager", side: "staff", mine: false })]);
    expect((await notices(ids.tenant, id))[0]!.readAt).not.toBeNull();
    expect(await unread(ids.tenant, "tenant")).toBe(0);

    // Read receipt: the manager sees the tenant has read it.
    const managerView = (await open(ids.pm, "manager", id))!;
    expect(managerView).toMatchObject({ seen: true, household: "Message Tenant" });

    await send(ids.tenant, "tenant", id, "Thanks, noted.");
    expect(await notices(ids.pm, id)).toEqual([{ portal: "manager", title: "New Message", readAt: null }]);
    // Only staff who take part are told about replies.
    expect(await notices(ids.admin, id)).toEqual([]);
    const afterReply = (await open(ids.pm, "manager", id))!;
    expect(afterReply.messages.map((message) => [message.body, message.mine])).toEqual([
      ["Water is off Tuesday.", true],
      ["Thanks, noted.", false],
    ]);
    expect(afterReply.seen).toBe(false);
  });

  it("refuses senders without send permission or outside the conversation", async () => {
    const { id } = await start(ids.admin, "manager", { kind: "tenant", location: `u:${ids.unitA2}`, subject: "Inspection" });
    await expect(send(ids.auditor, "manager", id, "Hi")).rejects.toMatchObject({ code: "forbidden" });
    await expect(send(ids.tenant, "tenant", id, "Hi")).rejects.toMatchObject({ code: "not_found" });
    await expect(send(ids.otherPm, "manager", id, "Hi")).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.otherAdmin, (tx, context) => sendMessage(tx, context, "manager", { conversationId: id, body: "Hi" }), ids.otherOrg)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(send(ids.neighbour, "tenant", id, "  ")).rejects.toMatchObject({ code: "validation_failed" });
    await expect(send(ids.neighbour, "tenant", id, "x".repeat(4001))).rejects.toMatchObject({ code: "validation_failed" });
    await send(ids.neighbour, "tenant", id, "Tuesday works.");
    expect((await open(ids.admin, "manager", id))!.messages).toHaveLength(2);

    await expect(start(ids.otherPm, "manager", { kind: "tenant", location: `u:${ids.unitA1}` })).rejects.toMatchObject({ code: "not_found" });
    await expect(start(ids.auditor, "manager", { kind: "internal", location: `p:${ids.propA}` })).rejects.toMatchObject({ code: "forbidden" });
    await expect(start(ids.admin, "manager", { kind: "tenant", location: `p:${ids.propA}` })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(start(ids.admin, "manager", { kind: "tenant", location: `u:${ids.unitA3}` })).rejects.toMatchObject({ message: "This unit has no tenant." });
    await expect(start(ids.admin, "manager", { location: `p:${ids.propA}` })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(start(ids.admin, "manager", { kind: "internal", location: `p:${ids.propA}`, body: " " })).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("lets landlords message staff about properties they own", async () => {
    const locations = await as(ids.landlord, (tx, context) => messageLocations(tx, context, "landlord"));
    expect(locations).toEqual([{ value: `p:${ids.propA}`, label: "Juliet Junction" }]);
    const { id } = await start(ids.landlord, "landlord", { subject: "Roof Question", body: "When is the roof due?" });
    await expect(start(ids.landlord, "landlord", { location: `p:${ids.propB}` })).rejects.toMatchObject({ code: "validation_failed" });

    expect(await subjects(ids.landlord, "landlord")).toContain("Roof Question");
    expect(await subjects(ids.otherLandlord, "landlord")).not.toContain("Roof Question");
    expect(await subjects(ids.tenant, "tenant")).not.toContain("Roof Question");
    expect(await subjects(ids.pm, "manager")).toContain("Roof Question");
    // No staff take part yet, so every staff member who may answer hears about it.
    expect(await notices(ids.pm, id)).toHaveLength(1);
    expect(await notices(ids.admin, id)).toHaveLength(1);
    expect(await notices(ids.auditor, id)).toEqual([]);
    expect(await notices(ids.otherPm, id)).toEqual([]);

    // A second message doesn't add another unread notice.
    await send(ids.landlord, "landlord", id, "Also the gutters.");
    expect(await notices(ids.pm, id)).toHaveLength(1);

    await send(ids.pm, "manager", id, "Next spring.");
    expect(await notices(ids.landlord, id)).toEqual([{ portal: "landlord", title: "New Message", readAt: null }]);
    expect((await open(ids.landlord, "landlord", id))!.messages.map((message) => message.senderName)).toEqual(["Message Landlord", "Message Landlord", "Message Manager"]);

    await expect(start(ids.admin, "manager", { kind: "owner", location: `p:${ids.propB}`, subject: "Hi" })).resolves.toHaveProperty("id");
  });

  it("keeps internal conversations to staff", async () => {
    const { id } = await start(ids.pm, "manager", { kind: "internal", location: `p:${ids.propA}`, subject: "Contractor Concerns", body: "The plumber was late again." });
    expect(await subjects(ids.admin, "manager")).toContain("Contractor Concerns");
    expect(await subjects(ids.landlord, "landlord")).not.toContain("Contractor Concerns");
    expect(await subjects(ids.tenant, "tenant")).not.toContain("Contractor Concerns");
    expect(await open(ids.landlord, "landlord", id)).toBeNull();
    expect(await open(ids.tenant, "tenant", id)).toBeNull();
    expect(await notices(ids.admin, id)).toHaveLength(1);
    expect(await notices(ids.landlord, id)).toEqual([]);
    expect(await notices(ids.tenant, id)).toEqual([]);
    // Read receipts count any other staff member in internal conversations.
    await open(ids.admin, "manager", id);
    expect((await open(ids.pm, "manager", id))!.seen).toBe(true);
  });

  it("links conversations to work orders", async () => {
    const workOrder = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Fix Drain", description: "Slow drain.", priority: "normal", propertyId: ids.propA, unitId: ids.unitA1 }),
    );
    const { id } = await start(ids.pm, "manager", { kind: "tenant", workOrderId: workOrder.id, location: `u:${ids.unitA2}`, subject: "Drain Visit" });
    const conversation = (await open(ids.pm, "manager", id))!;
    expect(conversation.workOrder).toMatchObject({ id: workOrder.id, title: "Fix Drain" });
    // The work order decides the home, whatever location was sent.
    expect(await subjects(ids.tenant, "tenant")).toContain("Drain Visit");
    expect(await subjects(ids.neighbour, "tenant")).not.toContain("Drain Visit");
    const linked = await as(ids.pm, (tx, context) => listConversations(tx, context, { portal: "manager", workOrderId: workOrder.id }));
    expect(linked.map((item) => item.subject)).toEqual(["Drain Visit"]);
    expect((await open(ids.tenant, "tenant", id))!.workOrder).toBeNull();
    const untitled = await start(ids.pm, "manager", { kind: "internal", workOrderId: workOrder.id, body: "Parts ordered." });
    expect((await open(ids.pm, "manager", untitled.id))!.subject).toBe("Fix Drain");
    await expect(start(ids.otherPm, "manager", { kind: "internal", workOrderId: workOrder.id })).rejects.toMatchObject({ code: "not_found" });
  });

  it("stars, archives and searches per person, and a new message returns it to the inbox", async () => {
    const { id } = await start(ids.tenant, "tenant", { subject: "Noisy Fan", body: "The bathroom fan rattles." });
    expect(await subjects(ids.tenant, "tenant", "inbox", "rattles")).toEqual(["Noisy Fan"]);
    expect(await subjects(ids.tenant, "tenant", "inbox", "fan%")).toEqual([]);
    expect(await subjects(ids.pm, "manager", "inbox", "noisy")).toEqual(["Noisy Fan"]);

    await as(ids.tenant, (tx, context) => setConversationFlag(tx, context, "tenant", { conversationId: id, flag: "starred", on: true }));
    expect(await subjects(ids.tenant, "tenant", "starred")).toEqual(["Noisy Fan"]);
    expect(await subjects(ids.pm, "manager", "starred")).not.toContain("Noisy Fan");

    await as(ids.tenant, (tx, context) => setConversationFlag(tx, context, "tenant", { conversationId: id, flag: "archived", on: true }));
    expect(await subjects(ids.tenant, "tenant")).not.toContain("Noisy Fan");
    expect(await subjects(ids.tenant, "tenant", "archived")).toEqual(["Noisy Fan"]);
    expect(await subjects(ids.pm, "manager")).toContain("Noisy Fan");

    await send(ids.pm, "manager", id, "We'll replace it Friday.");
    expect(await subjects(ids.tenant, "tenant")).toContain("Noisy Fan");
    expect(await subjects(ids.tenant, "tenant", "starred")).toEqual(["Noisy Fan"]);

    await expect(as(ids.neighbour, (tx, context) => setConversationFlag(tx, context, "tenant", { conversationId: id, flag: "archived", on: true }))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("stores messages insert-only", async () => {
    const { id } = await start(ids.admin, "manager", { kind: "internal", location: `p:${ids.propA}`, subject: "Locked" });
    const attempt = (statement: ReturnType<typeof sql>) =>
      withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db).then(
        () => "ok",
        (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code,
      );
    expect(await attempt(sql`update messaging.messages set body = 'changed' where conversation_id = ${id}::uuid`)).toBe("42501");
    expect(await attempt(sql`delete from messaging.messages where conversation_id = ${id}::uuid`)).toBe("42501");
    expect(await attempt(sql`update messaging.conversations set subject = 'changed' where id = ${id}::uuid`)).toBe("42501");
  });
});
