import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { complianceItems, contractors } from "@/modules/contractors/schema";
import {
  addComplianceItem,
  addContact,
  complianceState,
  createContractor,
  getContractor,
  listContractors,
  normalizeCompanyName,
  retireComplianceItem,
  retireContact,
  updateContact,
  updateContractor,
  verifyComplianceItem,
} from "@/modules/contractors/service";
import { propertyOwnerships } from "@/modules/portfolio/schema";
import {
  TEST_DATABASE_URL,
  addMember,
  assignRole,
  createOrganization,
  createProperty,
  createTestDatabase,
  createUser,
  linkParty,
  pgErrorCode,
} from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describe("contractor helpers", () => {
  it("normalizes company names for duplicate checks", () => {
    expect(normalizeCompanyName("Acme Plumbing, LLC")).toBe(normalizeCompanyName("acme plumbing"));
    expect(normalizeCompanyName("A & B Electric Inc.")).toBe(normalizeCompanyName("A and B Electric"));
    expect(normalizeCompanyName("Acme Plumbing")).not.toBe(normalizeCompanyName("Acme Roofing"));
  });

  it("works out compliance state", () => {
    expect(complianceState({ expiresOn: "2026-01-01", verified: true }, "2026-02-01")).toBe("expired");
    expect(complianceState({ expiresOn: "2026-02-20", verified: true }, "2026-02-01")).toBe("expiring");
    expect(complianceState({ expiresOn: "2026-06-01", verified: true }, "2026-02-01")).toBe("verified");
    expect(complianceState({ expiresOn: null, verified: false }, "2026-02-01")).toBe("unverified");
  });
});

describeDb("contractor directory", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "otherOrg" | "admin" | "pm" | "assistant" | "landlord" | "tenantUser" | "otherAdmin" | "prop", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Contractor Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Contractor Org")).id;
    ids.prop = await createProperty(db, ids.org, "Gamma Flats");

    ids.admin = await createUser(db, "Ctr Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await createUser(db, "Ctr Manager");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.prop });
    ids.assistant = await createUser(db, "Ctr Assistant");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.assistant), "admin_assistant");
    ids.landlord = await createUser(db, "Ctr Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const party = await linkParty(db, ids.org, ids.landlord, "Ctr Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.prop, ownerPartyId: party, startsOn: "2020-01-01" });
    ids.tenantUser = await createUser(db, "Ctr Tenant");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.tenantUser), "tenant");
    ids.otherAdmin = await createUser(db, "Other Ctr Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
  });

  afterAll(async () => {
    await pool?.end();
  });

  const acme = { name: "Acme Plumbing LLC", trades: ["plumbing"], phone: "(216) 555-0101", email: "Dispatch@Acme.test", emergencyService: true };

  it("lets staff with contractor.manage add a contractor, and audits it", async () => {
    const created = await as(ids.pm, (tx, context) => createContractor(tx, context, acme));
    expect(created.reference).toMatch(/^CTR-\d{6}$/);
    const [row] = await db.select().from(contractors).where(eq(contractors.id, created.id));
    expect(row).toMatchObject({ email: "dispatch@acme.test", status: "active", emergencyService: true, trades: ["plumbing"] });
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, created.id), eq(auditLogs.action, "contractor.created")));
    expect(audit).toHaveLength(1);
  });

  it("keeps phone numbers as 10 digits", async () => {
    await expect(as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Short Phone Co", phone: "555-0101" }))).rejects.toMatchObject({ code: "validation_failed" });
    const created = await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Digits Co", phone: "+1 (330) 555-0199" }));
    const stored = await db.execute<{ phone: string }>(sql`select phone from contractors.contractors where id = ${created.id}::uuid`);
    expect(stored.rows[0]!.phone).toBe("3305550199");
  });

  it("flags likely duplicates by name, phone or email unless confirmed", async () => {
    await expect(as(ids.admin, (tx, context) => createContractor(tx, context, { name: "ACME Plumbing" }))).rejects.toMatchObject({
      code: "conflict",
      message: "Possible duplicate of Acme Plumbing LLC.",
    });
    await expect(as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Other Co", phone: "216.555.0101" }))).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Other Co", email: "dispatch@acme.test" }))).rejects.toMatchObject({
      code: "conflict",
    });
    const forced = await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "ACME Plumbing" }, { allowDuplicate: true }));
    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, forced.id), eq(auditLogs.action, "contractor.created")));
    expect((audit!.details as { possibleDuplicateOf?: string }).possibleDuplicateOf).toBeTruthy();
  });

  it("keeps the directory from owners, tenants and other organizations", async () => {
    for (const user of [ids.landlord, ids.tenantUser]) {
      await expect(as(user, (tx, context) => listContractors(tx, context))).rejects.toMatchObject({ code: "not_found" });
      await expect(as(user, (tx, context) => createContractor(tx, context, { name: "Sneaky" }))).rejects.toMatchObject({ code: "not_found" });
    }
    const ours = await as(ids.admin, (tx, context) => listContractors(tx, context));
    expect(ours.length).toBeGreaterThan(0);
    const theirs = await as(ids.otherAdmin, (tx, context) => listContractors(tx, context, { status: "all" }), ids.otherOrg);
    expect(theirs).toHaveLength(0);
    expect(await as(ids.otherAdmin, (tx, context) => getContractor(tx, context, ours[0]!.id), ids.otherOrg)).toBeNull();
  });

  it("lets view-only staff read but not edit", async () => {
    const list = await as(ids.assistant, (tx, context) => listContractors(tx, context));
    expect(list.length).toBeGreaterThan(0);
    const detail = await as(ids.assistant, (tx, context) => getContractor(tx, context, list[0]!.id));
    expect(detail!.canManage).toBe(false);
    await expect(as(ids.assistant, (tx, context) => createContractor(tx, context, { name: "Assistant Co" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      as(ids.assistant, (tx, context) => updateContractor(tx, context, list[0]!.id, { name: "Renamed" }, detail!.rowVersion)),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("searches and filters", async () => {
    await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Bright Spark Electric", trades: ["electrical"] }));
    const byTrade = await as(ids.admin, (tx, context) => listContractors(tx, context, { trade: "electrical" }));
    expect(byTrade.map((item) => item.name)).toEqual(["Bright Spark Electric"]);
    const byText = await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "spark" }));
    expect(byText.map((item) => item.name)).toEqual(["Bright Spark Electric"]);
    const wildcard = await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "%" }));
    expect(wildcard).toHaveLength(0);
  });

  it("edits with row versions and audits status changes", async () => {
    const [item] = await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "Bright Spark" }));
    const detail = (await as(ids.admin, (tx, context) => getContractor(tx, context, item!.id)))!;
    await as(ids.admin, (tx, context) =>
      updateContractor(tx, context, item!.id, { name: "Bright Spark Electric", trades: ["electrical"], status: "do_not_use" }, detail.rowVersion),
    );
    await expect(
      as(ids.admin, (tx, context) => updateContractor(tx, context, item!.id, { name: "Again", status: "active" }, detail.rowVersion)),
    ).rejects.toMatchObject({ code: "version_conflict" });
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, item!.id), eq(auditLogs.action, "contractor.status_changed")));
    expect(audit[0]!.details).toMatchObject({ from: "active", to: "do_not_use" });
    expect((await as(ids.admin, (tx, context) => listContractors(tx, context))).map((row) => row.name)).not.toContain("Bright Spark Electric");
    expect((await as(ids.admin, (tx, context) => listContractors(tx, context, { status: "do_not_use" }))).map((row) => row.name)).toContain(
      "Bright Spark Electric",
    );
  });

  it("manages contacts with a single primary", async () => {
    const [item] = await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "Acme Plumbing LLC" }));
    const first = await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: item!.id, name: "Dana Dispatch", role: "dispatch", isPrimary: true }));
    await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: item!.id, name: "Billy Billing", role: "billing", isPrimary: true }));
    let detail = (await as(ids.admin, (tx, context) => getContractor(tx, context, item!.id)))!;
    expect(detail.contacts.filter((contact) => contact.isPrimary).map((contact) => contact.name)).toEqual(["Billy Billing"]);
    await as(ids.admin, (tx, context) => retireContact(tx, context, first.id));
    detail = (await as(ids.admin, (tx, context) => getContractor(tx, context, item!.id)))!;
    expect(detail.contacts.map((contact) => contact.name)).toEqual(["Billy Billing"]);
    await expect(as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: item!.id, name: "X", role: "boss" }))).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("edits a contact's name, role, phone, email and primary flag", async () => {
    const [item] = await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "Acme Plumbing LLC" }));
    const added = await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: item!.id, name: "Erin Edit", role: "dispatch" }));
    const contractorId = await as(ids.admin, (tx, context) =>
      updateContact(tx, context, { contactId: added.id, name: "Erin Edited", role: "technician", phone: "(216) 555-0177", email: "Erin@Acme.test", isPrimary: true }),
    );
    expect(contractorId).toBe(item!.id);
    const detail = (await as(ids.admin, (tx, context) => getContractor(tx, context, item!.id)))!;
    expect(detail.contacts.find((contact) => contact.id === added.id)).toMatchObject({
      name: "Erin Edited",
      role: "technician",
      phone: "2165550177",
      email: "erin@acme.test",
      isPrimary: true,
    });
    expect(detail.contacts.filter((contact) => contact.isPrimary)).toHaveLength(1);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, item!.id), eq(auditLogs.action, "contractor.contact_updated")));
    expect(audit.at(-1)?.details).toMatchObject({ contactId: added.id, changed: ["name", "role", "phone", "email", "isPrimary"] });
    await expect(as(ids.admin, (tx, context) => updateContact(tx, context, { contactId: added.id, name: "Erin", role: "technician", phone: "555" }))).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(as(ids.assistant, (tx, context) => updateContact(tx, context, { contactId: added.id, name: "Nope", role: "technician" }))).rejects.toMatchObject({
      code: "forbidden",
    });
    await as(ids.admin, (tx, context) => retireContact(tx, context, added.id));
    await expect(as(ids.admin, (tx, context) => updateContact(tx, context, { contactId: added.id, name: "Gone", role: "technician" }))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("tracks compliance without storing tax identifiers", async () => {
    const [item] = await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "Acme Plumbing LLC" }));
    const insurance = await as(ids.admin, (tx, context) =>
      addComplianceItem(tx, context, { contractorId: item!.id, itemType: "insurance", identifier: "POL-1", issuer: "Mutual", expiresOn: "2020-01-01" }),
    );
    const w9 = await as(ids.admin, (tx, context) => addComplianceItem(tx, context, { contractorId: item!.id, itemType: "w9", identifier: "12-3456789", verified: true }));
    const [w9Row] = await db.select().from(complianceItems).where(eq(complianceItems.id, w9.id));
    expect(w9Row!.identifier).toBeNull();
    expect(
      await pgErrorCode(db.update(complianceItems).set({ identifier: "12-3456789" }).where(eq(complianceItems.id, w9.id))),
    ).toBe("23514");

    let detail = (await as(ids.admin, (tx, context) => getContractor(tx, context, item!.id)))!;
    expect(detail.compliance.find((entry) => entry.id === insurance.id)!.state).toBe("expired");
    expect(detail.expired).toBe(1);
    const listed = (await as(ids.admin, (tx, context) => listContractors(tx, context, { q: "Acme Plumbing LLC" })))[0]!;
    expect(listed.expired).toBe(1);

    await as(ids.admin, (tx, context) => verifyComplianceItem(tx, context, insurance.id));
    await as(ids.admin, (tx, context) => retireComplianceItem(tx, context, insurance.id));
    detail = (await as(ids.admin, (tx, context) => getContractor(tx, context, item!.id)))!;
    expect(detail.compliance.map((entry) => entry.itemType)).toEqual(["w9"]);
    await expect(
      as(ids.admin, (tx, context) => addComplianceItem(tx, context, { contractorId: item!.id, itemType: "license", expiresOn: "not a date" })),
    ).rejects.toMatchObject({ message: "Enter a valid expiry date." });
  });
});
