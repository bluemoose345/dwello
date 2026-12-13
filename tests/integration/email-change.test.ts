import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import {
  cancelEmailChange,
  confirmEmailChange,
  emailChangeMessage,
  lookupEmailChange,
  pendingEmailChange,
  requestMemberEmailChange,
  requestOwnEmailChange,
  sendEmailChangeLink,
  type AuthEmailUpdate,
} from "@/modules/identity/email-change";
import { getMemberDetail } from "@/modules/identity/members";
import { saveMemberDetails } from "@/modules/identity/member-profile";
import { emailChanges, userProfiles, users } from "@/modules/identity/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

type Tx = Parameters<Parameters<typeof withScope>[1]>[0];
type Id =
  | "org"
  | "otherOrg"
  | "propA"
  | "propB"
  | "admin"
  | "pm"
  | "pmOther"
  | "coordinator"
  | "tech"
  | "techMembership"
  | "tenant"
  | "tenantMembership"
  | "landlord"
  | "landlordMembership"
  | "shared"
  | "sharedMembership";

describeDb("changing email addresses and member details", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<Id, string>;
  const accepted: { provider: string; subject: string; email: string }[] = [];
  const acceptAll: AuthEmailUpdate = async (provider, subject, email) => {
    accepted.push({ provider, subject, email });
    return "ok";
  };

  async function contextFor(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("no context");
    return context;
  }

  async function as<T>(userId: string, fn: (tx: Tx, context: AccessContext) => Promise<T>): Promise<T> {
    const context = await contextFor(userId);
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

  async function emailOf(userId: string): Promise<string> {
    const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    return row!.email;
  }

  async function member(name: string, role: string, options: { propertyId?: string } = {}) {
    const userId = await createUser(db, name);
    const membershipId = await addMember(db, ids.org, userId);
    await assignRole(db, ids.org, membershipId, role, options);
    return { userId, membershipId };
  }

  function address(local: string): string {
    return `${local}.${Math.random().toString(36).slice(2, 8)}@example.test`;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Email Org")).id;
    ids.otherOrg = (await createOrganization(db, "Email Other Org")).id;
    ids.propA = await createProperty(db, ids.org, "Aspen Court");
    ids.propB = await createProperty(db, ids.org, "Beech Row");
    const unitA = await createUnit(db, ids.org, ids.propA, "1");

    ids.admin = (await member("Email Admin", "org_admin")).userId;
    ids.pm = (await member("Email PM", "property_manager", { propertyId: ids.propA })).userId;
    ids.pmOther = (await member("Email PM Other", "property_manager", { propertyId: ids.propB })).userId;
    ids.coordinator = (await member("Email Coordinator", "maintenance_coordinator")).userId;
    ({ userId: ids.tech, membershipId: ids.techMembership } = await member("Email Tech", "technician", { propertyId: ids.propA }));

    ({ userId: ids.tenant, membershipId: ids.tenantMembership } = await member("Email Tenant", "tenant"));
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: unitA, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: await linkParty(db, ids.org, ids.tenant, "Email Tenant"), memberType: "primary_tenant" });

    ({ userId: ids.landlord, membershipId: ids.landlordMembership } = await member("Email Landlord", "landlord"));
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Email Landlord"), startsOn: "2020-01-01" });

    // A tenant here who also belongs to another workspace.
    ({ userId: ids.shared, membershipId: ids.sharedMembership } = await member("Email Shared", "tenant"));
    const unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    const [occupancy2] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: unitA2, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy2!.id, partyId: await linkParty(db, ids.org, ids.shared, "Email Shared"), memberType: "primary_tenant" });
    await addMember(db, ids.otherOrg, ids.shared);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("changes your own address only once the link is used, and keeps the sign-in address in step", async () => {
    const newEmail = address("Own.New").toUpperCase();
    const request = await as(ids.coordinator, (tx, context) => requestOwnEmailChange(tx, context, `  ${newEmail} `));
    if (!request.ok) throw new Error("request refused");
    expect(request.to).toBe(newEmail.toLowerCase());
    expect(request.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Nothing changes until the link is used; only the token's hash is stored.
    expect(await emailOf(ids.coordinator)).not.toBe(request.to);
    const [stored] = await db.select({ tokenHash: emailChanges.tokenHash }).from(emailChanges).where(eq(emailChanges.id, request.changeId));
    expect(stored!.tokenHash).not.toContain(request.token);
    expect(await lookupEmailChange(request.token, db)).toEqual({ newEmail: request.to, state: "open" });
    expect(await as(ids.coordinator, (tx) => pendingEmailChange(tx, ids.coordinator))).toMatchObject({ newEmail: request.to });

    const confirmed = await confirmEmailChange(request.token, acceptAll, db);
    expect(confirmed).toEqual({ ok: true, email: request.to });
    expect(await emailOf(ids.coordinator)).toBe(request.to);
    expect(accepted.at(-1)).toMatchObject({ provider: "test", email: request.to });
    expect(await lookupEmailChange(request.token, db)).toEqual({ newEmail: request.to, state: "confirmed" });
    expect(await confirmEmailChange(request.token, acceptAll, db)).toEqual({ ok: false, failure: "used" });

    const audit = await db.execute<{ action: string; details: Record<string, unknown> }>(
      sql`select action, details from audit.audit_logs where resource_id = ${ids.coordinator}::uuid and action like 'user.email%' order by occurred_at`,
    );
    expect(audit.rows.map((row) => row.action)).toEqual(["user.email_change_requested", "user.email_changed"]);
    expect(JSON.stringify(audit.rows)).not.toContain(request.to);
  });

  it("rolls everything back when the sign-in provider refuses the address", async () => {
    const before = await emailOf(ids.tech);
    const request = await as(ids.tech, (tx, context) => requestOwnEmailChange(tx, context, address("taken")));
    if (!request.ok) throw new Error("request refused");
    const refused = await confirmEmailChange(request.token, async () => "in_use", db);
    expect(refused).toEqual({ ok: false, failure: "in_use" });
    expect(await emailOf(ids.tech)).toBe(before);
    expect(await lookupEmailChange(request.token, db)).toMatchObject({ state: "open" });
  });

  it("refuses bad, expired, replaced and cancelled links", async () => {
    expect(await lookupEmailChange("not-a-token", db)).toBeNull();
    expect(await confirmEmailChange("x".repeat(43), acceptAll, db)).toEqual({ ok: false, failure: "invalid" });

    const past = new Date(Date.now() - 48 * 3600_000);
    const expired = await as(ids.landlord, (tx, context) => requestOwnEmailChange(tx, context, address("late"), past));
    if (!expired.ok) throw new Error("request refused");
    expect(await lookupEmailChange(expired.token, db)).toMatchObject({ state: "expired" });
    expect(await confirmEmailChange(expired.token, acceptAll, db)).toEqual({ ok: false, failure: "expired" });

    const first = await as(ids.landlord, (tx, context) => requestOwnEmailChange(tx, context, address("first")));
    const second = await as(ids.landlord, (tx, context) => requestOwnEmailChange(tx, context, address("second")));
    if (!first.ok || !second.ok) throw new Error("request refused");
    expect(await lookupEmailChange(first.token, db)).toMatchObject({ state: "cancelled" });
    expect(await confirmEmailChange(first.token, acceptAll, db)).toEqual({ ok: false, failure: "invalid" });

    expect(await errorOf(as(ids.coordinator, (tx, context) => cancelEmailChange(tx, context, second.changeId)))).toBe("forbidden");
    expect(await errorOf(as(ids.landlord, (tx, context) => cancelEmailChange(tx, context, second.changeId)))).toBe("none");
    expect(await lookupEmailChange(second.token, db)).toMatchObject({ state: "cancelled" });
    expect(await as(ids.landlord, (tx) => pendingEmailChange(tx, ids.landlord))).toBeNull();
  });

  it("refuses an address another member already uses, or the current one", async () => {
    const taken = await emailOf(ids.admin);
    expect(await errorOf(as(ids.pm, (tx, context) => requestOwnEmailChange(tx, context, taken)))).toBe("validation_failed");
    const current = await emailOf(ids.pm);
    expect(await errorOf(as(ids.pm, (tx, context) => requestOwnEmailChange(tx, context, current)))).toBe("validation_failed");
    expect(await errorOf(as(ids.pm, (tx, context) => requestOwnEmailChange(tx, context, "not an address")))).toBe("validation_failed");
  });

  it("lets administrators and the tenant's property manager change a tenant's email, and nobody else", async () => {
    const changeAs = (userId: string, membershipId: string) =>
      errorOf(as(userId, (tx, context) => requestMemberEmailChange(tx, context, { membershipId, newEmail: address("member") })));
    expect(await changeAs(ids.admin, ids.tenantMembership)).toBe("none");
    expect(await changeAs(ids.pm, ids.tenantMembership)).toBe("none");
    expect(await changeAs(ids.pm, ids.landlordMembership)).toBe("none");
    expect(await changeAs(ids.pmOther, ids.tenantMembership)).toBe("forbidden");
    expect(await changeAs(ids.coordinator, ids.tenantMembership)).toBe("forbidden");
    expect(await changeAs(ids.tech, ids.tenantMembership)).toBe("forbidden");
    // Staff are the administrators' to change; your own is changed on Account.
    expect(await changeAs(ids.pm, ids.techMembership)).toBe("forbidden");
    expect(await changeAs(ids.admin, ids.techMembership)).toBe("none");
    expect(await changeAs(ids.tenant, ids.tenantMembership)).toBe("forbidden");

    const denied = await db.execute(sql`
      select 1 from audit.audit_logs where actor_user_id = ${ids.pmOther}::uuid and action = 'user.email_change_requested' and outcome = 'denied'`);
    expect(denied.rows.length).toBe(1);
  });

  it("confirms a manager's change from the link alone", async () => {
    const request = await as(ids.admin, (tx, context) => requestMemberEmailChange(tx, context, { membershipId: ids.tenantMembership, newEmail: address("tenant.new") }));
    if (!request.ok) throw new Error("request refused");
    expect(request.toName).toBe("Email Tenant");
    const detail = await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.tenantMembership));
    expect(detail).toMatchObject({ canEditPhone: true, canEditProfile: true, pendingEmail: { newEmail: request.to } });
    expect(await confirmEmailChange(request.token, acceptAll, db)).toMatchObject({ ok: true });
    expect(await emailOf(ids.tenant)).toBe(request.to);
  });

  it("keeps managers away from the name and email of someone in another workspace", async () => {
    const detail = await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.sharedMembership));
    expect(detail).toMatchObject({ canEditPhone: true, canEditProfile: false, pendingEmail: null });
    expect(await errorOf(as(ids.admin, (tx, context) => requestMemberEmailChange(tx, context, { membershipId: ids.sharedMembership, newEmail: address("shared") })))).toBe("forbidden");
    expect(await errorOf(as(ids.admin, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.sharedMembership, phone: "2165550111", displayName: "New Name" })))).toBe("forbidden");
    expect(await errorOf(as(ids.admin, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.sharedMembership, phone: "2165550111" })))).toBe("none");
    // The database refuses too, whatever the caller.
    await expect(as(ids.admin, (tx) => tx.execute(sql`select identity.set_member_display_name(${ids.shared}::uuid, 'Sneaky')`))).rejects.toThrow();
  });

  it("refuses a manager's link once the person has joined another workspace", async () => {
    const newcomer = await member("Email Newcomer", "technician");
    const request = await as(ids.admin, (tx, context) => requestMemberEmailChange(tx, context, { membershipId: newcomer.membershipId, newEmail: address("newcomer") }));
    if (!request.ok) throw new Error("request refused");
    await addMember(db, ids.otherOrg, newcomer.userId);
    expect(await confirmEmailChange(request.token, acceptAll, db)).toEqual({ ok: false, failure: "unavailable" });
  });

  it("lets managers in scope change a tenant's name and phone", async () => {
    expect(await errorOf(as(ids.pm, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.tenantMembership, phone: "(216) 555-0142", displayName: "  Renamed   Tenant " })))).toBe("none");
    const [profile] = await db.select({ name: userProfiles.displayName }).from(userProfiles).where(eq(userProfiles.userId, ids.tenant));
    expect(profile!.name).toBe("Renamed Tenant");
    const detail = await as(ids.admin, (tx, context) => getMemberDetail(tx, context, ids.tenantMembership));
    expect(detail).toMatchObject({ displayName: "Renamed Tenant", phone: "2165550142" });

    expect(await errorOf(as(ids.pmOther, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.tenantMembership, phone: "2165550100", displayName: "X" })))).toBe("forbidden");
    expect(await errorOf(as(ids.coordinator, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.tenantMembership, phone: "2165550100" })))).toBe("forbidden");
    expect(await errorOf(as(ids.pm, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.techMembership, phone: "2165550100" })))).toBe("forbidden");
    expect(await errorOf(as(ids.pm, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.tenantMembership, phone: "2165550100", displayName: "   " })))).toBe("validation_failed");
    // Your own name changes on Account, not here.
    expect(await errorOf(as(ids.tenant, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.tenantMembership, phone: "2165550100", displayName: "Me" })))).toBe("forbidden");
    expect(await errorOf(as(ids.tenant, (tx, context) => saveMemberDetails(tx, context, { membershipId: ids.tenantMembership, phone: "2165550100" })))).toBe("none");

    const audit = await db.execute<{ details: Record<string, unknown> }>(sql`
      select details from audit.audit_logs where resource_id = ${ids.tenant}::uuid and action = 'user.name_changed'`);
    expect(audit.rows.length).toBe(1);
    expect(JSON.stringify(audit.rows)).not.toContain("Renamed");
  });

  it("keeps changes inside their workspace", async () => {
    const request = await as(ids.admin, (tx, context) => requestMemberEmailChange(tx, context, { membershipId: ids.techMembership, newEmail: address("isolated") }));
    if (!request.ok) throw new Error("request refused");
    const outsider = await createUser(db, "Email Outsider");
    const outsiderMembership = await addMember(db, ids.otherOrg, outsider);
    await assignRole(db, ids.otherOrg, outsiderMembership, "org_admin");
    const seen = await withScope({ userId: outsider, organizationId: ids.otherOrg }, (tx) => tx.select({ id: emailChanges.id }).from(emailChanges), db);
    expect(seen.map((row) => row.id)).not.toContain(request.changeId);
    const outsiderContext = await contextFor(outsider, ids.otherOrg);
    await expect(
      withScope({ userId: outsider, organizationId: ids.otherOrg }, (tx) => cancelEmailChange(tx, outsiderContext, request.changeId), db),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("limits how many links one person can ask for", async () => {
    const limited = await member("Email Limited", "technician");
    for (let index = 0; index < 5; index += 1) {
      const request = await as(limited.userId, (tx, context) => requestOwnEmailChange(tx, context, address(`try${index}`)));
      expect(request.ok).toBe(true);
    }
    expect(await errorOf(as(limited.userId, (tx, context) => requestOwnEmailChange(tx, context, address("again"))))).toBe("validation_failed");
  });

  it("sends the link to the new address only, from Dwello's own address", async () => {
    const message = emailChangeMessage({ origin: "https://app.example.test", token: "t".repeat(43), toName: "Pat" });
    expect(message.text).toContain(`https://app.example.test/confirm-email/${"t".repeat(43)}`);
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const fakeFetch = (async (url: string, init: { body: string }) => {
      sent.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      return new Response(JSON.stringify({ id: "x" }), { status: 200 });
    }) as unknown as typeof fetch;
    const ok = await sendEmailChangeLink({ apiKey: "re_test", from: "mail@example.test" }, { token: "t".repeat(43), to: "new@example.test", toName: "Pat" }, "https://app.example.test", fakeFetch);
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ to: ["Pat <new@example.test>"] });
    expect(sent[0]!.body).not.toHaveProperty("reply_to");
    const failing = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await sendEmailChangeLink({ apiKey: "re_test", from: "mail@example.test" }, { token: "t".repeat(43), to: "new@example.test", toName: null }, "https://x.test", failing)).toBe(false);
  });
});
