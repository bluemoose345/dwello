import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, count, eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, withAnonymousScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { outboxEvents } from "@/server/outbox/schema";
import { occupancies, occupancyMembers, floors, buildings, properties, units, propertyOwnerships } from "@/modules/portfolio/schema";
import { createProperty as createPropertyService, getProperty, listProperties, listUnits, portfolioSummary } from "@/modules/portfolio/service";
import { createPropertyInput } from "@/modules/portfolio/validation";
import { grantRole } from "@/modules/identity/role-assignments";
import { processBatch } from "@/worker/outbox";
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

describeDb("database security (row level security, constraints, scoped access)", () => {
  let db: Database;
  let pool: Pool;

  const ids = {} as Record<
    | "orgA"
    | "orgB"
    | "adminA"
    | "adminAMembership"
    | "pmA"
    | "pmAMembership"
    | "landlordA"
    | "tenantA"
    | "formerTenantA"
    | "suspendedA"
    | "expiredA"
    | "adminB"
    | "propA1"
    | "propA2"
    | "propB1"
    | "unitA1_204"
    | "unitA1_101"
    | "unitA2_1"
    | "unitB1",
    string
  >;

  async function contextFor(userId: string, organizationId: string): Promise<AccessContext | null> {
    return withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
  }

  async function requireContext(userId: string, organizationId: string): Promise<AccessContext> {
    const context = await contextFor(userId, organizationId);
    if (!context) throw new Error("expected access context");
    return context;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());

    const orgA = await createOrganization(db, "Org A");
    const orgB = await createOrganization(db, "Org B");
    ids.orgA = orgA.id;
    ids.orgB = orgB.id;

    ids.propA1 = await createProperty(db, ids.orgA, "A1 Apartments");
    ids.propA2 = await createProperty(db, ids.orgA, "A2 Townhomes");
    ids.propB1 = await createProperty(db, ids.orgB, "B1 House");
    ids.unitA1_204 = await createUnit(db, ids.orgA, ids.propA1, "204");
    ids.unitA1_101 = await createUnit(db, ids.orgA, ids.propA1, "101");
    ids.unitA2_1 = await createUnit(db, ids.orgA, ids.propA2, "1");
    ids.unitB1 = await createUnit(db, ids.orgB, ids.propB1, "Main");

    ids.adminA = await createUser(db, "Admin A");
    ids.adminAMembership = await addMember(db, ids.orgA, ids.adminA);
    await assignRole(db, ids.orgA, ids.adminAMembership, "org_admin");

    ids.pmA = await createUser(db, "Manager A2");
    ids.pmAMembership = await addMember(db, ids.orgA, ids.pmA);
    await assignRole(db, ids.orgA, ids.pmAMembership, "property_manager", { propertyId: ids.propA2 });

    ids.landlordA = await createUser(db, "Landlord A");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.landlordA), "landlord");
    const landlordParty = await linkParty(db, ids.orgA, ids.landlordA, "Landlord A");
    await db.insert(propertyOwnerships).values({
      organizationId: ids.orgA,
      propertyId: ids.propA1,
      ownerPartyId: landlordParty,
      startsOn: "2020-01-01",
    });

    ids.tenantA = await createUser(db, "Tenant A");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.tenantA), "tenant");
    const tenantParty = await linkParty(db, ids.orgA, ids.tenantA, "Tenant A");
    const [currentOccupancy] = await db
      .insert(occupancies)
      .values({ organizationId: ids.orgA, unitId: ids.unitA1_204, startsOn: "2024-01-01", status: "active" })
      .returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({
      organizationId: ids.orgA,
      occupancyId: currentOccupancy!.id,
      partyId: tenantParty,
      memberType: "primary_tenant",
      isPrimaryContact: true,
    });

    ids.formerTenantA = await createUser(db, "Former Tenant A");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.formerTenantA), "tenant");
    const formerParty = await linkParty(db, ids.orgA, ids.formerTenantA, "Former Tenant A");
    const [pastOccupancy] = await db
      .insert(occupancies)
      .values({ organizationId: ids.orgA, unitId: ids.unitA1_101, startsOn: "2020-01-01", endsOn: "2023-01-01", status: "ended" })
      .returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({
      organizationId: ids.orgA,
      occupancyId: pastOccupancy!.id,
      partyId: formerParty,
      memberType: "primary_tenant",
    });

    ids.suspendedA = await createUser(db, "Suspended A");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.suspendedA, "suspended"), "org_admin");

    ids.expiredA = await createUser(db, "Temporary A");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.expiredA), "property_manager", {
      effectiveFrom: new Date("2024-01-01T00:00:00Z"),
      effectiveUntil: new Date("2024-02-01T00:00:00Z"),
      reason: "Holiday cover",
    });

    ids.adminB = await createUser(db, "Admin B");
    await assignRole(db, ids.orgB, await addMember(db, ids.orgB, ids.adminB), "org_admin");
  });

  afterAll(async () => {
    await pool?.end();
  });

  describe("row level security", () => {
    it("shows nothing without a verified context", async () => {
      const rows = await withAnonymousScope((tx) => tx.select({ value: count() }).from(properties), db);
      expect(rows[0]!.value).toBe(0);
    });

    it("isolates organizations even when the URL names another organization's id", async () => {
      const own = await withScope({ userId: ids.adminA, organizationId: ids.orgA }, (tx) => tx.select({ id: properties.id }).from(properties), db);
      expect(own.map((row) => row.id)).toContain(ids.propA1);
      expect(own.map((row) => row.id)).not.toContain(ids.propB1);

      // Admin A claims Org B as context: no membership there, so RLS returns nothing.
      const probe = await withScope(
        { userId: ids.adminA, organizationId: ids.orgB },
        (tx) => tx.select({ id: properties.id }).from(properties).where(eq(properties.id, ids.propB1)),
        db,
      );
      expect(probe).toHaveLength(0);
      expect(await contextFor(ids.adminA, ids.orgB)).toBeNull();
    });

    it("rejects writes into another organization", async () => {
      const code = await pgErrorCode(
        withScope(
          { userId: ids.adminA, organizationId: ids.orgA },
          (tx) =>
            tx.insert(properties).values({
              organizationId: ids.orgB,
              reference: "PROP-999999",
              name: "Smuggled",
              propertyTypeCode: "house",
              addressLine1: "x",
              city: "y",
            }),
          db,
        ),
      );
      expect(code).toBe("42501");
    });

    it("hides the organization from suspended members", async () => {
      expect(await contextFor(ids.suspendedA, ids.orgA)).toBeNull();
      const rows = await withScope({ userId: ids.suspendedA, organizationId: ids.orgA }, (tx) => tx.select({ id: properties.id }).from(properties), db);
      expect(rows).toHaveLength(0);
    });

    it("does not leak context to the next transaction on a pooled connection", async () => {
      const single = createTestDatabase(1);
      try {
        await withScope({ userId: ids.adminA, organizationId: ids.orgA }, async () => undefined, single.db);
        const result = await single.db.execute<{ role: string; user_id: string | null; org: string | null }>(
          sql`select current_user as role, current_setting('app.user_id', true) as user_id, current_setting('app.organization_id', true) as org`,
        );
        const row = result.rows[0]!;
        expect(row.role).not.toBe("dwello_app");
        expect(row.user_id ?? "").toBe("");
        expect(row.org ?? "").toBe("");
      } finally {
        await single.pool.end();
      }
    });
  });

  describe("integrity constraints", () => {
    it("rejects a unit that points at another organization's property", async () => {
      const code = await pgErrorCode(db.insert(units).values({ organizationId: ids.orgA, propertyId: ids.propB1, unitNumber: "X" }));
      expect(code).toBe("23503");
    });

    it("rejects overlapping occupancies of one unit but allows same-day turnover", async () => {
      const unit = await createUnit(db, ids.orgA, ids.propA2, `T-${Date.now()}`);
      await db.insert(occupancies).values({ organizationId: ids.orgA, unitId: unit, startsOn: "2025-01-01", endsOn: "2025-07-01", status: "ended" });
      const overlap = await pgErrorCode(
        db.insert(occupancies).values({ organizationId: ids.orgA, unitId: unit, startsOn: "2025-06-15", status: "active" }),
      );
      expect(overlap).toBe("23P01");
      const turnover = await pgErrorCode(
        db.insert(occupancies).values({ organizationId: ids.orgA, unitId: unit, startsOn: "2025-07-01", status: "active" }),
      );
      expect(turnover).toBeUndefined();
    });

    it("rejects a floor that is not in the unit's building", async () => {
      const [buildingOne] = await db.insert(buildings).values({ organizationId: ids.orgA, propertyId: ids.propA1, name: `North ${Date.now()}` }).returning({ id: buildings.id });
      const [buildingTwo] = await db.insert(buildings).values({ organizationId: ids.orgA, propertyId: ids.propA1, name: `South ${Date.now()}` }).returning({ id: buildings.id });
      const [floor] = await db
        .insert(floors)
        .values({ organizationId: ids.orgA, propertyId: ids.propA1, buildingId: buildingOne!.id, name: "Level 1" })
        .returning({ id: floors.id });
      const code = await pgErrorCode(
        db.insert(units).values({ organizationId: ids.orgA, propertyId: ids.propA1, buildingId: buildingTwo!.id, floorId: floor!.id, unitNumber: "Z1" }),
      );
      expect(code).toBe("23514");
    });

    it("keeps the audit log append-only, even for the owner", async () => {
      await db.insert(auditLogs).values({ organizationId: ids.orgA, action: "test.event", resourceType: "test", outcome: "success" });
      expect(await pgErrorCode(db.update(auditLogs).set({ action: "tampered" }).where(eq(auditLogs.action, "test.event")))).toBe("42501");
      expect(await pgErrorCode(db.delete(auditLogs).where(eq(auditLogs.action, "test.event")))).toBe("42501");
    });

    it("bumps row_version on every update", async () => {
      const [before] = await db.select({ v: properties.rowVersion }).from(properties).where(eq(properties.id, ids.propA2));
      await db.update(properties).set({ description: "Updated" }).where(eq(properties.id, ids.propA2));
      const [after] = await db.select({ v: properties.rowVersion }).from(properties).where(eq(properties.id, ids.propA2));
      expect(after!.v).toBe(before!.v + 1);
    });
  });

  describe("scoped access", () => {
    it("ignores expired temporary grants", async () => {
      const context = await requireContext(ids.expiredA, ids.orgA);
      expect(context.grants).toHaveLength(0);
    });

    it("limits a property-scoped manager to that property", async () => {
      const context = await requireContext(ids.pmA, ids.orgA);
      const page = await withScope({ userId: ids.pmA, organizationId: ids.orgA }, (tx) => listProperties(tx, context, { limit: 50 }), db);
      expect(page.items.map((item) => item.id)).toEqual([ids.propA2]);
      const other = await withScope({ userId: ids.pmA, organizationId: ids.orgA }, (tx) => getProperty(tx, context, ids.propA1), db);
      expect(other).toBeNull();
    });

    it("limits a landlord to owned properties, including dashboard totals", async () => {
      const context = await requireContext(ids.landlordA, ids.orgA);
      const { page, summary } = await withScope(
        { userId: ids.landlordA, organizationId: ids.orgA },
        async (tx) => ({ page: await listProperties(tx, context, { limit: 50 }), summary: await portfolioSummary(tx, context) }),
        db,
      );
      expect(page.items.map((item) => item.id)).toEqual([ids.propA1]);
      expect(summary.properties).toBe(1);
      expect(summary.units).toBe(2);
      expect(summary.occupiedUnits).toBe(1);
    });

    it("counts each property's units in the property list", async () => {
      const context = await requireContext(ids.adminA, ids.orgA);
      const page = await withScope({ userId: ids.adminA, organizationId: ids.orgA }, (tx) => listProperties(tx, context, { limit: 50 }), db);
      const counts = Object.fromEntries(page.items.map((item) => [item.id, "unitCount" in item ? item.unitCount : null]));
      expect(counts[ids.propA1]).toBe(2);
      expect(counts[ids.propA2]).toBeGreaterThanOrEqual(1);
    });

    it("marks occupied units as occupied on the property page", async () => {
      const context = await requireContext(ids.landlordA, ids.orgA);
      const unitList = await withScope({ userId: ids.landlordA, organizationId: ids.orgA }, (tx) => listUnits(tx, context, ids.propA1), db);
      const occupied = (unitList ?? []).filter((unit) => "occupied" in unit && unit.occupied).length;
      expect(unitList?.length).toBe(2);
      expect(occupied).toBe(1);
    });

    it("shows a tenant only their own unit and a reduced property view", async () => {
      const context = await requireContext(ids.tenantA, ids.orgA);
      const { property, unitList, other } = await withScope(
        { userId: ids.tenantA, organizationId: ids.orgA },
        async (tx) => ({
          property: await getProperty(tx, context, ids.propA1),
          unitList: await listUnits(tx, context, ids.propA1),
          other: await getProperty(tx, context, ids.propA2),
        }),
        db,
      );
      expect(property?.basis).toBe("occupant");
      expect(property && "reference" in property).toBe(false);
      expect(unitList?.map((unit) => unit.id)).toEqual([ids.unitA1_204]);
      expect(unitList?.[0] && "occupied" in unitList[0]).toBe(false);
      expect(other).toBeNull();
    });

    it("gives a former tenant no access to the unit they left", async () => {
      const context = await requireContext(ids.formerTenantA, ids.orgA);
      expect(context.occupiedUnits.size).toBe(0);
      const unitList = await withScope({ userId: ids.formerTenantA, organizationId: ids.orgA }, (tx) => listUnits(tx, context, ids.propA1), db);
      expect(unitList).toBeNull();
    });
  });

  describe("role assignment", () => {
    it("blocks self-escalation and commits the denied audit entry", async () => {
      const context = await requireContext(ids.adminA, ids.orgA);
      const result = await withScope(
        { userId: ids.adminA, organizationId: ids.orgA },
        (tx) => grantRole(tx, context, { membershipId: ids.adminAMembership, roleKey: "property_manager", scope: { scopeType: "organization" } }),
        db,
      );
      expect(result.ok).toBe(false);
      const denied = await db
        .select({ value: count() })
        .from(auditLogs)
        .where(and(eq(auditLogs.organizationId, ids.orgA), eq(auditLogs.outcome, "denied"), eq(auditLogs.resourceId, ids.adminAMembership)));
      expect(denied[0]!.value).toBeGreaterThanOrEqual(1);
    });

    it("lets an organization admin grant a scoped role, with audit and outbox entries", async () => {
      const context = await requireContext(ids.adminA, ids.orgA);
      const result = await withScope(
        { userId: ids.adminA, organizationId: ids.orgA },
        (tx) =>
          grantRole(tx, context, {
            membershipId: ids.pmAMembership,
            roleKey: "maintenance_coordinator",
            scope: { scopeType: "property", propertyId: ids.propA1 },
            effectiveUntil: new Date(Date.now() + 86_400_000),
            reason: "Covering A1 this week",
          }),
        db,
      );
      expect(result.ok).toBe(true);
      const updated = await requireContext(ids.pmA, ids.orgA);
      expect(updated.grants.map((grant) => grant.roleKey).sort()).toEqual(["maintenance_coordinator", "property_manager"]);
    });

    it("stops a property-scoped manager from granting roles", async () => {
      const context = await requireContext(ids.pmA, ids.orgA);
      const result = await withScope(
        { userId: ids.pmA, organizationId: ids.orgA },
        (tx) => grantRole(tx, context, { membershipId: ids.adminAMembership, roleKey: "technician", scope: { scopeType: "property", propertyId: ids.propA2 } }),
        db,
      );
      expect(result).toMatchObject({ ok: false });
    });
  });

  describe("property creation and the outbox worker", () => {
    it("allocates sequential references and processes the outbox event", async () => {
      const context = await requireContext(ids.adminA, ids.orgA);
      const input = createPropertyInput.parse({
        name: "Created Via Service",
        propertyTypeCode: "house",
        addressLine1: "9 Service Rd",
        city: "Bowie",
        region: "MD",
      });
      const created = await withScope({ userId: ids.adminA, organizationId: ids.orgA }, (tx) => createPropertyService(tx, context, input), db);
      expect(created.reference).toBe("PROP-000003");

      const tenantContext = await requireContext(ids.tenantA, ids.orgA);
      const denied = await pgErrorCode(
        withScope({ userId: ids.tenantA, organizationId: ids.orgA }, (tx) => createPropertyService(tx, tenantContext, input), db),
      );
      expect(denied).toBe("forbidden");

      // Other suites leave events in the shared test database: drain until the queue is empty.
      let completed = 0;
      for (let round = 0; round < 50; round += 1) {
        const result = await processBatch(db, 100);
        completed += result.completed;
        if (result.leased === 0) break;
      }
      expect(completed).toBeGreaterThanOrEqual(1);
      const [event] = await db
        .select({ status: outboxEvents.status })
        .from(outboxEvents)
        .where(and(eq(outboxEvents.aggregateId, created.id), eq(outboxEvents.eventType, "portfolio.property.created")));
      expect(event?.status).toBe("completed");
    });
  });
});
