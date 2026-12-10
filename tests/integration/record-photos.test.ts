import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import sharp from "sharp";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { setObjectStoreForTests, type ObjectStore } from "@/server/storage";
import { processPhoto, type ProcessedPhoto } from "@/server/storage/images";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { addAssetPhotos, assetPhotoKey, createAsset, getAsset } from "@/modules/assets/service";
import { addResultPhotos, completeInspection, createTemplate, getInspection, inspectionPhotoKey, saveResults, scheduleInspection } from "@/modules/inspections/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>();
  async put(key: string, bytes: Buffer) {
    if (this.objects.has(key)) throw new Error("exists");
    this.objects.set(key, bytes);
  }
  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
}

describeDb("inspection and asset photos", () => {
  let db: Database;
  let pool: Pool;
  let photo: ProcessedPhoto;
  const store = new MemoryStore();
  const ids = {} as Record<"org" | "admin" | "pmB" | "tech" | "landlord" | "tenant" | "propA" | "propB" | "unitA1", string>;

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>): Promise<T> {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => run(tx, context), db);
  }

  async function failure(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
    return "no error";
  }

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  const key = (userId: string, fileId: string, kind: "asset" | "inspection") =>
    as(userId, (tx, ctx) => (kind === "asset" ? assetPhotoKey(tx, ctx, fileId, "thumb") : inspectionPhotoKey(tx, ctx, fileId, "thumb")));

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    setObjectStoreForTests(store);
    photo = await processPhoto(await sharp({ create: { width: 64, height: 48, channels: 3, background: "#669933" } }).jpeg().toBuffer(), "item.jpg");
    ids.org = (await createOrganization(db, "Record Photo Org")).id;
    ids.propA = await createProperty(db, ids.org, "Hotel House");
    ids.propB = await createProperty(db, ids.org, "India Inn");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Record Admin", "org_admin");
    ids.pmB = await member("Record Manager", "property_manager", { propertyId: ids.propB });
    ids.tech = await member("Record Tech", "technician");
    ids.landlord = await member("Record Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Record Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await member("Record Tenant", "tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: await linkParty(db, ids.org, ids.tenant, "Record Tenant"), memberType: "primary_tenant" });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("keeps asset photos to staff who manage it and shows them to whoever sees the asset", async () => {
    const asset = await as(ids.admin, (tx, ctx) => createAsset(tx, ctx, { location: `u:${ids.unitA1}`, category: "hvac", name: "Furnace", condition: "good", status: "in_service" }));
    expect(await failure(as(ids.tech, (tx, ctx) => addAssetPhotos(tx, ctx, asset.id, [photo])))).toBe("forbidden");
    expect(await failure(as(ids.pmB, (tx, ctx) => addAssetPhotos(tx, ctx, asset.id, [photo])))).toBe("not_found");
    expect(await as(ids.admin, (tx, ctx) => addAssetPhotos(tx, ctx, asset.id, [photo]))).toBe(1);

    const detail = await as(ids.admin, (tx, ctx) => getAsset(tx, ctx, "manager", asset.id));
    expect(detail!.photos).toHaveLength(1);
    const fileId = detail!.photos[0]!.id;
    expect(await key(ids.admin, fileId, "asset")).toMatch(/thumb\.webp$/);
    expect(await key(ids.tech, fileId, "asset")).toMatch(/thumb\.webp$/);
    expect(await key(ids.landlord, fileId, "asset")).toMatch(/thumb\.webp$/);
    expect(await key(ids.tenant, fileId, "asset")).toBeNull();
    expect(await key(ids.pmB, fileId, "asset")).toBeNull();
    expect(store.objects.size).toBe(2);
  });

  it("adds item photos while open and shows them to the household once completed", async () => {
    const template = await as(ids.admin, (tx, ctx) => createTemplate(tx, ctx, { name: "Move In", inspectionType: "move_in", checklist: "Kitchen:\nSink\nCabinets" }));
    const moveIn = await as(ids.admin, (tx, ctx) => scheduleInspection(tx, ctx, { templateId: template.id, location: `u:${ids.unitA1}`, scheduledOn: "2026-01-05" }));
    let detail = (await as(ids.admin, (tx, ctx) => getInspection(tx, ctx, "manager", moveIn.id)))!;
    const sink = detail.results[0]!;
    expect(await failure(as(ids.tech, (tx, ctx) => addResultPhotos(tx, ctx, sink.id, [photo])))).toBe("forbidden");
    expect(await as(ids.admin, (tx, ctx) => addResultPhotos(tx, ctx, sink.id, [photo]))).toBe(1);

    detail = (await as(ids.admin, (tx, ctx) => getInspection(tx, ctx, "manager", moveIn.id)))!;
    expect(detail.results[0]!.photos).toHaveLength(1);
    expect(detail.results[1]!.photos).toHaveLength(0);
    const fileId = detail.results[0]!.photos[0]!.id;
    expect(await key(ids.landlord, fileId, "inspection")).toMatch(/thumb\.webp$/);
    expect(await key(ids.tenant, fileId, "inspection")).toBeNull();
    expect(await key(ids.pmB, fileId, "inspection")).toBeNull();

    await as(ids.admin, (tx, ctx) =>
      saveResults(
        tx,
        ctx,
        moveIn.id,
        detail.results.map((line) => ({ id: line.id, result: "pass" })),
        detail.rowVersion,
      ),
    );
    detail = (await as(ids.admin, (tx, ctx) => getInspection(tx, ctx, "manager", moveIn.id)))!;
    await as(ids.admin, (tx, ctx) => completeInspection(tx, ctx, moveIn.id, { overallCondition: "good" }, detail.rowVersion));
    expect(await key(ids.tenant, fileId, "inspection")).toMatch(/thumb\.webp$/);
    expect(await failure(as(ids.admin, (tx, ctx) => addResultPhotos(tx, ctx, sink.id, [photo])))).toBe("conflict");

    // A move-out shows the move-in photos of the same item.
    const moveOutTemplate = await as(ids.admin, (tx, ctx) => createTemplate(tx, ctx, { name: "Move Out", inspectionType: "move_out", checklist: "Kitchen:\nSink\nCabinets" }));
    const moveOut = await as(ids.admin, (tx, ctx) => scheduleInspection(tx, ctx, { templateId: moveOutTemplate.id, location: `u:${ids.unitA1}`, scheduledOn: "2026-12-01" }));
    const out = (await as(ids.admin, (tx, ctx) => getInspection(tx, ctx, "manager", moveOut.id)))!;
    expect(out.results[0]!.moveIn!.photos.map((item) => item.id)).toEqual([fileId]);
    const linked = await db.execute<{ count: number }>(sql`select count(*)::int as count from inspections.result_files where organization_id = ${ids.org}::uuid`);
    expect(linked.rows[0]!.count).toBe(1);
  });
});
