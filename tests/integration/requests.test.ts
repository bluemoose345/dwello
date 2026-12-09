import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { outboxEvents } from "@/server/outbox/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { requests } from "@/modules/maintenance/schema";
import {
  addRequestComment,
  cancelOwnRequest,
  changeRequestStatus,
  createRequest,
  getRequest,
  listRequests,
  requestSummary,
  setRequestPriority,
} from "@/modules/maintenance/requests";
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
} from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("maintenance requests", () => {
  let db: Database;
  let pool: Pool;

  const ids = {} as Record<
    | "org"
    | "otherOrg"
    | "admin"
    | "pm"
    | "landlord"
    | "otherLandlord"
    | "tenant"
    | "neighbour"
    | "formerTenant"
    | "newTenant"
    | "technician"
    | "otherAdmin"
    | "propA"
    | "propB"
    | "unitA1"
    | "unitA2"
    | "unitA3"
    | "unitB1"
    | "pastOccupancyA3",
    string
  >;

  async function ctx(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return context;
  }

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await ctx(userId);
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function occupy(userId: string, name: string, unitId: string, options: { startsOn?: string; endsOn?: string; status?: "active" | "ended" } = {}) {
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), "tenant");
    const party = await linkParty(db, ids.org, userId, name);
    const [occupancy] = await db
      .insert(occupancies)
      .values({
        organizationId: ids.org,
        unitId,
        startsOn: options.startsOn ?? "2024-01-01",
        endsOn: options.endsOn ?? null,
        status: options.status ?? "active",
      })
      .returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    return occupancy!.id;
  }

  const leak = {
    category: "plumbing",
    title: "Kitchen Sink Leak",
    description: "Water under the sink.",
    priority: "normal",
    entryPermitted: true,
    petsPresent: false,
  };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Requests Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Requests Org")).id;

    ids.propA = await createProperty(db, ids.org, "Alpha Court");
    ids.propB = await createProperty(db, ids.org, "Beta House");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.unitA3 = await createUnit(db, ids.org, ids.propA, "3");
    ids.unitB1 = await createUnit(db, ids.org, ids.propB, "Main");

    ids.admin = await createUser(db, "Req Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");

    ids.pm = await createUser(db, "Req Manager");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.propB });

    ids.technician = await createUser(db, "Req Technician");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.technician), "technician");

    ids.landlord = await createUser(db, "Req Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const landlordParty = await linkParty(db, ids.org, ids.landlord, "Req Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: landlordParty, startsOn: "2020-01-01" });

    ids.otherLandlord = await createUser(db, "Other Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.otherLandlord), "landlord");
    const otherParty = await linkParty(db, ids.org, ids.otherLandlord, "Other Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propB, ownerPartyId: otherParty, startsOn: "2020-01-01" });

    ids.tenant = await createUser(db, "Req Tenant");
    await occupy(ids.tenant, "Req Tenant", ids.unitA1);
    ids.neighbour = await createUser(db, "Req Neighbour");
    await occupy(ids.neighbour, "Req Neighbour", ids.unitA2);

    ids.formerTenant = await createUser(db, "Req Former");
    ids.pastOccupancyA3 = await occupy(ids.formerTenant, "Req Former", ids.unitA3, { startsOn: "2020-01-01", endsOn: "2023-01-01", status: "ended" });
    ids.newTenant = await createUser(db, "Req New");
    await occupy(ids.newTenant, "Req New", ids.unitA3, { startsOn: "2023-02-01" });

    ids.otherAdmin = await createUser(db, "Other Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("lets a tenant report a problem for their own home", async () => {
    const created = await as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1 }));
    expect(created.reference).toMatch(/^MR-\d{6}$/);

    const [row] = await db.select().from(requests).where(eq(requests.id, created.id));
    expect(row).toMatchObject({ propertyId: ids.propA, unitId: ids.unitA1, source: "tenant_portal", status: "submitted", priority: "normal" });
    expect(row!.occupancyId).not.toBeNull();
    expect(row!.reporterPartyId).not.toBeNull();

    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, created.id), eq(auditLogs.action, "request.created")));
    expect(audit).toHaveLength(1);
    const events = await db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, created.id));
    expect(events.map((event) => event.eventType)).toEqual(["maintenance.request.created"]);
  });

  it("refuses a tenant reporting for another unit or the whole property", async () => {
    await expect(as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA2 }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, propertyId: ids.propA }))).rejects.toMatchObject({
      code: "validation_failed",
      message: "Select a unit.",
    });
    await expect(as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitB1 }))).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refuses roles without request permissions and people from other organizations", async () => {
    await expect(as(ids.technician, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1 }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(as(ids.landlord, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1 }))).rejects.toMatchObject({ code: "forbidden" });
    const otherContext = await ctx(ids.otherAdmin, ids.otherOrg);
    const attempt = withScope({ userId: ids.otherAdmin, organizationId: ids.otherOrg }, (tx) => createRequest(tx, otherContext, { ...leak, unitId: ids.unitA1 }), db);
    await expect(attempt).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("validates the form on the server", async () => {
    await expect(as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1, title: " " }))).rejects.toMatchObject({
      code: "validation_failed",
      message: "Enter a title.",
    });
    await expect(as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1, category: "magic" }))).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("shows tenants only their own household's requests", async () => {
    const neighbours = await as(ids.neighbour, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA2, title: "Neighbour Heater" }));
    const tenantView = await as(ids.tenant, (tx, context) => listRequests(tx, context, { view: "all" }));
    expect(tenantView.map((item) => item.title)).not.toContain("Neighbour Heater");
    expect(tenantView.every((item) => item.unitId === ids.unitA1)).toBe(true);
    expect(await as(ids.tenant, (tx, context) => getRequest(tx, context, neighbours.id))).toBeNull();
  });

  it("hides a previous occupant's requests from the new household and the former tenant", async () => {
    const [old] = await db
      .insert(requests)
      .values({
        organizationId: ids.org,
        reference: "MR-900001",
        propertyId: ids.propA,
        unitId: ids.unitA3,
        occupancyId: ids.pastOccupancyA3,
        source: "tenant_portal",
        category: "other",
        title: "Old Household Request",
        description: "From 2022.",
        reportedPriority: "low",
        priority: "low",
      })
      .returning({ id: requests.id });

    expect(await as(ids.newTenant, (tx, context) => getRequest(tx, context, old!.id))).toBeNull();
    expect((await as(ids.newTenant, (tx, context) => listRequests(tx, context, { view: "all" }))).map((item) => item.id)).not.toContain(old!.id);
    await expect(ctx(ids.formerTenant).then((context) => context.occupancies.size)).resolves.toBe(0);
    expect(await as(ids.formerTenant, (tx, context) => getRequest(tx, context, old!.id))).toBeNull();
    // Staff still see the history.
    expect(await as(ids.admin, (tx, context) => getRequest(tx, context, old!.id))).not.toBeNull();
  });

  it("limits staff and owners to their properties", async () => {
    const onB = await as(ids.admin, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitB1, title: "Beta Roof", category: "roofing", source: "phone" }));
    const [row] = await db.select().from(requests).where(eq(requests.id, onB.id));
    expect(row!.source).toBe("phone");
    expect(row!.reporterPartyId).toBeNull();

    const pmList = await as(ids.pm, (tx, context) => listRequests(tx, context, { view: "all" }));
    expect(pmList.length).toBeGreaterThan(0);
    expect(pmList.every((item) => item.propertyId === ids.propB)).toBe(true);

    const landlordList = await as(ids.landlord, (tx, context) => listRequests(tx, context, { view: "all" }));
    expect(landlordList.every((item) => item.propertyId === ids.propA)).toBe(true);
    expect(await as(ids.landlord, (tx, context) => getRequest(tx, context, onB.id))).toBeNull();
    expect(await as(ids.otherLandlord, (tx, context) => getRequest(tx, context, onB.id))).not.toBeNull();

    // A property manager can't open or create requests outside their properties.
    const tenantRequest = (await as(ids.tenant, (tx, context) => listRequests(tx, context)))[0]!;
    expect(await as(ids.pm, (tx, context) => getRequest(tx, context, tenantRequest.id))).toBeNull();
    await expect(as(ids.pm, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1 }))).rejects.toMatchObject({ code: "forbidden" });
  });

  it("enforces status transitions and row versions", async () => {
    const { id } = await as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1, title: "Broken Lock", category: "locks_keys" }));
    const detail = (await as(ids.admin, (tx, context) => getRequest(tx, context, id)))!;
    expect(detail.canTriage).toBe(true);
    expect(detail.nextStatuses).toContain("reviewing");

    await expect(
      as(ids.admin, (tx, context) => changeRequestStatus(tx, context, { requestId: id, status: "closed", rowVersion: detail.rowVersion })),
    ).rejects.toMatchObject({ code: "conflict" });

    await as(ids.admin, (tx, context) => changeRequestStatus(tx, context, { requestId: id, status: "reviewing", note: "Looking into it.", rowVersion: detail.rowVersion }));
    await expect(
      as(ids.admin, (tx, context) => changeRequestStatus(tx, context, { requestId: id, status: "in_progress", rowVersion: detail.rowVersion })),
    ).rejects.toMatchObject({ code: "version_conflict" });

    const reviewed = (await as(ids.admin, (tx, context) => getRequest(tx, context, id)))!;
    expect(reviewed.status).toBe("reviewing");
    expect(reviewed.rowVersion).toBeGreaterThan(detail.rowVersion);

    // Tenants and landlords can't triage.
    await expect(
      as(ids.tenant, (tx, context) => changeRequestStatus(tx, context, { requestId: id, status: "in_progress", rowVersion: reviewed.rowVersion })),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      as(ids.landlord, (tx, context) => setRequestPriority(tx, context, { requestId: id, priority: "urgent", rowVersion: reviewed.rowVersion })),
    ).rejects.toMatchObject({ code: "forbidden" });
    // Someone who can't see it gets not found, not forbidden.
    await expect(
      as(ids.pm, (tx, context) => changeRequestStatus(tx, context, { requestId: id, status: "in_progress", rowVersion: reviewed.rowVersion })),
    ).rejects.toMatchObject({ code: "not_found" });

    // The tenant can no longer cancel once it is being handled.
    await expect(as(ids.tenant, (tx, context) => cancelOwnRequest(tx, context, id))).rejects.toMatchObject({ code: "conflict" });
  });

  it("keeps internal notes and assessed priority from tenants and owners", async () => {
    const { id } = await as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1, title: "No Heat", category: "heating_cooling" }));
    const version = (await as(ids.admin, (tx, context) => getRequest(tx, context, id)))!.rowVersion;
    await as(ids.admin, (tx, context) => setRequestPriority(tx, context, { requestId: id, priority: "urgent", rowVersion: version }));
    await as(ids.admin, (tx, context) => addRequestComment(tx, context, { requestId: id, body: "Owner is slow to pay.", internal: true }));
    await as(ids.admin, (tx, context) => addRequestComment(tx, context, { requestId: id, body: "A technician is on the way." }));
    await as(ids.tenant, (tx, context) => addRequestComment(tx, context, { requestId: id, body: "Thank you." }));

    const staffView = (await as(ids.admin, (tx, context) => getRequest(tx, context, id)))!;
    expect(staffView.events.map((event) => event.body)).toContain("Owner is slow to pay.");
    expect(staffView.reporterName).toBe("Req Tenant");

    for (const viewer of [ids.tenant, ids.landlord]) {
      const view = (await as(viewer, (tx, context) => getRequest(tx, context, id)))!;
      expect(view.events.some((event) => event.visibility === "internal")).toBe(false);
      expect(view.events.map((event) => event.body)).not.toContain("Owner is slow to pay.");
      expect(view.events.some((event) => event.eventType === "priority_changed")).toBe(false);
      expect(view.events.map((event) => event.body)).toContain("A technician is on the way.");
      expect(view.reporterName).toBeNull();
      expect(view.canTriage).toBe(false);
    }

    // Tenants can't write internal notes; owners can only read.
    await expect(as(ids.tenant, (tx, context) => addRequestComment(tx, context, { requestId: id, body: "Sneaky", internal: true }))).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(as(ids.landlord, (tx, context) => addRequestComment(tx, context, { requestId: id, body: "Hello" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(as(ids.neighbour, (tx, context) => addRequestComment(tx, context, { requestId: id, body: "Hello" }))).rejects.toMatchObject({ code: "not_found" });
  });

  it("lets a tenant cancel their own request before review", async () => {
    const { id } = await as(ids.tenant, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA1, title: "Squeaky Door", category: "doors_windows" }));
    expect((await as(ids.tenant, (tx, context) => getRequest(tx, context, id)))!.canCancel).toBe(true);
    await expect(as(ids.neighbour, (tx, context) => cancelOwnRequest(tx, context, id))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.admin, (tx, context) => cancelOwnRequest(tx, context, id))).rejects.toMatchObject({ code: "forbidden" });
    await as(ids.tenant, (tx, context) => cancelOwnRequest(tx, context, id));
    expect((await as(ids.tenant, (tx, context) => getRequest(tx, context, id)))!.status).toBe("cancelled");
  });

  it("flags emergencies and possible duplicates for staff", async () => {
    const first = await as(ids.neighbour, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA2, title: "Burst Pipe", priority: "emergency" }));
    await as(ids.neighbour, (tx, context) => createRequest(tx, context, { ...leak, unitId: ids.unitA2, title: "Pipe Still Leaking" }));

    const events = await db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, first.id));
    expect(events.map((event) => event.eventType)).toEqual(["maintenance.request.emergency"]);

    const queue = await as(ids.admin, (tx, context) => listRequests(tx, context));
    expect(queue[0]!.priority).toBe("emergency");
    expect(queue.find((item) => item.id === first.id)!.possibleDuplicate).toBe(true);

    const tenantQueue = await as(ids.neighbour, (tx, context) => listRequests(tx, context));
    expect(tenantQueue.every((item) => item.possibleDuplicate === false)).toBe(true);

    const summary = await as(ids.admin, (tx, context) => requestSummary(tx, context));
    expect(summary.emergencies).toBeGreaterThanOrEqual(1);
    expect(summary.unreviewed).toBeGreaterThanOrEqual(1);
  });
});
