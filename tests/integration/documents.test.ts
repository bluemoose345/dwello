import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { setObjectStoreForTests } from "@/server/storage";
import { MemoryStore } from "@/tests/support/storage";
import { processDocument, type ProcessedDocument } from "@/server/storage/documents";
import { files } from "@/modules/documents/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createContractor } from "@/modules/contractors/service";
import { assignContractor, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { authorizeWork, saveLimits } from "@/modules/finance/approvals";
import { getInvoice, recordInvoice } from "@/modules/finance/invoices";
import { createAsset } from "@/modules/assets/service";
import { createTemplate, scheduleInspection } from "@/modules/inspections/service";
import {
  addDocumentVersion,
  createDocument,
  documentFileAccess,
  documentLocations,
  getDocument,
  listDocuments,
  moveDocument,
  setDocumentArchived,
  setDocumentSharing,
  type DocumentViewer,
} from "@/modules/documents/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${text}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");

describeDb("documents", () => {
  let db: Database;
  let pool: Pool;
  let lease: ProcessedDocument;
  let revised: ProcessedDocument;
  const store = new MemoryStore();
  const ids = {} as Record<
    "org" | "otherOrg" | "admin" | "otherAdmin" | "pm" | "otherPm" | "auditor" | "tech" | "landlord" | "otherLandlord" | "tenant" | "neighbour" | "propA" | "propB" | "unitA1" | "unitA2" | "acme",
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

  async function tenantOf(unitId: string, name: string, startsOn = "2024-01-01") {
    const userId = await member(name, "tenant");
    const party = await linkParty(db, ids.org, userId, name);
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId, startsOn, status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    setObjectStoreForTests(store);
    lease = await processDocument(pdf("lease"), "Lease 2026.pdf");
    revised = await processDocument(pdf("lease revised"), "Lease 2026 v2.pdf");
    ids.org = (await createOrganization(db, "Document Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Document Org")).id;
    ids.propA = await createProperty(db, ids.org, "Hotel Heights");
    ids.propB = await createProperty(db, ids.org, "India Inlet");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.admin = await member("Document Admin", "org_admin");
    ids.pm = await member("Document Manager", "property_manager", { propertyId: ids.propA });
    ids.otherPm = await member("Other Document Manager", "property_manager", { propertyId: ids.propB });
    ids.auditor = await member("Document Auditor", "auditor");
    ids.tech = await member("Document Technician", "technician");
    ids.landlord = await member("Document Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Document Landlord"), startsOn: "2020-01-01" });
    ids.otherLandlord = await member("Other Document Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propB, ownerPartyId: await linkParty(db, ids.org, ids.otherLandlord, "Other Document Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await tenantOf(ids.unitA1, "Document Tenant");
    ids.neighbour = await tenantOf(ids.unitA2, "Document Neighbour");
    ids.otherAdmin = await member("Other Document Admin", "org_admin", undefined, ids.otherOrg);
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Hotel Plumbing" }))).id;
  });

  afterAll(async () => {
    setObjectStoreForTests(null);
    await pool?.end();
  });

  const create = (values: Record<string, unknown>, file: ProcessedDocument | null = lease, userId = ids.admin) =>
    as(userId, (tx, context) => createDocument(tx, context, { title: "", category: "other", shareWithOwners: false, shareWithTenants: false, ...values }, file));
  const list = (userId: string, viewer: DocumentViewer, options: Record<string, unknown> = {}) => as(userId, (tx, context) => listDocuments(tx, context, { viewer, ...options }));
  const titles = async (userId: string, viewer: DocumentViewer, options: Record<string, unknown> = {}) => (await list(userId, viewer, options)).map((item) => item.title);
  const fileFor = (userId: string, fileId: string, organizationId = ids.org) => as(userId, (tx, context) => documentFileAccess(tx, context, fileId), organizationId);
  const detail = (id: string, userId = ids.admin) => as(userId, (tx, context) => getDocument(tx, context, id));

  it("files a document privately and shows it to staff on that property only", async () => {
    const { id } = await create({ title: "Boiler Warranty", category: "warranty", location: `p:${ids.propA}` });
    const document = (await detail(id))!;
    expect(document).toMatchObject({ title: "Boiler Warranty", category: "warranty", propertyId: ids.propA, unitId: null, currentVersion: 1, canManage: true });
    const [row] = await db.select().from(files).where(eq(files.id, document.fileId));
    expect(row).toMatchObject({ kind: "document", contentType: "application/pdf", sha256: lease.sha256, originalName: "Lease 2026.pdf", uploadedBy: ids.admin });
    expect(row!.storageKey).toBe(`${ids.org}/${document.fileId}/file.pdf`);
    expect(store.objects.get(row!.storageKey)?.equals(lease.bytes)).toBe(true);

    expect(await titles(ids.pm, "staff")).toContain("Boiler Warranty");
    expect(await titles(ids.auditor, "staff")).toContain("Boiler Warranty");
    expect(await titles(ids.otherPm, "staff")).not.toContain("Boiler Warranty");
    expect(await titles(ids.tech, "staff")).not.toContain("Boiler Warranty");
    expect(await detail(id, ids.otherPm)).toBeNull();
    expect((await fileFor(ids.pm, document.fileId))?.storageKey).toBe(row!.storageKey);
    expect(await fileFor(ids.otherPm, document.fileId)).toBeNull();
    expect(await fileFor(ids.landlord, document.fileId)).toBeNull();
    expect(await fileFor(ids.tenant, document.fileId)).toBeNull();
    await expect(fileFor(ids.otherAdmin, document.fileId, ids.otherOrg)).resolves.toBeNull();
    expect((await detail(id, ids.auditor))?.canManage).toBe(false);
  });

  it("takes the title from the file name and refuses property-scoped staff elsewhere", async () => {
    const { id } = await create({ location: `u:${ids.unitA1}` }, revised, ids.pm);
    expect((await detail(id))!).toMatchObject({ title: "Lease 2026 v2", propertyId: ids.propA, unitId: ids.unitA1 });
    await expect(create({ location: `p:${ids.propA}` }, lease, ids.otherPm)).rejects.toMatchObject({ code: "not_found" });
    await expect(create({ location: `p:${ids.propA}` }, lease, ids.auditor)).rejects.toMatchObject({ code: "forbidden" });
    await expect(create({ location: `p:${ids.propA}` }, null)).rejects.toMatchObject({ code: "validation_failed" });
    await expect(create({ location: "p:not-a-uuid" })).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("keeps organization-wide documents to organization-wide staff", async () => {
    await create({ title: "Company Policy", location: "" });
    expect(await titles(ids.admin, "staff")).toContain("Company Policy");
    expect(await titles(ids.auditor, "staff")).toContain("Company Policy");
    expect(await titles(ids.pm, "staff")).not.toContain("Company Policy");
    await expect(create({ title: "Mine", location: "" }, lease, ids.pm)).rejects.toMatchObject({ code: "not_found" });
    await expect(create({ title: "Shared", location: "", shareWithOwners: true })).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("shares with the owners and the household only when granted, and only the current version", async () => {
    const { id } = await create({ title: "Unit 1 Lease", category: "lease", location: `u:${ids.unitA1}`, shareWithTenants: true });
    const first = (await detail(id))!;
    expect(first.sharedWithTenants).toBe(true);
    expect(await titles(ids.tenant, "tenants")).toEqual(["Unit 1 Lease"]);
    expect(await titles(ids.neighbour, "tenants")).toEqual([]);
    expect(await titles(ids.landlord, "owners")).not.toContain("Unit 1 Lease");
    expect(await fileFor(ids.tenant, first.fileId)).not.toBeNull();
    expect(await fileFor(ids.neighbour, first.fileId)).toBeNull();
    expect(await fileFor(ids.landlord, first.fileId)).toBeNull();

    await as(ids.pm, (tx, context) => setDocumentSharing(tx, context, { documentId: id, audience: "owners", shared: true }));
    expect(await titles(ids.landlord, "owners")).toContain("Unit 1 Lease");
    expect(await titles(ids.otherLandlord, "owners")).not.toContain("Unit 1 Lease");
    expect(await titles(ids.landlord, "owners", { propertyId: ids.propA })).toContain("Unit 1 Lease");

    await as(ids.pm, (tx, context) => addDocumentVersion(tx, context, { documentId: id, rowVersion: first.rowVersion, note: "Signed copy" }, revised));
    const second = (await detail(id))!;
    expect(second.currentVersion).toBe(2);
    expect(second.versions.map((version) => [version.number, version.note])).toEqual([
      [2, "Signed copy"],
      [1, null],
    ]);
    expect(await fileFor(ids.tenant, second.fileId)).not.toBeNull();
    expect(await fileFor(ids.tenant, first.fileId)).toBeNull();
    expect(await fileFor(ids.landlord, first.fileId)).toBeNull();
    expect(await fileFor(ids.pm, first.fileId)).not.toBeNull();
    await expect(as(ids.pm, (tx, context) => addDocumentVersion(tx, context, { documentId: id, rowVersion: first.rowVersion, note: "" }, revised))).rejects.toMatchObject({
      code: "version_conflict",
    });

    await as(ids.pm, (tx, context) => setDocumentSharing(tx, context, { documentId: id, audience: "tenants", shared: false }));
    expect(await titles(ids.tenant, "tenants")).toEqual([]);
    expect(await fileFor(ids.tenant, second.fileId)).toBeNull();

    await as(ids.pm, (tx, context) => setDocumentArchived(tx, context, { documentId: id, rowVersion: second.rowVersion, archived: true }));
    expect(await titles(ids.landlord, "owners")).not.toContain("Unit 1 Lease");
    expect(await titles(ids.pm, "staff")).not.toContain("Unit 1 Lease");
    expect(await titles(ids.pm, "staff", { archived: true })).toContain("Unit 1 Lease");
    await expect(as(ids.landlord, (tx, context) => setDocumentSharing(tx, context, { documentId: id, audience: "owners", shared: false }))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("ties a tenant grant to the household, so the next household never sees it", async () => {
    const unit = await createUnit(db, ids.org, ids.propA, "3");
    const before = await tenantOf(unit, "Earlier Tenant");
    const { id } = await create({ title: "Earlier Lease", category: "lease", location: `u:${unit}`, shareWithTenants: true });
    expect(await titles(before, "tenants")).toEqual(["Earlier Lease"]);
    await db.execute(sql`update portfolio.occupancies set status = 'ended', ends_on = '2024-06-01' where unit_id = ${unit}::uuid`);
    const after = await tenantOf(unit, "Later Tenant", "2024-06-01");
    expect(await titles(after, "tenants")).toEqual([]);
    expect(await titles(before, "tenants")).toEqual([]);
    expect((await detail(id))!.sharedWithTenants).toBe(true);
    await expect(create({ title: "No Unit", location: `p:${ids.propA}`, shareWithTenants: true })).rejects.toMatchObject({ code: "validation_failed" });
    const empty = await createUnit(db, ids.org, ids.propA, "4");
    await expect(create({ title: "Vacant", location: `u:${empty}`, shareWithTenants: true })).rejects.toMatchObject({ code: "validation_failed", message: "This unit has no tenant." });
  });

  it("files documents against work orders, invoices and contractors, and counts an invoice copy", async () => {
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.propA, delegatedLimit: "10000", emergencyLimit: "", quotesRequired: 1, rowVersion: null }));
    const workOrder = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Fix Leak", description: "Fix it.", priority: "normal", propertyId: ids.propA, unitId: ids.unitA1 }),
    );
    const job = async () => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrder.id)))!;
    await as(ids.admin, async (tx, context) => authorizeWork(tx, context, { workOrderId: workOrder.id, rowVersion: (await job()).rowVersion, amount: "500" }));
    await as(ids.admin, async (tx, context) => assignContractor(tx, context, { workOrderId: workOrder.id, contractorId: ids.acme, rowVersion: (await job()).rowVersion }));

    const { id } = await create({ title: "Plumber Report", target: { kind: "work_order", id: workOrder.id }, location: `p:${ids.propB}`, shareWithOwners: true }, lease, ids.pm);
    expect((await detail(id))!).toMatchObject({ propertyId: ids.propA, unitId: ids.unitA1, links: [{ kind: "work_order", id: workOrder.id }] });
    expect(await titles(ids.pm, "staff", { target: { kind: "work_order", id: workOrder.id } })).toEqual(["Plumber Report"]);
    expect(await titles(ids.landlord, "owners", { target: { kind: "work_order", id: workOrder.id } })).toEqual(["Plumber Report"]);
    await expect(create({ target: { kind: "work_order", id: workOrder.id } }, lease, ids.otherPm)).rejects.toMatchObject({ code: "not_found" });

    const invoice = await as(ids.admin, (tx, context) =>
      recordInvoice(tx, context, { workOrderId: workOrder.id, externalReference: "H-1", invoiceDate: "2026-01-15", lines: [{ kind: "labour", description: "Work.", quantity: "1", unitPrice: "200" }] }),
    );
    const attached = async () => (await as(ids.admin, (tx, context) => getInvoice(tx, context, invoice.id)))!.checks!.find((check) => check.key === "attachment")!.passed;
    expect(await attached()).toBe(false);
    const copy = await create({ title: "Invoice H-1", category: "invoice", target: { kind: "invoice", id: invoice.id } }, revised, ids.pm);
    expect(await attached()).toBe(true);
    await as(ids.pm, async (tx, context) => setDocumentArchived(tx, context, { documentId: copy.id, rowVersion: (await detail(copy.id))!.rowVersion, archived: true }));
    expect(await attached()).toBe(false);

    await expect(create({ title: "Certificate", target: { kind: "contractor", id: ids.acme } }, lease, ids.pm)).rejects.toMatchObject({ code: "not_found" });
    const certificate = await create({ title: "Certificate", category: "insurance", target: { kind: "contractor", id: ids.acme } });
    expect((await detail(certificate.id))!).toMatchObject({ propertyId: null, links: [{ kind: "contractor", id: ids.acme, label: "Hotel Plumbing" }] });
    expect(await titles(ids.pm, "staff", { target: { kind: "contractor", id: ids.acme } })).toEqual([]);
  });

  it("files manuals against assets and reports against inspections", async () => {
    const asset = await as(ids.admin, (tx, context) =>
      createAsset(tx, context, { category: "hvac", name: "Boiler", location: `u:${ids.unitA1}`, condition: "good", status: "in_service", installedOn: "2019-01-01" }),
    );
    const manual = await create({ title: "Boiler Manual", category: "manual", target: { kind: "asset", id: asset.id }, shareWithOwners: true }, lease, ids.pm);
    expect((await detail(manual.id))!).toMatchObject({ propertyId: ids.propA, unitId: ids.unitA1, category: "manual", links: [{ kind: "asset", id: asset.id }] });
    expect(await titles(ids.pm, "staff", { target: { kind: "asset", id: asset.id } })).toEqual(["Boiler Manual"]);
    expect(await titles(ids.landlord, "owners", { target: { kind: "asset", id: asset.id } })).toEqual(["Boiler Manual"]);
    expect(await titles(ids.tenant, "tenants", { target: { kind: "asset", id: asset.id } })).toEqual([]);
    await expect(create({ target: { kind: "asset", id: asset.id } }, lease, ids.otherPm)).rejects.toMatchObject({ code: "not_found" });

    const template = await as(ids.admin, (tx, context) => createTemplate(tx, context, { name: "Move In", inspectionType: "move_in", checklist: "Kitchen:\nSink" }));
    const inspection = await as(ids.admin, (tx, context) => scheduleInspection(tx, context, { templateId: template.id, location: `u:${ids.unitA1}`, scheduledOn: "2026-01-05" }));
    const report = await create({ title: "Signed Report", category: "inspection", target: { kind: "inspection", id: inspection.id }, shareWithTenants: true }, lease, ids.pm);
    expect((await detail(report.id))!).toMatchObject({ unitId: ids.unitA1, links: [{ kind: "inspection", id: inspection.id, label: inspection.reference }] });
    expect(await titles(ids.tenant, "tenants", { target: { kind: "inspection", id: inspection.id } })).toEqual(["Signed Report"]);
    expect(await titles(ids.neighbour, "tenants", { target: { kind: "inspection", id: inspection.id } })).toEqual([]);
    expect(await titles(ids.landlord, "owners", { target: { kind: "inspection", id: inspection.id } })).toEqual([]);
    await expect(create({ target: { kind: "inspection", id: inspection.id } }, lease, ids.otherPm)).rejects.toMatchObject({ code: "not_found" });
  });

  it("names the household on the upload choices and on the document", async () => {
    const locations = await as(ids.admin, (tx, context) => documentLocations(tx, context));
    expect(locations.find((option) => option.value === `u:${ids.unitA1}`)?.household).toBe("Document Tenant");
    expect(locations.find((option) => option.value === `u:${ids.unitA2}`)?.household).toBe("Document Neighbour");
    expect(locations.find((option) => option.value === `p:${ids.propA}`)?.household).toBeUndefined();

    const { id } = await create({ title: "Named Lease", category: "lease", location: `u:${ids.unitA1}` });
    expect((await detail(id))!).toMatchObject({ household: "Document Tenant", canShareWithTenants: true, sharedWithTenants: false, canMove: true });
    const onProperty = await create({ title: "Named Property Doc", location: `p:${ids.propA}` });
    expect((await detail(onProperty.id))!).toMatchObject({ household: null, canShareWithTenants: false });
  });

  it("moves a document without carrying its sharing to the new unit or property", async () => {
    const { id } = await create({ title: "Misfiled Lease", category: "lease", location: `u:${ids.unitA1}`, shareWithTenants: true, shareWithOwners: true });
    expect(await titles(ids.tenant, "tenants")).toContain("Misfiled Lease");
    const move = async (location: string, userId = ids.pm) =>
      as(userId, async (tx, context) => moveDocument(tx, context, { documentId: id, rowVersion: (await getDocument(tx, context, id))?.rowVersion ?? 1, location }));

    await expect(move(`u:${ids.unitA2}`, ids.otherPm)).rejects.toMatchObject({ code: "not_found" });
    await expect(move(`u:${ids.unitA2}`, ids.auditor)).rejects.toMatchObject({ code: "forbidden" });
    await expect(move("p:not-a-uuid")).rejects.toMatchObject({ code: "validation_failed" });

    await move(`u:${ids.unitA2}`);
    let moved = (await detail(id))!;
    expect(moved).toMatchObject({ unitId: ids.unitA2, sharedWithTenants: false, sharedWithOwners: true, household: "Document Neighbour" });
    expect(await titles(ids.tenant, "tenants")).not.toContain("Misfiled Lease");
    expect(await titles(ids.neighbour, "tenants")).not.toContain("Misfiled Lease");
    expect(await fileFor(ids.tenant, moved.fileId)).toBeNull();
    expect(await titles(ids.landlord, "owners")).toContain("Misfiled Lease");

    await as(ids.pm, (tx, context) => setDocumentSharing(tx, context, { documentId: id, audience: "tenants", shared: true }));
    expect(await titles(ids.neighbour, "tenants")).toContain("Misfiled Lease");
    expect(await titles(ids.tenant, "tenants")).not.toContain("Misfiled Lease");

    await move(`p:${ids.propB}`, ids.admin);
    moved = (await detail(id))!;
    expect(moved).toMatchObject({ propertyId: ids.propB, unitId: null, sharedWithTenants: false, sharedWithOwners: false });
    expect(await titles(ids.neighbour, "tenants")).not.toContain("Misfiled Lease");
    expect(await titles(ids.landlord, "owners")).not.toContain("Misfiled Lease");
    expect(await titles(ids.otherLandlord, "owners")).not.toContain("Misfiled Lease");
    await expect(move(`u:${ids.unitA1}`)).rejects.toMatchObject({ code: "not_found" });

    const workOrderDoc = (await list(ids.admin, "staff")).find((item) => item.title === "Plumber Report")!;
    expect((await detail(workOrderDoc.id))!.canMove).toBe(false);
    await expect(
      as(ids.admin, (tx, context) => moveDocument(tx, context, { documentId: workOrderDoc.id, rowVersion: 1, location: `u:${ids.unitA2}` })),
    ).rejects.toMatchObject({ code: expect.stringMatching(/conflict/) });
  });

  it("refuses a tenant grant for another unit's household and a move under an active grant, even without the app", async () => {
    const { id } = await create({ title: "Unit 2 Notice", location: `u:${ids.unitA2}` });
    const [tenantHome] = await db.select({ id: occupancies.id }).from(occupancies).where(eq(occupancies.unitId, ids.unitA1));
    await expect(
      db.execute(sql`insert into documents.document_access_grants (organization_id, document_id, audience, occupancy_id) values (${ids.org}::uuid, ${id}::uuid, 'tenants', ${tenantHome!.id}::uuid)`),
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    await as(ids.pm, (tx, context) => setDocumentSharing(tx, context, { documentId: id, audience: "tenants", shared: true }));
    await expect(db.execute(sql`update documents.documents set unit_id = ${ids.unitA1}::uuid where id = ${id}::uuid`)).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  it("lets a landlord or tenant read only document rows shared with them, even with a raw query", async () => {
    const raw = (userId: string) => as(userId, async (tx) => (await tx.execute<{ title: string }>(sql`select d.title from documents.documents d`)).rows.map((row) => row.title));
    const rawVersions = (userId: string) => as(userId, async (tx) => (await tx.execute<{ n: number }>(sql`select count(*)::int as n from documents.document_versions`)).rows[0]!.n);
    const rawGrants = (userId: string) => as(userId, async (tx) => (await tx.execute<{ n: number }>(sql`select count(*)::int as n from documents.document_access_grants`)).rows[0]!.n);
    const mine = await create({ title: "Tenant Only Lease", category: "lease", location: `u:${ids.unitA1}`, shareWithTenants: true });

    const everything = await raw(ids.admin);
    expect(everything).toEqual(expect.arrayContaining(["Tenant Only Lease", "Unit 2 Notice", "Company Policy", "Boiler Warranty"]));
    expect((await raw(ids.pm)).length).toBe(everything.length);

    const tenantRows = await raw(ids.tenant);
    expect(tenantRows).toContain("Tenant Only Lease");
    expect(tenantRows).not.toContain("Unit 2 Notice");
    expect(tenantRows).not.toContain("Boiler Warranty");
    expect(tenantRows).not.toContain("Company Policy");
    expect(await raw(ids.neighbour)).not.toContain("Tenant Only Lease");
    expect(await rawVersions(ids.tenant)).toBe(tenantRows.length);
    expect(await rawGrants(ids.neighbour)).toBeLessThan(await rawGrants(ids.admin));

    const landlordRows = await raw(ids.landlord);
    expect(landlordRows).not.toContain("Tenant Only Lease");
    expect(landlordRows).not.toContain("Company Policy");
    expect(landlordRows).toContain("Boiler Manual");
    expect(await raw(ids.otherLandlord)).not.toContain("Boiler Manual");

    expect((await detail(mine.id))!.household).toBe("Document Tenant");
  });

  it("shares an inspection report with the household it was for, never the next one", async () => {
    const unit = await createUnit(db, ids.org, ids.propA, "5");
    const leaving = await tenantOf(unit, "Leaving Tenant");
    const template = await as(ids.admin, (tx, context) => createTemplate(tx, context, { name: "Move Out", inspectionType: "move_out", checklist: "Kitchen:\nSink" }));
    const inspection = await as(ids.admin, (tx, context) => scheduleInspection(tx, context, { templateId: template.id, location: `u:${unit}`, scheduledOn: "2026-01-05" }));
    await db.execute(sql`update portfolio.occupancies set status = 'ended', ends_on = '2024-06-01' where unit_id = ${unit}::uuid`);
    const arriving = await tenantOf(unit, "Arriving Tenant", "2024-06-01");

    const report = await create({ title: "Move Out Report", category: "inspection", target: { kind: "inspection", id: inspection.id }, shareWithTenants: true }, lease, ids.pm);
    expect((await detail(report.id))!).toMatchObject({ sharedWithTenants: true, household: "Leaving Tenant" });
    expect(await titles(arriving, "tenants")).not.toContain("Move Out Report");
    expect(await titles(leaving, "tenants")).not.toContain("Move Out Report");
  });

  it("keeps versions and links insert-only and never lets the app role delete", async () => {
    const client = await pool.connect();
    try {
      const privileges = await client.query<{ table_name: string; privilege_type: string }>(`
        select table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'dwello_app' and table_schema = 'documents'`);
      const granted = new Set(privileges.rows.map((row) => `${row.table_name}:${row.privilege_type}`));
      for (const table of ["documents", "document_versions", "document_links", "document_access_grants"]) {
        expect(granted.has(`${table}:SELECT`)).toBe(true);
        expect(granted.has(`${table}:INSERT`)).toBe(true);
        expect(granted.has(`${table}:DELETE`)).toBe(false);
      }
      expect(granted.has("document_versions:UPDATE")).toBe(false);
      expect(granted.has("document_links:UPDATE")).toBe(false);
    } finally {
      client.release();
    }
  });
});
