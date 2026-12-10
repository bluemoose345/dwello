import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { addTenant, changeOwner, moveOut, propertyPeople, type PeopleChangeResult } from "@/modules/portfolio/people";
import {
  TEST_DATABASE_URL,
  addMember,
  assignRole,
  createOrganization,
  createParty,
  createProperty,
  createTestDatabase,
  createUnit,
  createUser,
  linkParty,
} from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("owners and tenants on the property page", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "propA" | "propB" | "unitA1" | "unitA2" | "unitB1" | "admin" | "pm" | "tech" | "landlord" | "oldOwner" | "elsewhereTenant" | "outsider",
    string
  >;

  async function contextOf(userId: string): Promise<AccessContext> {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return context;
  }

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await contextOf(userId);
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  const failure = (result: PeopleChangeResult) => (result.ok ? null : result.error.message);

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "People Org")).id;
    ids.propA = await createProperty(db, ids.org, "Cedar House");
    ids.propB = await createProperty(db, ids.org, "Dogwood Lane");
    await db.execute(sql`update portfolio.properties set address_line1 = '9 Dogwood Ln' where id = ${ids.propB}::uuid`);
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "Up");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "Down");
    ids.unitB1 = await createUnit(db, ids.org, ids.propB, "B1");

    ids.admin = await createUser(db, "People Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await createUser(db, "People PM");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.propA });
    ids.tech = await createUser(db, "People Tech");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.tech), "technician", { propertyId: ids.propA });

    // The current owner of Cedar House has a landlord login.
    ids.landlord = await createUser(db, "Old Owner Login");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    ids.oldOwner = await linkParty(db, ids.org, ids.landlord, "Old Owner LLC");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: ids.oldOwner, startsOn: "2020-01-01" });

    // Someone already renting at Dogwood Lane.
    ids.elsewhereTenant = await createParty(db, ids.org, "Moving Mia");
    const [occupancy] = await db
      .insert(occupancies)
      .values({ organizationId: ids.org, unitId: ids.unitB1, startsOn: "2021-01-01", status: "active" })
      .returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: ids.elsewhereTenant, memberType: "primary_tenant", isPrimaryContact: true });

    // A record tied to nothing the property manager looks after.
    ids.outsider = await createParty(db, ids.org, "Unrelated Ursula");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("shows owners and tenants to staff only, with what each may change", async () => {
    const admin = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect(admin.owners.map((owner) => owner.name)).toEqual(["Old Owner LLC"]);
    expect(admin).toMatchObject({ canChangeOwner: true, canManageTenants: true, canAddParty: true });
    expect(admin.units.map((unit) => unit.unitNumber).sort()).toEqual(["Down", "Up"]);
    expect(admin.parties.map((party) => party.name)).toEqual(expect.arrayContaining(["Moving Mia", "Unrelated Ursula", "Old Owner LLC"]));

    const pm = (await as(ids.pm, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect(pm.parties.map((party) => party.name)).toEqual(["Old Owner LLC"]);
    expect(await as(ids.pm, (tx, context) => propertyPeople(tx, context, ids.propB))).toBeNull();
    const tech = (await as(ids.tech, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect(tech).toMatchObject({ canChangeOwner: false, canManageTenants: false });
    expect(await as(ids.landlord, (tx, context) => propertyPeople(tx, context, ids.propA))).toBeNull();
  });

  it("changes the owner from a date, ending the old owner's access", async () => {
    const { today } = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect((await contextOf(ids.landlord)).ownedPropertyIds.has(ids.propA)).toBe(true);

    const result = await as(ids.admin, (tx, context) =>
      changeOwner(tx, context, { propertyId: ids.propA, newParty: { partyType: "company", name: "New Owner LLC", email: "Owner@New.test", phone: "(410) 111-2232" }, startsOn: today }),
    );
    expect(result).toEqual({ ok: true });
    const people = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect(people.owners).toMatchObject([{ name: "New Owner LLC", email: "owner@new.test", phone: "4101112232", startsOn: today }]);
    const [old] = await db.select().from(propertyOwnerships).where(eq(propertyOwnerships.ownerPartyId, ids.oldOwner));
    expect(old!.endsOn).toBe(today);
    expect((await contextOf(ids.landlord)).ownedPropertyIds.has(ids.propA)).toBe(false);

    // Same day again: a correction replaces that entry rather than stacking another.
    const corrected = await as(ids.admin, (tx, context) => changeOwner(tx, context, { propertyId: ids.propA, partyId: ids.outsider, startsOn: today }));
    expect(corrected).toEqual({ ok: true });
    const after = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect(after.owners.map((owner) => owner.name)).toEqual(["Unrelated Ursula"]);
    expect(failure(await as(ids.admin, (tx, context) => changeOwner(tx, context, { propertyId: ids.propA, partyId: ids.outsider, startsOn: today })))).toBe("Already the owner.");
    expect(failure(await as(ids.admin, (tx, context) => changeOwner(tx, context, { propertyId: ids.propA, partyId: ids.oldOwner, startsOn: "2019-06-01" })))).toMatch(
      /^Pick a date on or after/,
    );

    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, ids.propA), eq(auditLogs.action, "property.owner_changed")));
    expect(audit).toHaveLength(2);
  });

  it("refuses owner changes from people without the right access", async () => {
    expect(failure(await as(ids.tech, (tx, context) => changeOwner(tx, context, { propertyId: ids.propA, partyId: ids.oldOwner, startsOn: "2030-01-01" })))).toMatch(/can't/);
    expect(failure(await as(ids.pm, (tx, context) => changeOwner(tx, context, { propertyId: ids.propB, partyId: ids.oldOwner, startsOn: "2030-01-01" })))).toMatch(/can't/);
    // A property manager may only pick records tied to their own properties.
    expect(failure(await as(ids.pm, (tx, context) => changeOwner(tx, context, { propertyId: ids.propA, partyId: ids.elsewhereTenant, startsOn: "2030-01-01" })))).toBe(
      "Choose a person or company.",
    );
    expect(failure(await as(ids.admin, (tx, context) => changeOwner(tx, context, { propertyId: ids.propA, partyId: "not-a-uuid", startsOn: "2030-01-01" })))).toBe(
      "Choose a person or company.",
    );
  });

  it("adds tenants, sharing a unit's tenancy and warning about tenants who rent elsewhere", async () => {
    const first = await as(ids.admin, (tx, context) =>
      addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitA1, newParty: { partyType: "person", name: "Tara Tenant", email: "", phone: "" }, startsOn: "2024-03-01" }),
    );
    expect(first).toEqual({ ok: true });
    const [tara] = await db.execute<{ id: string }>(sql`select id from identity.parties where display_name = 'Tara Tenant' and organization_id = ${ids.org}::uuid`).then((r) => r.rows);

    const again = await as(ids.admin, (tx, context) => addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitA1, partyId: tara!.id, startsOn: "2024-04-01" }));
    expect(failure(again)).toBe("Already a tenant here.");

    const warned = await as(ids.admin, (tx, context) => addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitA1, partyId: ids.elsewhereTenant, startsOn: "2024-05-01" }));
    expect(warned.ok).toBe(false);
    expect(warned.ok ? [] : warned.overlap).toEqual(["9 Dogwood Ln, B1"]);

    const confirmed = await as(ids.admin, (tx, context) =>
      addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitA1, partyId: ids.elsewhereTenant, startsOn: "2024-05-01", confirmOverlap: true }),
    );
    expect(confirmed).toEqual({ ok: true });

    const people = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    const inUp = people.tenants.filter((tenant) => tenant.unitNumber === "Up");
    expect(inUp.map((tenant) => [tenant.name, tenant.movedIn])).toEqual([
      ["Tara Tenant", "2024-03-01"],
      ["Moving Mia", "2024-05-01"],
    ]);
    expect(new Set(inUp.map((tenant) => tenant.occupancyId)).size).toBe(1);
    const members = await db.select().from(occupancyMembers).where(eq(occupancyMembers.occupancyId, inUp[0]!.occupancyId));
    expect(members.filter((member) => member.isPrimaryContact)).toHaveLength(1);

    const audit = await db.select().from(auditLogs).where(eq(auditLogs.action, "occupancy.tenant_added"));
    expect(audit.some((row) => (row.details as { overlapConfirmed?: boolean }).overlapConfirmed === true)).toBe(true);
    expect(failure(await as(ids.tech, (tx, context) => addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitA2, partyId: tara!.id, startsOn: "2024-03-01" })))).toMatch(
      /can't/,
    );
    expect(failure(await as(ids.admin, (tx, context) => addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitB1, partyId: tara!.id, startsOn: "2024-03-01" })))).toBe(
      "Choose a unit.",
    );
  });

  it("moves tenants out, passing on the primary contact and ending the tenancy with the last one", async () => {
    const before = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    const tara = before.tenants.find((tenant) => tenant.name === "Tara Tenant")!;
    const mia = before.tenants.find((tenant) => tenant.name === "Moving Mia" && tenant.unitNumber === "Up")!;

    expect(failure(await as(ids.admin, (tx, context) => moveOut(tx, context, { propertyId: ids.propA, memberId: tara.memberId, endsOn: "2024-02-01" })))).toBe(
      "Pick a date after the move-in.",
    );
    expect(await as(ids.admin, (tx, context) => moveOut(tx, context, { propertyId: ids.propA, memberId: tara.memberId, endsOn: "2024-06-01" }))).toEqual({ ok: true });
    const [miaRow] = await db.select().from(occupancyMembers).where(eq(occupancyMembers.id, mia.memberId));
    expect(miaRow!.isPrimaryContact).toBe(true);

    expect(await as(ids.admin, (tx, context) => moveOut(tx, context, { propertyId: ids.propA, memberId: mia.memberId, endsOn: "2024-07-01" }))).toEqual({ ok: true });
    const [occupancy] = await db.select().from(occupancies).where(eq(occupancies.id, mia.occupancyId));
    expect(occupancy).toMatchObject({ status: "ended", endsOn: "2024-07-01" });
    const after = (await as(ids.admin, (tx, context) => propertyPeople(tx, context, ids.propA)))!;
    expect(after.tenants.filter((tenant) => tenant.unitNumber === "Up")).toEqual([]);

    // The unit is free again from that date: a new tenant starts a new tenancy.
    expect(await as(ids.admin, (tx, context) => addTenant(tx, context, { propertyId: ids.propA, unitId: ids.unitA1, partyId: ids.outsider, startsOn: "2024-07-01" }))).toEqual({
      ok: true,
    });
    expect(failure(await as(ids.pm, (tx, context) => moveOut(tx, context, { propertyId: ids.propB, memberId: mia.memberId, endsOn: "2024-08-01" })))).toMatch(/can't/);
  });
});
