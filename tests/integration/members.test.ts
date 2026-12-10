import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { addMemberAccess, getMemberDetail, removeMemberAccess, setMemberPhone, setMemberStatus } from "@/modules/identity/members";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("member page (change access, suspend)", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "otherOrg" | "admin" | "adminMembership" | "pm" | "pmMembership" | "staff" | "staffMembership" | "propA" | "propB", string>;

  async function contextFor(userId: string, organizationId = ids.org): Promise<AccessContext | null> {
    return withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
  }

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>): Promise<T> {
    const context = await contextFor(userId);
    if (!context) throw new Error("no context");
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function errorOf(promise: Promise<unknown>): Promise<string> {
    try {
      const result = (await promise) as { ok?: boolean; error?: { code: string } };
      return result && result.ok === false ? result.error!.code : "none";
    } catch (error) {
      return (error as { code?: string }).code ?? "other";
    }
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Member Org")).id;
    ids.otherOrg = (await createOrganization(db, "Member Other Org")).id;
    ids.propA = await createProperty(db, ids.org, "Alder Court");
    ids.propB = await createProperty(db, ids.org, "Birch Row");
    ids.admin = await createUser(db, "Member Admin");
    ids.adminMembership = await addMember(db, ids.org, ids.admin);
    await assignRole(db, ids.org, ids.adminMembership, "org_admin");
    ids.pm = await createUser(db, "Member PM");
    ids.pmMembership = await addMember(db, ids.org, ids.pm);
    await assignRole(db, ids.org, ids.pmMembership, "property_manager", { propertyId: ids.propA });
    ids.staff = await createUser(db, "Member Staff");
    ids.staffMembership = await addMember(db, ids.org, ids.staff);
    await assignRole(db, ids.org, ids.staffMembership, "technician", { propertyId: ids.propA });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("shows a member's access and what an administrator may change", async () => {
    const detail = (await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.staffMembership)))!;
    expect(detail.displayName).toBe("Member Staff");
    expect(detail.grants).toEqual([expect.objectContaining({ roleKey: "technician", scopeLabel: "Alder Court", canRemove: true })]);
    expect(detail.addable.map((role) => role.key)).toContain("property_manager");
    expect(detail.addable.find((role) => role.key === "property_manager")).toMatchObject({ organizationScope: true });
    expect(detail.addable.some((role) => role.key === "tenant" || role.key === "landlord" || role.key === "contractor")).toBe(false);
    expect(detail).toMatchObject({ canSuspend: true, canReactivate: false, isYou: false });
  });

  it("offers nothing on your own page", async () => {
    const detail = (await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.adminMembership)))!;
    expect(detail.isYou).toBe(true);
    expect(detail.addable).toEqual([]);
    expect(detail.grants.every((grant) => !grant.canRemove)).toBe(true);
    expect(detail.canSuspend).toBe(false);
    expect(await errorOf(as(ids.admin, (tx, context) => setMemberStatus(tx, context, { membershipId: ids.adminMembership, status: "suspended" })))).toBe("forbidden");
  });

  it("is hidden from people without membership.view and from other workspaces", async () => {
    expect(await errorOf(as(ids.pm, (tx, context) => getMemberDetail(tx, context, ids.staffMembership)))).toBe("forbidden");
    const otherAdmin = await createUser(db, "Other Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, otherAdmin), "org_admin");
    const context = (await contextFor(otherAdmin, ids.otherOrg))!;
    const seen = await withScope({ userId: otherAdmin, organizationId: ids.otherOrg }, (tx) => getMemberDetail(tx, context, ids.staffMembership), db);
    expect(seen).toBeNull();
  });

  it("adds and removes access, with an audit trail", async () => {
    await as(ids.admin, (tx, context) => addMemberAccess(tx, context, { membershipId: ids.staffMembership, roleKey: "maintenance_coordinator", propertyId: ids.propB }));
    expect(await errorOf(as(ids.admin, (tx, context) => addMemberAccess(tx, context, { membershipId: ids.staffMembership, roleKey: "maintenance_coordinator", propertyId: ids.propB })))).toBe(
      "validation_failed",
    );
    expect(await errorOf(as(ids.admin, (tx, context) => addMemberAccess(tx, context, { membershipId: ids.staffMembership, roleKey: "tenant" })))).toBe("validation_failed");

    const staffContext = (await contextFor(ids.staff))!;
    expect(staffContext.grants.some((grant) => grant.roleKey === "maintenance_coordinator")).toBe(true);

    const detail = (await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.staffMembership)))!;
    const added = detail.grants.find((grant) => grant.roleKey === "maintenance_coordinator")!;
    expect(added.scopeLabel).toBe("Birch Row");
    await as(ids.admin, (tx, context) => removeMemberAccess(tx, context, { membershipId: ids.staffMembership, assignmentId: added.assignmentId }));
    expect((await contextFor(ids.staff))!.grants.some((grant) => grant.roleKey === "maintenance_coordinator")).toBe(false);

    // The assignment id must belong to the member named.
    const tech = detail.grants.find((grant) => grant.roleKey === "technician")!;
    expect(await errorOf(as(ids.admin, (tx, context) => removeMemberAccess(tx, context, { membershipId: ids.pmMembership, assignmentId: tech.assignmentId })))).toBe("not_found");

    const audit = await db.execute<{ action: string }>(sql`
      select action from audit.audit_logs where organization_id = ${ids.org}::uuid and action like 'role_assignment.%' and outcome = 'success' order by occurred_at`);
    expect(audit.rows.map((row) => row.action)).toEqual(["role_assignment.granted", "role_assignment.revoked"]);
  });

  it("does not let a scoped manager grant beyond their own authority", async () => {
    expect(await errorOf(as(ids.pm, (tx, context) => addMemberAccess(tx, context, { membershipId: ids.staffMembership, roleKey: "technician", propertyId: ids.propB })))).toBe("forbidden");
  });

  it("suspends and reactivates; a suspended member loses access", async () => {
    expect(await errorOf(as(ids.pm, (tx, context) => setMemberStatus(tx, context, { membershipId: ids.staffMembership, status: "suspended" })))).toBe("forbidden");
    await as(ids.admin, (tx, context) => setMemberStatus(tx, context, { membershipId: ids.staffMembership, status: "suspended" }));
    expect(await contextFor(ids.staff)).toBeNull();
    expect(await errorOf(as(ids.admin, (tx, context) => setMemberStatus(tx, context, { membershipId: ids.staffMembership, status: "suspended" })))).toBe("validation_failed");
    const detail = (await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.staffMembership)))!;
    expect(detail).toMatchObject({ membershipStatus: "suspended", canSuspend: false, canReactivate: true });

    await as(ids.admin, (tx, context) => setMemberStatus(tx, context, { membershipId: ids.staffMembership, status: "active" }));
    expect(await contextFor(ids.staff)).not.toBeNull();
    const audit = await db.execute<{ action: string }>(sql`
      select action from audit.audit_logs where organization_id = ${ids.org}::uuid and action like 'membership.%' and outcome = 'success' order by occurred_at`);
    expect(audit.rows.map((row) => row.action)).toEqual(["membership.suspended", "membership.reactivated"]);
  });
  it("keeps phone numbers as digits: an administrator for anyone, everyone for themselves", async () => {
    expect(await errorOf(as(ids.admin, (tx, context) => setMemberPhone(tx, context, { membershipId: ids.staffMembership, phone: "(216) 555-0123" })))).toBe("none");
    expect(await errorOf(as(ids.staff, (tx, context) => setMemberPhone(tx, context, { membershipId: ids.staffMembership, phone: "216.555.0199" })))).toBe("none");
    expect(await errorOf(as(ids.staff, (tx, context) => setMemberPhone(tx, context, { membershipId: ids.pmMembership, phone: "2165550100" })))).toBe("forbidden");
    expect(await errorOf(as(ids.admin, (tx, context) => setMemberPhone(tx, context, { membershipId: ids.pmMembership, phone: "12345" })))).toBe("validation_failed");
    const detail = await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.staffMembership));
    expect(detail).toMatchObject({ phone: "2165550199", canEditPhone: true });
    const audit = await db.execute<{ details: Record<string, unknown> }>(sql`
      select details from audit.audit_logs where organization_id = ${ids.org}::uuid and action = 'membership.phone_changed' order by occurred_at`);
    expect(audit.rows).toHaveLength(2);
    expect(JSON.stringify(audit.rows)).not.toContain("555");
  });
});
