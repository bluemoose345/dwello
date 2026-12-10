import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { setObjectStoreForTests } from "@/server/storage";
import { MemoryStore } from "@/tests/support/storage";
import { processDocument } from "@/server/storage/documents";
import { processProfilePhoto } from "@/server/storage/images";
import { canExportWorkspace, recentBackups, writeWorkspaceBackup, type BackupManifest } from "@/server/backup/export";
import { createDocument } from "@/modules/documents/service";
import { createInvitation } from "@/modules/identity/invitations";
import { setProfilePhoto } from "@/modules/identity/profile-photo";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${text}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");

describeDb("workspace backup", () => {
  let db: Database;
  let pool: Pool;
  const store = new MemoryStore();
  const ids = {} as Record<"org" | "other" | "admin" | "pm" | "auditor" | "otherAdmin" | "propA" | "otherProp", string>;

  async function context(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!found) throw new Error("expected access context");
    return found;
  }

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>, organizationId = ids.org): Promise<T> {
    const ctx = await context(userId, organizationId);
    return withScope({ userId, organizationId }, (tx) => run(tx, ctx), db);
  }

  async function member(name: string, role: string, organizationId = ids.org) {
    const userId = await createUser(db, name);
    await assignRole(db, organizationId, await addMember(db, organizationId, userId), role);
    return userId;
  }

  async function backup(userId: string, organizationId = ids.org) {
    const chunks: Uint8Array[] = [];
    const manifest = await writeWorkspaceBackup(await context(userId, organizationId), (chunk) => chunks.push(chunk), db);
    const zip = unzipSync(Buffer.concat(chunks));
    const json = (name: string) => JSON.parse(strFromU8(zip[name]!)) as Record<string, unknown>[];
    return { manifest, zip, json };
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    setObjectStoreForTests(store);
    ids.org = (await createOrganization(db, "Backup Org")).id;
    ids.other = (await createOrganization(db, "Other Backup Org")).id;
    ids.propA = await createProperty(db, ids.org, "Lima Lofts");
    ids.otherProp = await createProperty(db, ids.other, "Mike Manor");
    ids.admin = await member("Backup Admin", "org_admin");
    ids.pm = await member("Backup Manager", "property_manager");
    ids.auditor = await member("Backup Auditor", "auditor");
    ids.otherAdmin = await member("Other Backup Admin", "org_admin", ids.other);
    const manual = await processDocument(pdf("backup manual"), "Boiler Manual.pdf");
    await as(ids.admin, (tx, ctx) => createDocument(tx, ctx, { title: "", category: "manual", location: `p:${ids.propA}`, shareWithOwners: false, shareWithTenants: false }, manual));
    await as(ids.admin, (tx, ctx) => createInvitation(tx, ctx, { email: "new.person@example.test", roleKey: "property_manager", scope: "organization", displayName: "New Person" }));
    const photo = await processProfilePhoto(await sharp({ create: { width: 120, height: 120, channels: 3, background: "#225588" } }).png().toBuffer());
    await withScope({ userId: ids.admin }, (tx) => setProfilePhoto(tx, ids.admin, photo), db);
  });

  afterAll(async () => {
    setObjectStoreForTests(null);
    await pool?.end();
  });

  it("is for Administrators only", async () => {
    expect(canExportWorkspace(await context(ids.admin))).toBe(true);
    expect(canExportWorkspace(await context(ids.pm))).toBe(false);
    expect(canExportWorkspace(await context(ids.auditor))).toBe(false);
    await expect(writeWorkspaceBackup(await context(ids.pm), () => undefined, db)).rejects.toThrow();
    expect(await as(ids.pm, (tx, ctx) => recentBackups(tx, ctx))).toEqual([]);
  });

  it("exports the workspace's rows and files, nothing from other workspaces and no secrets", async () => {
    const { manifest, zip, json } = await backup(ids.admin);
    const stored = JSON.parse(strFromU8(zip["manifest.json"]!)) as BackupManifest;
    expect(stored).toMatchObject({ format: "dwello-backup", version: 1, organization: { id: ids.org }, files: { count: 1, missing: [] } });
    expect(stored.tables).toEqual(manifest.tables);

    expect(json("data/portfolio.properties.json").map((row) => row.name)).toEqual(["Lima Lofts"]);
    expect(json("data/identity.organizations.json").map((row) => row.id)).toEqual([ids.org]);
    const users = json("data/identity.users.json").map((row) => row.id);
    expect(users).toEqual(expect.arrayContaining([ids.admin, ids.pm, ids.auditor]));
    expect(users).not.toContain(ids.otherAdmin);
    expect(json("data/identity.roles.json").length).toBeGreaterThan(5);

    const invitations = json("data/identity.invitations.json");
    expect(invitations).toHaveLength(1);
    expect(invitations[0]).not.toHaveProperty("token_hash");
    expect(invitations[0]).toHaveProperty("email", "new.person@example.test");

    const profile = json("data/identity.user_profiles.json").find((row) => row.user_id === ids.admin)!;
    expect(typeof profile.photo).toBe("string");
    expect((await sharp(Buffer.from(profile.photo as string, "base64")).metadata()).format).toBe("webp");

    const documents = json("data/documents.files.json");
    expect(documents).toHaveLength(1);
    const key = documents[0]!.storage_key as string;
    expect(strFromU8(zip[`files/${key}`]!)).toContain("backup manual");
    for (const name of Object.keys(zip)) expect(name.startsWith("files/") ? name.includes(ids.org) : true).toBe(true);
  });

  it("audits each download and lists recent ones", async () => {
    const before = (await as(ids.admin, (tx, ctx) => recentBackups(tx, ctx))).length;
    await backup(ids.admin);
    const recent = await as(ids.admin, (tx, ctx) => recentBackups(tx, ctx));
    expect(recent).toHaveLength(before + 1);
    expect(recent[0]).toMatchObject({ by: "Backup Admin" });
    const other = await backup(ids.otherAdmin, ids.other);
    expect(other.json("data/portfolio.properties.json").map((row) => row.name)).toEqual(["Mike Manor"]);
    expect(other.manifest.files.count).toBe(0);
  });
});
