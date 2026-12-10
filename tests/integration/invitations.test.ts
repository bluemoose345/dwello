import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withAnonymousScope, withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import { can, type AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { invitations, organizationMemberships, partyUsers, users } from "@/modules/identity/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import {
  createInvitation,
  invitationOptions,
  listPendingInvitations,
  renewInvitationLink,
  revokeInvitation,
} from "@/modules/identity/invitations";
import { listMembers } from "@/modules/identity/people";
import {
  InvitationError,
  inviterStillAuthorized,
  lookupInvitation,
  redeemInvitation,
  type InvitationErrorCode,
} from "@/modules/identity/invitation-acceptance";
import { hashInvitationToken } from "@/modules/identity/invitation-tokens";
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
  uniqueSuffix,
} from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("invitations (copyable links, single use, no self-escalation)", () => {
  let db: Database;
  let pool: Pool;

  const ids = {} as Record<
    "orgA" | "orgB" | "adminA" | "adminB" | "pmScoped" | "propA1" | "propA2" | "unitA1" | "occupant" | "owner" | "bystander",
    string
  >;

  async function contextFor(userId: string, organizationId: string): Promise<AccessContext> {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return context;
  }

  async function asAdmin<T>(fn: (context: AccessContext, tx: Parameters<Parameters<typeof withScope>[1]>[0]) => Promise<T>, adminId = ids.adminA, orgId = ids.orgA) {
    const context = await contextFor(adminId, orgId);
    return withScope({ userId: adminId, organizationId: orgId }, (tx) => fn(context, tx), db);
  }

  function email(label: string): string {
    return `${label}.${uniqueSuffix()}@example.test`;
  }

  function identity(address: string, subject = randomUUID()) {
    return { provider: "test", subject, email: address };
  }

  async function invite(input: Record<string, unknown>, adminId = ids.adminA, orgId = ids.orgA) {
    const result = await asAdmin((context, tx) => createInvitation(tx, context, input), adminId, orgId);
    if (!result.ok) throw result.error;
    return result;
  }

  async function redeemError(promise: Promise<unknown>): Promise<InvitationErrorCode | "none" | "other"> {
    try {
      await promise;
      return "none";
    } catch (error) {
      return error instanceof InvitationError ? error.code : "other";
    }
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.orgA = (await createOrganization(db, "Invite Org A")).id;
    ids.orgB = (await createOrganization(db, "Invite Org B")).id;
    ids.propA1 = await createProperty(db, ids.orgA, "Bridge Duplex");
    ids.propA2 = await createProperty(db, ids.orgA, "Daisy Duplex");
    ids.unitA1 = await createUnit(db, ids.orgA, ids.propA1, "Up");

    ids.adminA = await createUser(db, "Admin A");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.adminA), "org_admin");
    ids.adminB = await createUser(db, "Admin B");
    await assignRole(db, ids.orgB, await addMember(db, ids.orgB, ids.adminB), "org_admin");
    ids.pmScoped = await createUser(db, "Scoped PM");
    await assignRole(db, ids.orgA, await addMember(db, ids.orgA, ids.pmScoped), "property_manager", { propertyId: ids.propA1 });
    ids.bystander = await createUser(db, "Bystander");

    // An occupant of unit Up and an owner of Bridge Duplex, neither with a login yet.
    ids.occupant = await createParty(db, ids.orgA, "Gretchen Example");
    const [occupancy] = await db
      .insert(occupancies)
      .values({ organizationId: ids.orgA, unitId: ids.unitA1, startsOn: "2026-06-27", status: "active" })
      .returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({
      organizationId: ids.orgA,
      occupancyId: occupancy!.id,
      partyId: ids.occupant,
      memberType: "primary_tenant",
    });
    ids.owner = await createParty(db, ids.orgA, "Example Holdings LLC");
    await db.insert(propertyOwnerships).values({
      organizationId: ids.orgA,
      propertyId: ids.propA1,
      ownerPartyId: ids.owner,
      startsOn: "2026-01-01",
      ownershipPercent: "100",
    });
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("creates a link whose token is stored only as a hash, and audits it", async () => {
    const address = email("timothy");
    const created = await invite({ email: address.toUpperCase(), roleKey: "property_manager", scope: "organization", displayName: "Timothy" });
    expect(created.email).toBe(address);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const [row] = await db.select().from(invitations).where(eq(invitations.id, created.invitationId));
    expect(row!.tokenHash).toBe(createHash("sha256").update(created.token).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(created.token);
    const days = (row!.expiresAt.getTime() - row!.createdAt.getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);

    const audit = await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, created.invitationId), eq(auditLogs.action, "invitation.created")));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]!.details)).not.toContain(created.token);
  });

  it("carries the invited phone number to the new membership", async () => {
    const address = email("phone.new");
    const created = await invite({ email: address, roleKey: "auditor", scope: "organization", phone: "(216) 555-0142" });
    const redeemed = await redeemInvitation(hashInvitationToken(created.token)!, identity(address), null, db);
    const row = await db.execute<{ phone: string | null }>(sql`
      select phone from identity.organization_memberships where organization_id = ${ids.orgA}::uuid and user_id = ${redeemed.userId}::uuid`);
    expect(row.rows[0]!.phone).toBe("2165550142");
    expect(await invite({ email: email("phone.bad"), roleKey: "auditor", scope: "organization", phone: "555" }).catch((error: { message: string }) => error.message)).toBe("Enter a 10-digit phone number.");
  });

  it("redeems once: creates the user, membership and scoped role, then refuses the same link", async () => {
    const address = email("pm.new");
    const created = await invite({ email: address, roleKey: "property_manager", scope: "property", propertyId: ids.propA2 });
    const hash = hashInvitationToken(created.token)!;

    const details = await lookupInvitation(hash, db);
    expect(details).toMatchObject({ state: "open", email: address, roleKey: "property_manager", scopeLabel: "Daisy Duplex", accountExists: false });
    expect(await inviterStillAuthorized(details!, db)).toBe(true);

    const who = identity(address);
    const redeemed = await redeemInvitation(hash, who, "Stefanie New", db);
    expect(redeemed).toMatchObject({ portal: "manager", createdUser: true });

    const [user] = await db.select().from(users).where(eq(users.id, redeemed.userId));
    expect(user).toMatchObject({ email: address, status: "active", authProvider: "test", authSubject: who.subject });
    expect(user!.emailVerifiedAt).not.toBeNull();

    const context = await contextFor(redeemed.userId, ids.orgA);
    expect(context.grants.map((grant) => [grant.roleKey, grant.scopeType, grant.propertyId])).toEqual([
      ["property_manager", "property", ids.propA2],
    ]);
    expect(can(context, "property.view", { kind: "property", propertyId: ids.propA2 })).toBe(true);
    expect(can(context, "property.view", { kind: "property", propertyId: ids.propA1 })).toBe(false);

    expect((await lookupInvitation(hash, db))!.state).toBe("redeemed");
    expect(await redeemError(redeemInvitation(hash, who, null, db))).toBe("invitation_closed");

    const audit = await db
      .select({ actor: auditLogs.actorUserId })
      .from(auditLogs)
      .where(and(eq(auditLogs.resourceId, created.invitationId), eq(auditLogs.action, "invitation.redeemed")));
    expect(audit).toEqual([{ actor: redeemed.userId }]);
  });

  it("refuses expired, cancelled and replaced links", async () => {
    const expired = await invite({ email: email("late"), roleKey: "technician", scope: "organization" });
    await db.execute(sql`
      update identity.invitations
      set created_at = now() - interval '9 days', expires_at = now() - interval '2 days'
      where id = ${expired.invitationId}`);
    const expiredHash = hashInvitationToken(expired.token)!;
    expect((await lookupInvitation(expiredHash, db))!.state).toBe("expired");
    expect(await redeemError(redeemInvitation(expiredHash, identity(expired.email), null, db))).toBe("invitation_closed");

    const cancelled = await invite({ email: email("cancel"), roleKey: "technician", scope: "organization" });
    expect(await asAdmin((context, tx) => revokeInvitation(tx, context, cancelled.invitationId))).toEqual({ ok: true });
    const cancelledHash = hashInvitationToken(cancelled.token)!;
    expect((await lookupInvitation(cancelledHash, db))!.state).toBe("revoked");
    expect(await redeemError(redeemInvitation(cancelledHash, identity(cancelled.email), null, db))).toBe("invitation_closed");

    const renewed = await invite({ email: email("renew"), roleKey: "technician", scope: "organization" });
    const fresh = await asAdmin((context, tx) => renewInvitationLink(tx, context, renewed.invitationId));
    if (!fresh.ok) throw fresh.error;
    expect(fresh.token).not.toBe(renewed.token);
    expect(await lookupInvitation(hashInvitationToken(renewed.token)!, db)).toBeNull();
    const [row] = await db.select({ sentCount: invitations.sentCount }).from(invitations).where(eq(invitations.id, renewed.invitationId));
    expect(row!.sentCount).toBe(2);
    await redeemInvitation(hashInvitationToken(fresh.token)!, identity(renewed.email), null, db);
  });

  it("only redeems for the invited email address", async () => {
    const created = await invite({ email: email("right"), roleKey: "technician", scope: "organization" });
    const hash = hashInvitationToken(created.token)!;
    expect(await redeemError(redeemInvitation(hash, identity(email("wrong")), null, db))).toBe("email_mismatch");
    expect((await lookupInvitation(hash, db))!.state).toBe("open");
  });

  it("does not let anyone invite themselves or give access they lack", async () => {
    const [admin] = await db.select({ email: users.email }).from(users).where(eq(users.id, ids.adminA));
    const self = await asAdmin((context, tx) =>
      createInvitation(tx, context, { email: admin!.email, roleKey: "auditor", scope: "organization" }),
    );
    expect(self.ok).toBe(false);

    const pm = await asAdmin(
      (context, tx) => createInvitation(tx, context, { email: email("friend"), roleKey: "technician", scope: "property", propertyId: ids.propA1 }),
      ids.pmScoped,
    );
    expect(pm.ok).toBe(false);
    if (!pm.ok) expect(pm.error.code).toBe("forbidden");

    const denials = await db
      .select({ actor: auditLogs.actorUserId })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "invitation.create"), eq(auditLogs.outcome, "denied"), eq(auditLogs.organizationId, ids.orgA)));
    expect(denials.map((row) => row.actor).sort()).toEqual([ids.adminA, ids.pmScoped].sort());
  });

  it("links a tenant login to the occupant record, which gives access to that home only", async () => {
    const options = await asAdmin((context, tx) => invitationOptions(tx, context));
    expect(options.parties.find((party) => party.id === ids.occupant)).toMatchObject({ isOccupant: true, isOwner: false });
    expect(options.parties.find((party) => party.id === ids.owner)).toMatchObject({ isOwner: true });

    await expect(asAdmin((context, tx) => createInvitation(tx, context, { email: email("t"), roleKey: "tenant", scope: "organization" }))).rejects.toThrow(
      /Select a tenant/,
    );
    await expect(
      asAdmin((context, tx) => createInvitation(tx, context, { email: email("t"), roleKey: "tenant", scope: "organization", partyId: ids.owner })),
    ).rejects.toThrow(/no current lease/);

    const address = email("gretchen");
    const created = await invite({ email: address, roleKey: "tenant", scope: "organization", partyId: ids.occupant });
    const redeemed = await redeemInvitation(hashInvitationToken(created.token)!, identity(address), null, db);
    expect(redeemed.portal).toBe("tenant");

    const [link] = await db.select().from(partyUsers).where(eq(partyUsers.partyId, ids.occupant));
    expect(link!.userId).toBe(redeemed.userId);
    const context = await contextFor(redeemed.userId, ids.orgA);
    expect([...context.occupiedUnits.keys()]).toEqual([ids.unitA1]);
    expect(can(context, "property.view", { kind: "property", propertyId: ids.propA2 })).toBe(false);

    const [profile] = await db.execute<{ display_name: string }>(
      sql`select display_name from identity.user_profiles where user_id = ${redeemed.userId}`,
    ).then((result) => result.rows);
    expect(profile!.display_name).toBe("Gretchen Example");

    await expect(
      asAdmin((context, tx) => createInvitation(tx, context, { email: email("again"), roleKey: "tenant", scope: "organization", partyId: ids.occupant })),
    ).rejects.toThrow(/already has a login/);
  });

  it("adds an existing Dwello user without a second account, and refuses a different identity for their address", async () => {
    const existingId = await createUser(db, "Existing Person");
    const [existing] = await db.select().from(users).where(eq(users.id, existingId));
    const created = await invite({ email: existing!.email, roleKey: "auditor", scope: "organization" });
    const hash = hashInvitationToken(created.token)!;
    expect((await lookupInvitation(hash, db))!.accountExists).toBe(true);

    expect(await redeemError(redeemInvitation(hash, identity(existing!.email), null, db))).toBe("account_mismatch");
    const redeemed = await redeemInvitation(hash, { provider: "test", subject: existing!.authSubject!, email: existing!.email }, null, db);
    expect(redeemed).toMatchObject({ userId: existingId, createdUser: false });
  });

  it("stops working when the inviter loses their access", async () => {
    const formerAdmin = await createUser(db, "Former Admin");
    const membership = await addMember(db, ids.orgA, formerAdmin);
    await assignRole(db, ids.orgA, membership, "org_admin");
    const created = await invite({ email: email("orphan"), roleKey: "technician", scope: "organization" }, formerAdmin);
    const hash = hashInvitationToken(created.token)!;

    await db.update(organizationMemberships).set({ status: "ended", effectiveUntil: sql`now()` }).where(eq(organizationMemberships.id, membership));
    const details = await lookupInvitation(hash, db);
    expect(await inviterStillAuthorized(details!, db)).toBe(false);
    expect(await redeemError(redeemInvitation(hash, identity(created.email), null, db))).toBe("inviter_inactive");
  });

  it("keeps one waiting invitation per address and replaces an expired one", async () => {
    const address = email("dupe");
    const first = await invite({ email: address, roleKey: "technician", scope: "organization" });
    const second = await asAdmin((context, tx) => createInvitation(tx, context, { email: address, roleKey: "auditor", scope: "organization" }));
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe("conflict");

    await db.execute(sql`
      update identity.invitations set created_at = now() - interval '9 days', expires_at = now() - interval '1 day'
      where id = ${first.invitationId}`);
    const third = await invite({ email: address, roleKey: "auditor", scope: "organization" });
    const [old] = await db.select({ revokedAt: invitations.revokedAt }).from(invitations).where(eq(invitations.id, first.invitationId));
    expect(old!.revokedAt).not.toBeNull();
    expect(third.invitationId).not.toBe(first.invitationId);
  });

  it("keeps invitations inside their organization", async () => {
    const created = await invite({ email: email("private"), roleKey: "technician", scope: "organization" });
    await expect(asAdmin((context, tx) => revokeInvitation(tx, context, created.invitationId), ids.adminB, ids.orgB)).rejects.toThrow(/not found/i);
    await expect(asAdmin((context, tx) => renewInvitationLink(tx, context, created.invitationId), ids.adminB, ids.orgB)).rejects.toThrow(/not found/i);
    const listedInB = await asAdmin((context, tx) => listPendingInvitations(tx, context), ids.adminB, ids.orgB);
    expect(listedInB.find((item) => item.id === created.invitationId)).toBeUndefined();

    // Without a user context, dwello_app sees no invitation rows at all; only the lookup function works.
    const visible = await withAnonymousScope((tx) => tx.select({ id: invitations.id }).from(invitations), db);
    expect(visible).toEqual([]);
    const outsider = await withScope({ userId: ids.bystander }, (tx) => tx.select({ id: invitations.id }).from(invitations), db);
    expect(outsider).toEqual([]);
  });

  it("lists members with their access for people who may see the whole directory", async () => {
    const members = await asAdmin((context, tx) => listMembers(tx, context));
    const admin = members.find((member) => member.userId === ids.adminA);
    expect(admin).toMatchObject({ isYou: true, access: [{ roleKey: "org_admin", scopeLabel: null }] });
    const scoped = members.find((member) => member.userId === ids.pmScoped);
    expect(scoped!.access).toEqual([expect.objectContaining({ roleKey: "property_manager", scopeLabel: "Bridge Duplex" })]);

    await expect(asAdmin((context, tx) => listMembers(tx, context), ids.pmScoped)).rejects.toThrow(/can't see/);
    await expect(asAdmin((context, tx) => listPendingInvitations(tx, context), ids.pmScoped)).rejects.toThrow(/can't invite/);
  });

  it("will not lift a suspension through an invitation", async () => {
    const suspended = await createUser(db, "Paused Person");
    await addMember(db, ids.orgA, suspended, "suspended");
    const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, suspended));
    const result = await asAdmin((context, tx) => createInvitation(tx, context, { email: row!.email, roleKey: "technician", scope: "organization" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/suspended/);
  });
});
