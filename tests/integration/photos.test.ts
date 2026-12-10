import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Pool } from "pg";
import sharp from "sharp";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { setObjectStoreForTests, type ObjectStore } from "@/server/storage";
import { processPhoto, type ProcessedPhoto } from "@/server/storage/images";
import { files } from "@/modules/documents/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { createRequest } from "@/modules/maintenance/requests";
import { createWorkOrder } from "@/modules/maintenance/work-orders";
import { MAX_PHOTOS_PER_REQUEST, addRequestPhotos, listRequestPhotos, listWorkOrderPhotos, photoStorageKey } from "@/modules/maintenance/photos";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>();
  failNext = false;
  async put(key: string, bytes: Buffer) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("storage down");
    }
    if (this.objects.has(key)) throw new Error("exists");
    this.objects.set(key, bytes);
  }
  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
}

describeDb("request photos", () => {
  let db: Database;
  let pool: Pool;
  let photo: ProcessedPhoto;
  const store = new MemoryStore();
  const ids = {} as Record<"org" | "otherOrg" | "admin" | "otherAdmin" | "landlord" | "tenant" | "neighbour" | "pm" | "propA" | "propB" | "unitA1" | "unitA2", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  async function tenantOf(unitId: string, name: string) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), "tenant");
    const party = await linkParty(db, ids.org, userId, name);
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    setObjectStoreForTests(store);
    photo = await processPhoto(await sharp({ create: { width: 64, height: 48, channels: 3, background: "#336699" } }).jpeg().toBuffer(), "leak.jpg");
    ids.org = (await createOrganization(db, "Photo Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Photo Org")).id;
    ids.propA = await createProperty(db, ids.org, "Foxtrot Flats");
    ids.propB = await createProperty(db, ids.org, "Golf Gardens");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.admin = await createUser(db, "Photo Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await createUser(db, "Photo Manager");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.propB });
    ids.landlord = await createUser(db, "Photo Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "Photo Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: owner, startsOn: "2020-01-01" });
    ids.tenant = await tenantOf(ids.unitA1, "Photo Tenant");
    ids.neighbour = await tenantOf(ids.unitA2, "Photo Neighbour");
    ids.otherAdmin = await createUser(db, "Other Photo Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");
  });

  afterAll(async () => {
    setObjectStoreForTests(null);
    await pool?.end();
  });

  const report = (title: string) =>
    as(ids.tenant, (tx, context) => createRequest(tx, context, { category: "plumbing", title, description: "See photos.", priority: "normal", unitId: ids.unitA1 }));

  it("stores the photo privately and shows it to the tenant, owner and staff only", async () => {
    const request = await report("Leak With Photos");
    expect(await as(ids.tenant, (tx, context) => addRequestPhotos(tx, context, request.id, [photo, photo]))).toBe(2);
    const seen = await as(ids.tenant, (tx, context) => listRequestPhotos(tx, context, request.id));
    expect(seen).toHaveLength(2);
    const [first] = seen;

    const [row] = await db.select().from(files).where(eq(files.id, first!.id));
    expect(row).toMatchObject({ kind: "photo", contentType: "image/webp", sha256: photo.sha256, originalName: "leak.jpg", uploadedBy: ids.tenant });
    expect(row!.storageKey).toBe(`${ids.org}/${first!.id}/full.webp`);
    expect(store.objects.get(row!.storageKey)?.equals(photo.full)).toBe(true);
    expect(store.objects.get(row!.thumbnailKey!)?.equals(photo.thumb)).toBe(true);

    const key = (userId: string, organizationId = ids.org) => as(userId, (tx, context) => photoStorageKey(tx, context, first!.id, "thumb"), organizationId);
    expect(await key(ids.tenant)).toBe(row!.thumbnailKey);
    expect(await key(ids.landlord)).toBe(row!.thumbnailKey);
    expect(await key(ids.admin)).toBe(row!.thumbnailKey);
    expect(await key(ids.neighbour)).toBeNull();
    expect(await key(ids.pm)).toBeNull();
    await expect(key(ids.otherAdmin, ids.otherOrg)).resolves.toBeNull();
    expect(await as(ids.neighbour, (tx, context) => listRequestPhotos(tx, context, request.id))).toEqual([]);
  });

  it("lets only the tenant of the home and staff add photos", async () => {
    const request = await report("Who Can Add");
    await expect(as(ids.landlord, (tx, context) => addRequestPhotos(tx, context, request.id, [photo]))).rejects.toMatchObject({ code: "forbidden" });
    await expect(as(ids.neighbour, (tx, context) => addRequestPhotos(tx, context, request.id, [photo]))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.otherAdmin, (tx, context) => addRequestPhotos(tx, context, request.id, [photo]), ids.otherOrg)).rejects.toMatchObject({ code: "not_found" });
    expect(await as(ids.admin, (tx, context) => addRequestPhotos(tx, context, request.id, [photo]))).toBe(1);
  });

  it("caps photos per request and leaves no rows when storage fails", async () => {
    const request = await report("Too Many Photos");
    await expect(
      as(ids.tenant, (tx, context) => addRequestPhotos(tx, context, request.id, Array.from({ length: MAX_PHOTOS_PER_REQUEST + 1 }, () => photo))),
    ).rejects.toMatchObject({ code: "conflict" });
    store.failNext = true;
    await expect(as(ids.tenant, (tx, context) => addRequestPhotos(tx, context, request.id, [photo]))).rejects.toThrow("storage down");
    expect(await as(ids.tenant, (tx, context) => listRequestPhotos(tx, context, request.id))).toEqual([]);
  });

  it("shows request photos on linked work orders to staff", async () => {
    const request = await report("Photos For The Plumber");
    await as(ids.tenant, (tx, context) => addRequestPhotos(tx, context, request.id, [photo]));
    const workOrder = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "plumbing", title: "Fix", description: "Fix it.", priority: "normal", propertyId: ids.propA, requestId: request.id }),
    );
    expect(await as(ids.admin, (tx, context) => listWorkOrderPhotos(tx, context, { id: workOrder.id, propertyId: ids.propA }))).toHaveLength(1);
    expect(await as(ids.landlord, (tx, context) => listWorkOrderPhotos(tx, context, { id: workOrder.id, propertyId: ids.propA }))).toEqual([]);
  });

  it("keeps file rows append-only for the app role", async () => {
    const client = await pool.connect();
    try {
      const privileges = await client.query<{ table_name: string; privilege_type: string }>(`
        select table_schema || '.' || table_name as table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'dwello_app' and table_schema || '.' || table_name in ('documents.files', 'maintenance.request_files')`);
      const granted = new Set(privileges.rows.map((row) => `${row.table_name}:${row.privilege_type}`));
      expect(granted.has("documents.files:SELECT")).toBe(true);
      expect(granted.has("documents.files:UPDATE")).toBe(false);
      expect(granted.has("documents.files:DELETE")).toBe(false);
      expect(granted.has("maintenance.request_files:DELETE")).toBe(false);
    } finally {
      client.release();
    }
  });
});
