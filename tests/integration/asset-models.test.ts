import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { setObjectStoreForTests } from "@/server/storage";
import { MemoryStore } from "@/tests/support/storage";
import { processDocument } from "@/server/storage/documents";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createAsset, getAsset, retireAsset } from "@/modules/assets/service";
import { canManageModels, canViewModels, createModel, getModel, listModels, modelForAsset, updateModel } from "@/modules/assets/models";
import { createDocument, getDocument, listDocuments } from "@/modules/documents/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty, pgErrorCode } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${text}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");

describeDb("shared asset models", () => {
  let db: Database;
  let pool: Pool;
  const store = new MemoryStore();
  const ids = {} as Record<"org" | "other" | "admin" | "pm" | "tech" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "model", string>;

  async function context(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!found) throw new Error("expected access context");
    return found;
  }

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>, organizationId = ids.org): Promise<T> {
    const ctx = await context(userId, organizationId);
    return withScope({ userId, organizationId }, (tx) => run(tx, ctx), db);
  }

  async function failure(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
    return "no error";
  }

  async function member(name: string, role: string, scope?: { propertyId: string }, organizationId = ids.org) {
    const userId = await createUser(db, name);
    await assignRole(db, organizationId, await addMember(db, organizationId, userId), role, scope);
    return userId;
  }

  const furnace = { category: "hvac", manufacturer: "Carrier", model: "59SC5", expectedLifeYears: "18", replacementCost: "5200", specifications: "80,000 BTU. 16x25x1 filter." };
  const asset = (location: string, fields: Record<string, string> = {}) => ({
    location,
    category: "hvac",
    name: "Furnace",
    manufacturer: " carrier ",
    model: "59sc5",
    installedOn: "2015-05-01",
    condition: "good",
    status: "in_service",
    ...fields,
  });

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    setObjectStoreForTests(store);
    ids.org = (await createOrganization(db, "Model Org")).id;
    ids.other = (await createOrganization(db, "Other Model Org")).id;
    ids.propA = await createProperty(db, ids.org, "Juliet House");
    ids.propB = await createProperty(db, ids.org, "Kilo House");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Model Admin", "org_admin");
    ids.pm = await member("Model Manager", "property_manager", { propertyId: ids.propA });
    ids.tech = await member("Model Tech", "technician");
    ids.landlord = await member("Model Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Model Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await member("Model Tenant", "tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: await linkParty(db, ids.org, ids.tenant, "Model Tenant"), memberType: "primary_tenant" });
  });

  afterAll(async () => {
    setObjectStoreForTests(null);
    await pool?.end();
  });

  it("lets staff see models and only organization-wide asset managers change them", async () => {
    expect(canViewModels(await context(ids.admin))).toBe(true);
    expect(canViewModels(await context(ids.pm))).toBe(true);
    expect(canViewModels(await context(ids.tech))).toBe(true);
    expect(canViewModels(await context(ids.landlord))).toBe(false);
    expect(canViewModels(await context(ids.tenant))).toBe(false);
    expect(canManageModels(await context(ids.admin))).toBe(true);
    expect(canManageModels(await context(ids.pm))).toBe(false);
    expect(canManageModels(await context(ids.tech))).toBe(false);
  });

  it("adds models once, case and spacing ignored", async () => {
    expect(await failure(as(ids.pm, (tx, ctx) => createModel(tx, ctx, furnace)))).toBe("forbidden");
    expect(await failure(as(ids.landlord, (tx, ctx) => createModel(tx, ctx, furnace)))).toBe("forbidden");
    expect(await failure(as(ids.admin, (tx, ctx) => createModel(tx, ctx, { ...furnace, manufacturer: " " })))).toBe("validation_failed");
    expect(await failure(as(ids.admin, (tx, ctx) => createModel(tx, ctx, { ...furnace, expectedLifeYears: "0" })))).toBe("validation_failed");
    expect(await failure(as(ids.admin, (tx, ctx) => createModel(tx, ctx, { ...furnace, replacementCost: "lots" })))).toBe("validation_failed");
    expect(await failure(as(ids.admin, (tx, ctx) => createModel(tx, ctx, { ...furnace, category: "boats" })))).toBe("validation_failed");
    ids.model = (await as(ids.admin, (tx, ctx) => createModel(tx, ctx, furnace))).id;
    expect(await failure(as(ids.admin, (tx, ctx) => createModel(tx, ctx, { ...furnace, manufacturer: "CARRIER ", model: " 59sc5" })))).toBe("validation_failed");
    const model = await as(ids.admin, (tx, ctx) => getModel(tx, ctx, ids.model));
    expect(model).toMatchObject({ manufacturer: "Carrier", model: "59SC5", expectedLifeYears: 18, replacementCost: 520000, specifications: furnace.specifications, canManage: true });
    expect(await as(ids.landlord, (tx, ctx) => getModel(tx, ctx, ids.model))).toBeNull();
    expect(await as(ids.tenant, (tx, ctx) => getModel(tx, ctx, ids.model))).toBeNull();
    expect(await as(ids.landlord, (tx, ctx) => listModels(tx, ctx))).toEqual([]);
  });

  it("fills a new asset's blank life and replacement cost from its model and lists assets in scope", async () => {
    const atA = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, asset(`u:${ids.unitA1}`)));
    const own = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, asset(`p:${ids.propA}`, { name: "Spare Furnace", expectedLifeYears: "12", replacementCost: "4000" })));
    const atB = await as(ids.admin, (tx, ctx) => createAsset(tx, ctx, asset(`p:${ids.propB}`)));
    expect(await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", atA.id))).toMatchObject({ expectedLifeYears: 18, replacementCost: 520000, replacementYear: 2033 });
    expect(await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", own.id))).toMatchObject({ expectedLifeYears: 12, replacementCost: 400000 });

    const count = async (userId: string) => (await as(userId, (tx, ctx) => listModels(tx, ctx))).find((item) => item.id === ids.model)?.assetCount;
    expect(await count(ids.admin)).toBe(3);
    expect(await count(ids.pm)).toBe(2);
    const seen = await as(ids.pm, (tx, ctx) => getModel(tx, ctx, ids.model));
    expect(seen?.assets.map((item) => item.id).sort()).toEqual([atA.id, own.id].sort());
    expect(seen?.canManage).toBe(false);

    const detail = await as(ids.admin, (tx, ctx) => getAsset(tx, ctx, "manager", atB.id));
    await as(ids.admin, (tx, ctx) => retireAsset(tx, ctx, { assetId: atB.id, rowVersion: detail!.rowVersion, retiredOn: "2026-01-01", note: "Gone." }));
    expect(await count(ids.admin)).toBe(2);

    expect(await as(ids.pm, (tx, ctx) => modelForAsset(tx, ctx, { manufacturer: "CARRIER", model: "59SC5 " }))).toMatchObject({ id: ids.model, label: "Carrier 59SC5" });
    expect(await as(ids.pm, (tx, ctx) => modelForAsset(tx, ctx, { manufacturer: "Carrier", model: null }))).toBeNull();
    expect(await as(ids.landlord, (tx, ctx) => modelForAsset(tx, ctx, { manufacturer: "Carrier", model: "59SC5" }))).toBeNull();
  });

  it("edits models with version checks", async () => {
    const other = await as(ids.admin, (tx, ctx) => createModel(tx, ctx, { ...furnace, manufacturer: "Rheem", model: "XE50" }));
    const current = (await as(ids.admin, (tx, ctx) => getModel(tx, ctx, other.id)))!;
    expect(await failure(as(ids.pm, (tx, ctx) => updateModel(tx, ctx, other.id, furnace, current.rowVersion)))).toBe("forbidden");
    expect(await failure(as(ids.landlord, (tx, ctx) => updateModel(tx, ctx, other.id, furnace, current.rowVersion)))).toBe("not_found");
    expect(await failure(as(ids.admin, (tx, ctx) => updateModel(tx, ctx, other.id, furnace, current.rowVersion)))).toBe("validation_failed");
    expect(await failure(as(ids.admin, (tx, ctx) => updateModel(tx, ctx, other.id, { ...furnace, model: "XE50" }, current.rowVersion + 1)))).toBe("version_conflict");
    await as(ids.admin, (tx, ctx) => updateModel(tx, ctx, other.id, { ...furnace, category: "plumbing", manufacturer: "Rheem", model: "XE50", expectedLifeYears: "12", replacementCost: "" }, current.rowVersion));
    expect(await as(ids.admin, (tx, ctx) => getModel(tx, ctx, other.id))).toMatchObject({ category: "plumbing", expectedLifeYears: 12, replacementCost: null, rowVersion: current.rowVersion + 1 });
  });

  it("files manuals against a model for organization-wide staff", async () => {
    const manual = await processDocument(pdf("manual"), "59SC5 Manual.pdf");
    const create = (userId: string, id = ids.model) =>
      as(userId, (tx, ctx) => createDocument(tx, ctx, { title: "", category: "manual", target: { kind: "model", id }, shareWithOwners: false, shareWithTenants: false }, manual));
    expect(await failure(create(ids.pm))).toBe("not_found");
    expect(await failure(create(ids.landlord))).toBe("not_found");
    const { id } = await create(ids.admin);
    const target = { kind: "model" as const, id: ids.model };
    expect((await as(ids.admin, (tx, ctx) => listDocuments(tx, ctx, { viewer: "staff", target }))).map((item) => item.title)).toEqual(["59SC5 Manual"]);
    expect(await as(ids.pm, (tx, ctx) => listDocuments(tx, ctx, { viewer: "staff", target }))).toEqual([]);
    expect(await as(ids.landlord, (tx, ctx) => listDocuments(tx, ctx, { viewer: "owners", target }))).toEqual([]);
    const document = await as(ids.admin, (tx, ctx) => getDocument(tx, ctx, id));
    expect(document).toMatchObject({ propertyId: null, links: [{ kind: "model", id: ids.model, label: "Carrier 59SC5" }] });
    expect(
      await failure(
        as(ids.admin, (tx, ctx) =>
          createDocument(tx, ctx, { title: "", category: "manual", target: { kind: "model", id: ids.model }, shareWithOwners: true, shareWithTenants: false }, manual),
        ),
      ),
    ).toBe("validation_failed");
  });

  it("keeps models to their organization and never deletes them", async () => {
    const otherAdmin = await member("Other Model Admin", "org_admin", undefined, ids.other);
    expect(await as(otherAdmin, (tx, ctx) => listModels(tx, ctx), ids.other)).toEqual([]);
    expect(await as(otherAdmin, (tx, ctx) => getModel(tx, ctx, ids.model), ids.other)).toBeNull();
    // The same name is free in another organization.
    await as(otherAdmin, (tx, ctx) => createModel(tx, ctx, furnace), ids.other);
    const code = await pgErrorCode(
      withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(sql`delete from assets.asset_models where organization_id = ${ids.org}::uuid`), db),
    );
    expect(code).toBe("42501");
  });
});
