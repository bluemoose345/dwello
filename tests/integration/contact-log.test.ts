import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createWorkOrder } from "@/modules/maintenance/work-orders";
import { completeFollowUp, contactLogOptions, dueFollowUpCount, listContactLog, logContact, type ContactLogView } from "@/modules/messaging/contact-log";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("contact log", () => {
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
    ids.org = (await createOrganization(db, "Contact Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Contact Org")).id;
    ids.propA = await createProperty(db, ids.org, "Juliet Junction");
    ids.propB = await createProperty(db, ids.org, "Kilo Keys");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.unitA3 = await createUnit(db, ids.org, ids.propA, "3");
    ids.admin = await member("Contact Admin", "org_admin");
    ids.pm = await member("Contact Manager", "property_manager", { propertyId: ids.propA });
    ids.otherPm = await member("Other Contact Manager", "property_manager", { propertyId: ids.propB });
    ids.auditor = await member("Contact Auditor", "auditor");
    ids.tech = await member("Contact Technician", "technician");
    ids.landlord = await member("Contact Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Contact Landlord"), startsOn: "2020-01-01" });
    ids.otherLandlord = await member("Other Contact Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propB, ownerPartyId: await linkParty(db, ids.org, ids.otherLandlord, "Other Contact Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await tenantOf(ids.unitA1, "Contact Tenant");
    ids.neighbour = await tenantOf(ids.unitA2, "Contact Neighbour");
    ids.otherAdmin = await member("Other Contact Admin", "org_admin", undefined, ids.otherOrg);
  });

  afterAll(async () => {
    await pool?.end();
  });

  const log = (userId: string, values: Record<string, unknown>) =>
    as(userId, (tx, context) =>
      logContact(tx, context, { contactName: "Terry", channel: "phone", direction: "inbound", occurredAt: "", summary: "Called about the heat.", outcome: "", followUpOn: "", followUpUserId: "", ...values }),
    );
  const summaries = async (userId: string, view: ContactLogView = "all") => (await as(userId, (tx, context) => listContactLog(tx, context, { view }))).map((entry) => entry.summary);

  it("keeps the log to staff on the property", async () => {
    await log(ids.pm, { location: `u:${ids.unitA1}`, summary: "Heat is out.", outcome: "Sent a technician." });
    const [entry] = await as(ids.admin, (tx, context) => listContactLog(tx, context));
    expect(entry).toMatchObject({ summary: "Heat is out.", outcome: "Sent a technician.", propertyName: "Juliet Junction", unitNumber: "1", channel: "phone", direction: "inbound", createdByName: "Contact Manager" });
    expect(await summaries(ids.auditor)).toContain("Heat is out.");
    expect(await summaries(ids.otherPm)).not.toContain("Heat is out.");
    expect(await summaries(ids.tech)).toEqual([]);
    expect(await summaries(ids.landlord)).toEqual([]);
    expect(await summaries(ids.tenant)).toEqual([]);
    await expect(log(ids.otherPm, { location: `p:${ids.propA}` })).rejects.toMatchObject({ code: "not_found" });
    await expect(log(ids.auditor, { location: `p:${ids.propA}` })).rejects.toMatchObject({ code: "forbidden" });
    await expect(log(ids.landlord, { location: `p:${ids.propA}` })).rejects.toMatchObject({ code: "not_found" });
    await expect(log(ids.tenant, { location: `u:${ids.unitA1}` })).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps organization-wide entries to organization-wide staff", async () => {
    await log(ids.admin, { location: "", contactName: "City Inspector", channel: "email", direction: "outbound", summary: "Asked about permits." });
    expect(await summaries(ids.auditor)).toContain("Asked about permits.");
    expect(await summaries(ids.pm)).not.toContain("Asked about permits.");
    await expect(log(ids.pm, { location: "" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("validates the entry", async () => {
    await expect(log(ids.admin, { location: `p:${ids.propA}`, contactName: " " })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(log(ids.admin, { location: `p:${ids.propA}`, channel: "pigeon" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(log(ids.admin, { location: `p:${ids.propA}`, summary: "" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(log(ids.admin, { location: `p:${ids.propA}`, occurredAt: "2099-01-01T10:00" })).rejects.toMatchObject({ message: "Enter a valid date and time." });
    await expect(log(ids.admin, { location: `p:${ids.propA}`, occurredAt: "yesterday" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(log(ids.admin, { location: "p:nope" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(log(ids.admin, { location: `p:${ids.propA}`, followUpUserId: ids.pm })).rejects.toMatchObject({ message: "Enter a follow-up date." });
    // A follow-up goes only to staff who can see the entry.
    await expect(log(ids.admin, { location: `p:${ids.propA}`, followUpOn: "2026-01-05", followUpUserId: ids.otherPm })).rejects.toMatchObject({ message: "Choose who follows up." });
    await expect(log(ids.admin, { location: `p:${ids.propA}`, followUpOn: "2026-01-05", followUpUserId: ids.tenant })).rejects.toMatchObject({ message: "Choose who follows up." });

    const { id } = await log(ids.admin, { location: `p:${ids.propA}`, occurredAt: "2026-03-01T09:30", summary: "Dated entry." });
    const [row] = (await db.execute<{ local: string }>(sql`
      select to_char(occurred_at at time zone o.timezone, 'YYYY-MM-DD"T"HH24:MI') as local
      from messaging.communication_logs l join identity.organizations o on o.id = l.organization_id where l.id = ${id}::uuid`)).rows;
    expect(row!.local).toBe("2026-03-01T09:30");
  });

  it("tracks follow-ups until someone closes them", async () => {
    const options = await as(ids.admin, (tx, context) => contactLogOptions(tx, context));
    expect(options.assignees.map((assignee) => assignee.id)).toEqual(expect.arrayContaining([ids.admin, ids.pm, ids.auditor]));
    expect(options.assignees.map((assignee) => assignee.id)).not.toContain(ids.tenant);
    expect(options.assignees.map((assignee) => assignee.id)).not.toContain(ids.tech);
    expect(options.contacts).toContain("Contact Tenant");

    const { id } = await log(ids.admin, { location: `p:${ids.propA}`, summary: "Landlord wants a quote.", followUpOn: "2026-01-02", followUpUserId: ids.pm });
    expect(await summaries(ids.pm, "follow_ups")).toContain("Landlord wants a quote.");
    expect(await as(ids.pm, (tx, context) => dueFollowUpCount(tx, context))).toBe(1);
    const [entry] = (await as(ids.pm, (tx, context) => listContactLog(tx, context, { view: "follow_ups" }))).filter((item) => item.id === id);
    expect(entry).toMatchObject({ followUpOn: "2026-01-02", followUpUserName: "Contact Manager", followUpDone: false, overdue: true, canComplete: true });
    expect((await as(ids.auditor, (tx, context) => listContactLog(tx, context, { view: "follow_ups" }))).find((item) => item.id === id)?.canComplete).toBe(false);

    await expect(as(ids.auditor, (tx, context) => completeFollowUp(tx, context, id))).rejects.toMatchObject({ code: "forbidden" });
    await expect(as(ids.otherPm, (tx, context) => completeFollowUp(tx, context, id))).rejects.toMatchObject({ code: "not_found" });
    await as(ids.pm, (tx, context) => completeFollowUp(tx, context, id));
    expect(await summaries(ids.pm, "follow_ups")).not.toContain("Landlord wants a quote.");
    expect(await as(ids.pm, (tx, context) => dueFollowUpCount(tx, context))).toBe(0);
  });

  it("links entries to work orders and requests", async () => {
    const workOrder = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Fix Pipe", description: "Leaking pipe.", priority: "normal", propertyId: ids.propA, unitId: ids.unitA2 }),
    );
    await log(ids.pm, { target: { kind: "work_order", id: workOrder.id }, location: `p:${ids.propB}`, summary: "Plumber confirmed Friday." });
    const linked = await as(ids.pm, (tx, context) => listContactLog(tx, context, { target: { kind: "work_order", id: workOrder.id } }));
    expect(linked).toEqual([expect.objectContaining({ summary: "Plumber confirmed Friday.", propertyName: "Juliet Junction", unitNumber: "2", workOrder: { id: workOrder.id, reference: expect.any(String), title: "Fix Pipe" } })]);
    await expect(log(ids.otherPm, { target: { kind: "work_order", id: workOrder.id } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("stores entries insert-only", async () => {
    const { id } = await log(ids.admin, { location: `p:${ids.propA}`, summary: "Locked entry." });
    const attempt = (statement: ReturnType<typeof sql>) =>
      withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db).then(
        () => "ok",
        (error: { code?: string; cause?: { code?: string } }) => error.cause?.code ?? error.code,
      );
    expect(await attempt(sql`update messaging.communication_logs set summary = 'changed' where id = ${id}::uuid`)).toBe("42501");
    expect(await attempt(sql`delete from messaging.communication_logs where id = ${id}::uuid`)).toBe("42501");
  });
});
