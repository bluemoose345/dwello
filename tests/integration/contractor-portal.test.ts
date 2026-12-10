import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import { can, holdsAnywhere, type AccessContext } from "@/server/authz/policy";
import { portalsFor } from "@/server/auth/workspace";
import { contactUsers, contractorContacts } from "@/modules/contractors/schema";
import { addContact, createContractor, retireContact } from "@/modules/contractors/service";
import { createInvitation, invitationOptions, listPendingInvitations } from "@/modules/identity/invitations";
import { listMembers } from "@/modules/identity/people";
import { InvitationError, redeemInvitation } from "@/modules/identity/invitation-acceptance";
import { hashInvitationToken } from "@/modules/identity/invitation-tokens";
import { createWorkOrder, getWorkOrder, listWorkOrders } from "@/modules/maintenance/work-orders";
import { scheduleAppointment } from "@/modules/maintenance/appointments";
import { getJob, listJobs } from "@/modules/maintenance/jobs";
import { listContractors } from "@/modules/contractors/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createParty, createProperty, createTestDatabase, createUnit, createUser, uniqueSuffix } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

describeDb("contractor portal (own company's jobs only)", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "otherOrg" | "admin" | "otherAdmin" | "prop" | "unit" | "acme" | "acmeContact" | "acmeSecond" | "rival" | "rivalContact" | "party", string>;

  async function contextFor(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return context;
  }

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await contextFor(userId, organizationId);
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  const email = (label: string) => `${label}.${uniqueSuffix()}@example.test`;

  /** Invites a contact as a contractor and accepts the link; returns the new login's user id. */
  async function contractorLogin(contactId: string, address = email("tech")) {
    const result = await as(ids.admin, (tx, context) => createInvitation(tx, context, { email: address, roleKey: "contractor", scope: "organization", contactId }));
    if (!result.ok) throw result.error;
    const redeemed = await redeemInvitation(hashInvitationToken(result.token)!, { provider: "test", subject: randomUUID(), email: address }, null, db);
    expect(redeemed.portal).toBe("contractor");
    return redeemed.userId;
  }

  const job = { category: "plumbing", title: "Fix Leak", description: "Replace the trap.", priority: "normal" };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Contractor Portal Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Portal Org")).id;
    ids.prop = await createProperty(db, ids.org, "Bridge Duplex");
    ids.unit = await createUnit(db, ids.org, ids.prop, "Up");
    ids.admin = await createUser(db, "Portal Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.otherAdmin = await createUser(db, "Other Portal Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
    ids.party = await createParty(db, ids.org, "Some Owner LLC");

    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Acme Plumbing", trades: ["plumbing"] }))).id;
    ids.acmeContact = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.acme, name: "Pat Plumber", role: "technician", email: "pat@acme.example" }))).id;
    ids.acmeSecond = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.acme, name: "Sam Second", role: "dispatch" }))).id;
    ids.rival = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Rival Drains", trades: ["plumbing"] }))).id;
    ids.rivalContact = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.rival, name: "Rae Rival", role: "technician" }))).id;
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("offers contractor contacts without a login, and checks the contact on every invitation", async () => {
    const options = await as(ids.admin, (tx, context) => invitationOptions(tx, context));
    expect(options.roles.map((role) => role.key)).toContain("contractor");
    expect(options.contacts).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: ids.acmeContact, name: "Pat Plumber", email: "pat@acme.example", contractorName: "Acme Plumbing" })]),
    );

    const invite = (input: Record<string, unknown>) => as(ids.admin, (tx, context) => createInvitation(tx, context, { email: email("x"), scope: "organization", ...input }));
    await expect(invite({ roleKey: "contractor" })).rejects.toMatchObject({ code: "validation_failed", message: "Select a contact." });
    await expect(invite({ roleKey: "contractor", contactId: ids.acmeContact, partyId: ids.party })).rejects.toMatchObject({ message: "Only landlords and tenants link to a record." });
    await expect(invite({ roleKey: "property_manager", contactId: ids.acmeContact })).rejects.toMatchObject({ message: "Only contractors link to a contact." });
    await expect(invite({ roleKey: "contractor", contactId: randomUUID() })).rejects.toMatchObject({ message: "Select a contact." });
    // Another workspace's admin can't use this workspace's contact.
    await expect(
      as(ids.otherAdmin, (tx, context) => createInvitation(tx, context, { email: email("y"), roleKey: "contractor", scope: "organization", contactId: ids.acmeContact }), ids.otherOrg),
    ).rejects.toMatchObject({ message: "Select a contact." });

    // Only administrators can give the contractor role.
    const pm = await createUser(db, "Portal PM");
    await assignRole(db, ids.org, await addMember(db, ids.org, pm), "property_manager");
    const pmContext = await contextFor(pm);
    expect(can(pmContext, "membership.invite")).toBe(false);
  });

  it("links the login to the contact on acceptance and opens only the contractor portal", async () => {
    const address = email("pat");
    const created = await as(ids.admin, (tx, context) => createInvitation(tx, context, { email: address, roleKey: "contractor", scope: "organization", contactId: ids.acmeContact }));
    if (!created.ok) throw created.error;
    const pending = await as(ids.admin, (tx, context) => listPendingInvitations(tx, context));
    expect(pending.find((row) => row.id === created.invitationId)).toMatchObject({ roleName: "Contractor", scopeLabel: "Acme Plumbing", partyName: "Pat Plumber" });
    // An open invitation takes the contact off the list.
    expect((await as(ids.admin, (tx, context) => invitationOptions(tx, context))).contacts.map((contact) => contact.id)).not.toContain(ids.acmeContact);

    const redeemed = await redeemInvitation(hashInvitationToken(created.token)!, { provider: "test", subject: randomUUID(), email: address }, null, db);
    const [link] = await db.select().from(contactUsers).where(eq(contactUsers.contactId, ids.acmeContact));
    expect(link).toMatchObject({ userId: redeemed.userId, organizationId: ids.org, linkedBy: ids.admin });

    const context = await contextFor(redeemed.userId);
    expect([...context.contractorIds]).toEqual([ids.acme]);
    expect(context.contractorContactId).toBe(ids.acmeContact);
    expect(portalsFor(context)).toEqual(["contractor"]);
    expect(holdsAnywhere(context, "work_order.view")).toBe(false);
    // Staff screens show them nothing.
    expect(await as(redeemed.userId, (tx, ctx) => listWorkOrders(tx, ctx, { view: "all" }))).toEqual([]);
    expect(await as(redeemed.userId, (tx, ctx) => listContractors(tx, ctx)).catch(() => [])).toEqual([]);

    const members = await as(ids.admin, (tx, ctx) => listMembers(tx, ctx));
    const member = members.find((row) => row.userId === redeemed.userId);
    expect(member?.access).toEqual([expect.objectContaining({ roleKey: "contractor", scopeLabel: "Acme Plumbing" })]);

    // One login per contact.
    await expect(
      as(ids.admin, (tx, ctx) => createInvitation(tx, ctx, { email: email("again"), roleKey: "contractor", scope: "organization", contactId: ids.acmeContact })),
    ).rejects.toMatchObject({ message: "That contact already has a login." });
  });

  it("refuses a second contact for the same login and a retired contact", async () => {
    const address = email("dual");
    const userId = await contractorLogin(ids.acmeSecond, address);
    const second = await as(ids.admin, (tx, context) => createInvitation(tx, context, { email: address, roleKey: "contractor", scope: "organization", contactId: ids.rivalContact }));
    // The login already has the contractor role, so the same access is refused before linking.
    expect(second.ok).toBe(false);
    expect(userId).toBeTruthy();

    const retired = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.rival, name: "Gone Soon", role: "technician" }))).id;
    const late = email("late");
    const result = await as(ids.admin, (tx, context) => createInvitation(tx, context, { email: late, roleKey: "contractor", scope: "organization", contactId: retired }));
    if (!result.ok) throw result.error;
    await as(ids.admin, (tx, context) => retireContact(tx, context, retired));
    await expect(redeemInvitation(hashInvitationToken(result.token)!, { provider: "test", subject: randomUUID(), email: late }, null, db)).rejects.toBeInstanceOf(InvitationError);
    await expect(redeemInvitation(hashInvitationToken(result.token)!, { provider: "test", subject: randomUUID(), email: late }, null, db)).rejects.toMatchObject({ code: "party_unavailable" });
  });

  it("shows the company's own jobs and visits, never drafts or another company's", async () => {
    const userId = (await db.select().from(contactUsers).where(eq(contactUsers.contactId, ids.acmeContact)))[0]!.userId;
    const mine = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, propertyId: ids.prop, unitId: ids.unit, contractorId: ids.acme, accessNotes: "Key in lockbox 1234." }));
    const draft = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, title: "Draft Job", propertyId: ids.prop }));
    const theirs = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, title: "Rival Job", propertyId: ids.prop, contractorId: ids.rival }));
    const visit = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: mine.id, date: day(4), startTime: "09:00", endTime: "11:00" }));

    const jobs = await as(userId, (tx, context) => listJobs(tx, context, "all"));
    expect(jobs.map((item) => item.id)).toEqual([mine.id]);
    expect(jobs[0]).toMatchObject({ reference: mine.reference, propertyName: "Bridge Duplex", unitNumber: "Up", status: "scheduled" });
    expect(jobs[0]!.nextVisitStartsAt).toBeInstanceOf(Date);

    const detail = await as(userId, (tx, context) => getJob(tx, context, mine.id));
    expect(detail).toMatchObject({ description: "Replace the trap.", accessNotes: "Key in lockbox 1234.", visits: [expect.objectContaining({ id: visit.id, status: "scheduled" })] });
    expect(detail!.address).toBe("1 Test St, Testville");
    expect(await as(userId, (tx, context) => getJob(tx, context, theirs.id))).toBeNull();
    expect(await as(userId, (tx, context) => getJob(tx, context, draft.id))).toBeNull();
    expect(await as(userId, (tx, context) => getJob(tx, context, "not-a-uuid"))).toBeNull();
    expect(await as(userId, (tx, context) => getWorkOrder(tx, context, mine.id))).toBeNull();

    // Staff with the same codes never reach jobs through the contractor screens.
    expect(await as(ids.admin, (tx, context) => listJobs(tx, context, "all"))).toEqual([]);
    expect(await as(ids.admin, (tx, context) => getJob(tx, context, mine.id))).toBeNull();

    // A retired contact loses access at once.
    await as(ids.admin, (tx, context) => retireContact(tx, context, ids.acmeContact));
    const after = await contextFor(userId);
    expect(after.contractorIds.size).toBe(0);
    expect(await as(userId, (tx, context) => listJobs(tx, context, "all"))).toEqual([]);
    await db.update(contractorContacts).set({ active: true }).where(eq(contractorContacts.id, ids.acmeContact));
  });
});
