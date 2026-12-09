import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/server/db/schema";
import type { Database } from "@/server/db/client";

/**
 * Integration tests run against a disposable database that has been migrated
 * and seeded (npm run db:migrate && npm run db:seed). TEST_DATABASE_URL uses
 * the owner login: fixtures are written directly, and runtime behaviour is
 * exercised through withScope(), which switches to dwello_app.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export function createTestDatabase(max = 4): { db: Database; pool: Pool } {
  const pool = new Pool({ connectionString: TEST_DATABASE_URL, max });
  return { db: drizzle(pool, { schema }) as NodePgDatabase<typeof schema>, pool };
}

const { organizations, users, userProfiles, organizationMemberships, roles, roleAssignments, parties, partyUsers, properties, units } =
  schema;

export function uniqueSuffix(): string {
  return randomUUID().slice(0, 8);
}

export async function createUser(db: Database, name: string) {
  const suffix = uniqueSuffix();
  const [user] = await db
    .insert(users)
    .values({
      email: `${name.toLowerCase().replace(/\s+/g, ".")}.${suffix}@example.test`,
      emailVerifiedAt: new Date(),
      status: "active",
      authProvider: "test",
      authSubject: `${name}-${suffix}`,
    })
    .returning({ id: users.id });
  await db.insert(userProfiles).values({ userId: user!.id, displayName: name });
  return user!.id;
}

export async function createOrganization(db: Database, name: string) {
  const [org] = await db
    .insert(organizations)
    .values({ name, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${uniqueSuffix()}` })
    .returning({ id: organizations.id, slug: organizations.slug });
  return org!;
}

export async function addMember(db: Database, organizationId: string, userId: string, status: "active" | "suspended" = "active") {
  const [membership] = await db
    .insert(organizationMemberships)
    .values({ organizationId, userId, status })
    .returning({ id: organizationMemberships.id });
  return membership!.id;
}

export async function assignRole(
  db: Database,
  organizationId: string,
  membershipId: string,
  roleKey: string,
  options: { propertyId?: string; effectiveFrom?: Date; effectiveUntil?: Date; reason?: string } = {},
) {
  const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, roleKey));
  if (!role) throw new Error(`Role ${roleKey} not seeded`);
  const [assignment] = await db
    .insert(roleAssignments)
    .values({
      organizationId,
      membershipId,
      roleId: role.id,
      scopeType: options.propertyId ? "property" : "organization",
      propertyId: options.propertyId ?? null,
      effectiveFrom: options.effectiveFrom,
      effectiveUntil: options.effectiveUntil ?? null,
      reason: options.reason ?? null,
    })
    .returning({ id: roleAssignments.id });
  return assignment!.id;
}

export async function linkParty(db: Database, organizationId: string, userId: string, displayName: string) {
  const [party] = await db
    .insert(parties)
    .values({ organizationId, partyType: "person", displayName })
    .returning({ id: parties.id });
  await db.insert(partyUsers).values({ organizationId, partyId: party!.id, userId });
  return party!.id;
}

export async function createParty(db: Database, organizationId: string, displayName: string) {
  const [party] = await db
    .insert(parties)
    .values({ organizationId, partyType: "person", displayName })
    .returning({ id: parties.id });
  return party!.id;
}

export async function createProperty(db: Database, organizationId: string, name: string) {
  const result = await db.execute<{ reference: string }>(
    sql`select reference.next_reference(${organizationId}::uuid, 'PROP') as reference`,
  );
  const [property] = await db
    .insert(properties)
    .values({
      organizationId,
      reference: result.rows[0]!.reference,
      name,
      propertyTypeCode: "apartment_building",
      addressLine1: "1 Test St",
      city: "Testville",
    })
    .returning({ id: properties.id });
  return property!.id;
}

export async function createUnit(db: Database, organizationId: string, propertyId: string, unitNumber: string) {
  const [unit] = await db
    .insert(units)
    .values({ organizationId, propertyId, unitNumber })
    .returning({ id: units.id });
  return unit!.id;
}

/** Postgres error code from a rejected promise (unwrapping driver/ORM wrappers). */
export async function pgErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    let current: unknown = error;
    while (current && typeof current === "object") {
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string") return code;
      current = (current as { cause?: unknown }).cause;
    }
    return "unknown";
  }
  return undefined;
}
