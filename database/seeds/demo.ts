/**
 * LOCAL DEMO DATA ONLY. Fictional organizations, people and properties for
 * development and screenshots, signed in through the development identity
 * provider (AUTH_PROVIDER=dev). Refuses to run against anything but a local
 * database unless DWELLO_ALLOW_DEMO_SEED=yes. Never load into production.
 *
 *   npm run db:seed:demo
 */
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { requireEnv } from "../../server/config/env";
import * as schema from "../../server/db/schema";
import { DEV_USERS } from "../../server/auth/dev-users";

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const {
  organizations,
  users,
  userProfiles,
  organizationMemberships,
  roles,
  roleAssignments,
  parties,
  partyUsers,
  properties,
  units,
  propertyOwnerships,
  occupancies,
  occupancyMembers,
} = schema;

const DEMO_USERS = DEV_USERS;

type DemoSubject = (typeof DEMO_USERS)[number]["subject"];

async function createUser(tx: Tx, demo: (typeof DEMO_USERS)[number]) {
  const [user] = await tx
    .insert(users)
    .values({
      email: demo.email,
      emailVerifiedAt: new Date(),
      status: "active",
      authProvider: "dev",
      authSubject: demo.subject,
    })
    .returning({ id: users.id });
  await tx.insert(userProfiles).values({ userId: user!.id, displayName: demo.name });
  return user!.id;
}

async function createOrganization(tx: Tx, name: string, slug: string) {
  const [org] = await tx.insert(organizations).values({ name, slug }).returning({ id: organizations.id });
  return org!.id;
}

async function addMember(tx: Tx, organizationId: string, userId: string) {
  const [membership] = await tx
    .insert(organizationMemberships)
    .values({ organizationId, userId, status: "active" })
    .returning({ id: organizationMemberships.id });
  return membership!.id;
}

async function assign(
  tx: Tx,
  organizationId: string,
  membershipId: string,
  roleKey: string,
  scope: { propertyId?: string } = {},
) {
  const [role] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key, roleKey));
  if (!role) throw new Error(`Role ${roleKey} missing: run npm run db:seed first`);
  await tx.insert(roleAssignments).values({
    organizationId,
    membershipId,
    roleId: role.id,
    scopeType: scope.propertyId ? "property" : "organization",
    propertyId: scope.propertyId ?? null,
  });
}

async function createPartyFor(tx: Tx, organizationId: string, userId: string, displayName: string) {
  const [party] = await tx
    .insert(parties)
    .values({ organizationId, partyType: "person", displayName })
    .returning({ id: parties.id });
  await tx.insert(partyUsers).values({ organizationId, partyId: party!.id, userId });
  return party!.id;
}

async function createProperty(
  tx: Tx,
  organizationId: string,
  values: { name: string; type: string; address: string; city: string; region: string; postalCode: string; year?: number },
) {
  const result = await tx.execute<{ reference: string }>(
    sql`select reference.next_reference(${organizationId}::uuid, 'PROP') as reference`,
  );
  const [property] = await tx
    .insert(properties)
    .values({
      organizationId,
      reference: result.rows[0]!.reference,
      name: values.name,
      propertyTypeCode: values.type,
      addressLine1: values.address,
      city: values.city,
      region: values.region,
      postalCode: values.postalCode,
      yearBuilt: values.year ?? null,
    })
    .returning({ id: properties.id });
  return property!.id;
}

async function createUnits(tx: Tx, organizationId: string, propertyId: string, numbers: string[]) {
  const ids: Record<string, string> = {};
  for (const unitNumber of numbers) {
    const [unit] = await tx
      .insert(units)
      .values({ organizationId, propertyId, unitNumber, bedrooms: unitNumber.endsWith("4") ? 2 : 1, bathrooms: "1.0" })
      .returning({ id: units.id });
    ids[unitNumber] = unit!.id;
  }
  return ids;
}

async function letUnit(tx: Tx, organizationId: string, unitId: string, partyId: string, startsOn: string) {
  const [occupancy] = await tx
    .insert(occupancies)
    .values({ organizationId, unitId, startsOn, status: "active" })
    .returning({ id: occupancies.id });
  await tx.insert(occupancyMembers).values({
    organizationId,
    occupancyId: occupancy!.id,
    partyId,
    memberType: "primary_tenant",
    isPrimaryContact: true,
  });
}

async function createHousehold(tx: Tx, organizationId: string, displayName: string) {
  const [party] = await tx
    .insert(parties)
    .values({ organizationId, partyType: "person", displayName })
    .returning({ id: parties.id });
  return party!.id;
}

export async function seedDemo(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    const existing = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, "greenwood"));
    if (existing.length > 0) {
      console.log("Demo data already present; skipping.");
      return;
    }

    const userIds = {} as Record<DemoSubject, string>;
    for (const demo of DEMO_USERS) userIds[demo.subject] = await createUser(tx, demo);

    // Greenwood Property Co: the main demo workspace
    const greenwood = await createOrganization(tx, "Greenwood Property Co", "greenwood");
    const greenwoodApts = await createProperty(tx, greenwood, {
      name: "Greenwood Apartments",
      type: "apartment_building",
      address: "1234 Greenwood Ave",
      city: "College Park",
      region: "MD",
      postalCode: "20740",
      year: 1998,
    });
    const oakridge = await createProperty(tx, greenwood, {
      name: "Oakridge Apartments",
      type: "apartment_building",
      address: "88 Oakridge Rd",
      city: "Hyattsville",
      region: "MD",
      postalCode: "20782",
      year: 1987,
    });
    const mapleView = await createProperty(tx, greenwood, {
      name: "Maple View",
      type: "townhouse",
      address: "15 Maple View Ct",
      city: "Greenbelt",
      region: "MD",
      postalCode: "20770",
      year: 2006,
    });
    const pinecrest = await createProperty(tx, greenwood, {
      name: "Pinecrest Apartments",
      type: "apartment_building",
      address: "410 Pinecrest Ln",
      city: "Laurel",
      region: "MD",
      postalCode: "20707",
      year: 2012,
    });

    const greenwoodUnits = await createUnits(tx, greenwood, greenwoodApts, ["101", "102", "103", "201", "202", "203", "204", "301", "302"]);
    await createUnits(tx, greenwood, oakridge, ["A1", "A2", "B1", "B2"]);
    const mapleUnits = await createUnits(tx, greenwood, mapleView, ["1", "2", "3"]);
    await createUnits(tx, greenwood, pinecrest, ["110", "120"]);

    const alexGreenwood = await addMember(tx, greenwood, userIds.alex);
    await assign(tx, greenwood, alexGreenwood, "org_admin");

    const patGreenwood = await addMember(tx, greenwood, userIds.pat);
    await assign(tx, greenwood, patGreenwood, "property_manager", { propertyId: mapleView });

    const jordanGreenwood = await addMember(tx, greenwood, userIds.jordan);
    await assign(tx, greenwood, jordanGreenwood, "landlord");
    const jordanParty = await createPartyFor(tx, greenwood, userIds.jordan, "Jordan Lee");
    await tx.insert(propertyOwnerships).values([
      { organizationId: greenwood, propertyId: greenwoodApts, ownerPartyId: jordanParty, startsOn: "2019-01-01" },
      { organizationId: greenwood, propertyId: mapleView, ownerPartyId: jordanParty, startsOn: "2021-06-01" },
    ]);

    const emmaGreenwood = await addMember(tx, greenwood, userIds.emma);
    await assign(tx, greenwood, emmaGreenwood, "tenant");
    const emmaParty = await createPartyFor(tx, greenwood, userIds.emma, "Emma Chen");
    await letUnit(tx, greenwood, greenwoodUnits["204"]!, emmaParty, "2025-08-01");
    for (const unitNumber of ["101", "102", "201", "301"]) {
      const household = await createHousehold(tx, greenwood, `Household ${unitNumber}`);
      await letUnit(tx, greenwood, greenwoodUnits[unitNumber]!, household, "2024-09-01");
    }
    const mapleHousehold = await createHousehold(tx, greenwood, "Household Maple 1");
    await letUnit(tx, greenwood, mapleUnits["1"]!, mapleHousehold, "2023-03-01");

    // Harbor Homes: a second organization, to show isolation and workspace switching.
    const harbor = await createOrganization(tx, "Harbor Homes", "harbor");
    const harborHouse = await createProperty(tx, harbor, {
      name: "Harbor Point House",
      type: "house",
      address: "7 Harbor Point Dr",
      city: "Annapolis",
      region: "MD",
      postalCode: "21403",
      year: 1979,
    });
    await createUnits(tx, harbor, harborHouse, ["Main"]);
    const samHarbor = await addMember(tx, harbor, userIds.sam);
    await assign(tx, harbor, samHarbor, "org_admin");
    // Alex manages Greenwood but is a landlord at Harbor Homes.
    const alexHarbor = await addMember(tx, harbor, userIds.alex);
    await assign(tx, harbor, alexHarbor, "landlord");
    const alexParty = await createPartyFor(tx, harbor, userIds.alex, "Alex Smith");
    await tx
      .insert(propertyOwnerships)
      .values({ organizationId: harbor, propertyId: harborHouse, ownerPartyId: alexParty, startsOn: "2020-04-01" });

    console.log("Demo data seeded: workspaces 'greenwood' and 'harbor'.");
  });
}

const isDirectRun = process.argv[1]?.endsWith("demo.ts");
if (isDirectRun) {
  const connectionString = requireEnv("MIGRATION_DATABASE_URL");
  const host = new URL(connectionString).hostname;
  const isLocal = ["localhost", "127.0.0.1", "::1", "postgres"].includes(host);
  if (process.env.NODE_ENV === "production" || (!isLocal && process.env.DWELLO_ALLOW_DEMO_SEED !== "yes")) {
    console.error("Refusing to load demo data into a non-local database. Set DWELLO_ALLOW_DEMO_SEED=yes to override.");
    process.exit(1);
  }
  const pool = new Pool({ connectionString, max: 1 });
  seedDemo(drizzle(pool, { schema }))
    .catch((error) => {
      console.error("Demo seed failed:", error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
