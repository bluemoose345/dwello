import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { PROFILE_PHOTO_SIZE, PhotoRejected, processProfilePhoto } from "@/server/storage/images";
import { MAX_PROFILE_PHOTO_BYTES } from "@/modules/identity/schema";
import { profilePhoto, setDisplayName, setProfilePhoto } from "@/modules/identity/profile-photo";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createTestDatabase, createUser, pgErrorCode } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describe("profile photo processing", () => {
  it("makes a small WebP square without metadata", async () => {
    const noisy = await sharp(Buffer.from(Array.from({ length: 1600 * 1200 * 3 }, (_, i) => (i * 7919) % 256)), { raw: { width: 1600, height: 1200, channels: 3 } })
      .withMetadata({ exif: { IFD0: { Copyright: "secret" } } })
      .jpeg({ quality: 95 })
      .toBuffer();
    const photo = await processProfilePhoto(noisy);
    const meta = await sharp(photo).metadata();
    expect(meta.format).toBe("webp");
    expect([meta.width, meta.height]).toEqual([PROFILE_PHOTO_SIZE, PROFILE_PHOTO_SIZE]);
    expect(meta.exif).toBeUndefined();
    expect(photo.byteLength).toBeLessThan(MAX_PROFILE_PHOTO_BYTES);
    expect(photo.byteLength).toBeLessThan(noisy.byteLength / 20);
  });

  it("refuses files that aren't photos", async () => {
    await expect(processProfilePhoto(Buffer.from("%PDF-1.4 not a photo"))).rejects.toBeInstanceOf(PhotoRejected);
    await expect(processProfilePhoto(Buffer.alloc(0))).rejects.toBeInstanceOf(PhotoRejected);
  });
});

describeDb("profile photos", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "other" | "ann" | "ben" | "outsider", string>;
  let photo: Buffer;

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Photo Org")).id;
    ids.other = (await createOrganization(db, "Other Photo Org")).id;
    for (const [key, org] of [["ann", ids.org], ["ben", ids.org], ["outsider", ids.other]] as const) {
      ids[key] = await createUser(db, `Photo ${key}`);
      await assignRole(db, org, await addMember(db, org, ids[key]), "technician");
    }
    photo = await processProfilePhoto(await sharp({ create: { width: 300, height: 200, channels: 3, background: "#336699" } }).png().toBuffer());
  });

  afterAll(async () => {
    await pool?.end();
  });

  const scoped = <T>(scope: { userId: string; organizationId?: string }, fn: Parameters<typeof withScope<T>>[1]) => withScope(scope, fn, db);
  const stamp = (userId: string) => db.execute<{ photo_updated_at: Date | null }>(sql`select photo_updated_at from identity.user_profiles where user_id = ${userId}::uuid`);

  it("saves, replaces and removes a person's own photo", async () => {
    await scoped({ userId: ids.ann }, (tx) => setProfilePhoto(tx, ids.ann, photo));
    expect((await scoped({ userId: ids.ann }, (tx) => profilePhoto(tx, ids.ann)))?.equals(photo)).toBe(true);
    const first = (await stamp(ids.ann)).rows[0]!.photo_updated_at;
    expect(first).not.toBeNull();

    const second = await processProfilePhoto(await sharp({ create: { width: 200, height: 300, channels: 3, background: "#993366" } }).jpeg().toBuffer());
    await scoped({ userId: ids.ann }, (tx) => setProfilePhoto(tx, ids.ann, second));
    expect((await scoped({ userId: ids.ann }, (tx) => profilePhoto(tx, ids.ann)))?.equals(second)).toBe(true);

    await scoped({ userId: ids.ann }, (tx) => setProfilePhoto(tx, ids.ann, null));
    expect(await scoped({ userId: ids.ann }, (tx) => profilePhoto(tx, ids.ann))).toBeNull();
    expect((await stamp(ids.ann)).rows[0]!.photo_updated_at).toBeNull();
  });

  it("never changes someone else's photo and shows photos only within a workspace", async () => {
    await scoped({ userId: ids.ben }, (tx) => setProfilePhoto(tx, ids.ben, photo));
    await scoped({ userId: ids.ann }, (tx) => setProfilePhoto(tx, ids.ben, null));
    expect((await scoped({ userId: ids.ben }, (tx) => profilePhoto(tx, ids.ben)))?.equals(photo)).toBe(true);
    expect((await scoped({ userId: ids.ann, organizationId: ids.org }, (tx) => profilePhoto(tx, ids.ben)))?.equals(photo)).toBe(true);
    expect(await scoped({ userId: ids.outsider, organizationId: ids.other }, (tx) => profilePhoto(tx, ids.ben))).toBeNull();
    expect(await scoped({ userId: ids.outsider }, (tx) => profilePhoto(tx, ids.ben))).toBeNull();
  });

  it("changes only the person's own name", async () => {
    const name = (userId: string) => db.execute<{ display_name: string }>(sql`select display_name from identity.user_profiles where user_id = ${userId}::uuid`).then((result) => result.rows[0]!.display_name);
    expect(await scoped({ userId: ids.ann }, (tx) => setDisplayName(tx, ids.ann, "  Erie   Managing "))).toBe(true);
    expect(await name(ids.ann)).toBe("Erie Managing");
    expect(await scoped({ userId: ids.ann }, (tx) => setDisplayName(tx, ids.ann, "   "))).toBe(false);
    expect(await scoped({ userId: ids.ann }, (tx) => setDisplayName(tx, ids.ann, "x".repeat(101)))).toBe(false);
    expect(await scoped({ userId: ids.ann }, (tx) => setDisplayName(tx, ids.ben, "Not Ben"))).toBe(false);
    expect(await name(ids.ben)).toBe("Photo ben");
  });

  it("refuses oversized photos and other profile changes", async () => {
    const code = await pgErrorCode(scoped({ userId: ids.ann }, (tx) => setProfilePhoto(tx, ids.ann, Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 1))));
    expect(code).toBe("23514");
    const stampOnly = await pgErrorCode(
      scoped({ userId: ids.ann }, (tx) => tx.execute(sql`update identity.user_profiles set photo_updated_at = now() where user_id = ${ids.ann}::uuid`)),
    );
    expect(stampOnly).toBe("23514");
    const other = await pgErrorCode(scoped({ userId: ids.ann }, (tx) => tx.execute(sql`update identity.user_profiles set created_at = now() where user_id = ${ids.ann}::uuid`)));
    expect(other).toBe("42501");
  });
});
