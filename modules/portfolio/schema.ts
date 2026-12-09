import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { actorColumns, archiveColumns, timestamps } from "@/server/db/columns";
import { organizations, parties, users } from "@/modules/identity/schema";

/**
 * Portfolio schema (spec 10, 12.1): organization -> property -> optional
 * building/floor -> unit, with effective-dated ownership and occupancy.
 *
 * Every organization-owned table has UNIQUE (organization_id, id) and child
 * rows reference parents through composite foreign keys that include
 * organization_id, so a record can never point at another organization's
 * data. Buildings and floors also carry property_id in their keys so a unit's
 * building and floor must belong to the unit's own property.
 */
export const portfolio = pgSchema("portfolio");

export const PROPERTY_STATUSES = ["active", "inactive"] as const;
export const UNIT_OPERATIONAL_STATUSES = ["operational", "under_maintenance", "offline"] as const;
export const OCCUPANCY_STATUSES = ["pending", "active", "ended", "cancelled"] as const;
export const OCCUPANCY_MEMBER_TYPES = ["primary_tenant", "tenant", "household_member"] as const;
export const AREA_UNITS = ["sq_ft", "sq_m"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

const actorForeignKeys = (prefix: string, t: { createdBy: AnyPgColumn; updatedBy: AnyPgColumn }) => [
  foreignKey({ name: `${prefix}_created_by_fk`, columns: [t.createdBy], foreignColumns: [users.id] }),
  foreignKey({ name: `${prefix}_updated_by_fk`, columns: [t.updatedBy], foreignColumns: [users.id] }),
];

/** Reference data (seeded). */
export const propertyTypes = portfolio.table(
  "property_types",
  {
    code: text("code").primaryKey(),
    label: text("label").notNull(),
    category: text("category").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [check("property_types_category_check", sql`${t.category} in ('residential', 'commercial')`)],
);

export const properties = portfolio.table(
  "properties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    /** Permanent organization-scoped reference such as PROP-000001. */
    reference: text("reference").notNull(),
    name: text("name").notNull(),
    propertyTypeCode: text("property_type_code")
      .notNull()
      .references(() => propertyTypes.code),
    addressLine1: text("address_line1").notNull(),
    addressLine2: text("address_line2"),
    city: text("city").notNull(),
    region: text("region"),
    postalCode: text("postal_code"),
    countryCode: char("country_code", { length: 2 }).notNull().default("US"),
    /** IANA time zone; null means the organization's time zone. */
    timezone: text("timezone"),
    yearBuilt: smallint("year_built"),
    floorArea: numeric("floor_area", { precision: 12, scale: 2 }),
    areaUnit: text("area_unit", { enum: AREA_UNITS }),
    description: text("description"),
    status: text("status", { enum: PROPERTY_STATUSES }).notNull().default("active"),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("properties_org_id_key").on(t.organizationId, t.id),
    unique("properties_org_reference_key").on(t.organizationId, t.reference),
    index("properties_org_status_idx").on(t.organizationId, t.status),
    check("properties_status_check", sql`${t.status} in (${inList(PROPERTY_STATUSES)})`),
    check("properties_country_format", sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
    check("properties_year_built_range", sql`${t.yearBuilt} is null or ${t.yearBuilt} between 1600 and 2200`),
    check("properties_floor_area_positive", sql`${t.floorArea} is null or ${t.floorArea} > 0`),
    check("properties_area_unit_check", sql`${t.areaUnit} is null or ${t.areaUnit} in (${inList(AREA_UNITS)})`),
    check("properties_area_pair", sql`(${t.floorArea} is null) = (${t.areaUnit} is null)`),
    ...actorForeignKeys("properties", t),
    foreignKey({ name: "properties_archived_by_fk", columns: [t.archivedBy], foreignColumns: [users.id] }),
  ],
);

export const buildings = portfolio.table(
  "buildings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    propertyId: uuid("property_id").notNull(),
    name: text("name").notNull(),
    code: text("code"),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("buildings_org_id_key").on(t.organizationId, t.id),
    unique("buildings_org_property_id_key").on(t.organizationId, t.propertyId, t.id),
    unique("buildings_property_name_key").on(t.propertyId, t.name),
    foreignKey({
      name: "buildings_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    ...actorForeignKeys("buildings", t),
  ],
);

export const floors = portfolio.table(
  "floors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    propertyId: uuid("property_id").notNull(),
    buildingId: uuid("building_id"),
    name: text("name").notNull(),
    levelNumber: integer("level_number"),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("floors_org_id_key").on(t.organizationId, t.id),
    unique("floors_org_property_id_key").on(t.organizationId, t.propertyId, t.id),
    unique("floors_property_building_name_key").on(t.propertyId, t.buildingId, t.name).nullsNotDistinct(),
    foreignKey({
      name: "floors_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "floors_building_fk",
      columns: [t.organizationId, t.propertyId, t.buildingId],
      foreignColumns: [buildings.organizationId, buildings.propertyId, buildings.id],
    }),
    ...actorForeignKeys("floors", t),
  ],
);

export const units = portfolio.table(
  "units",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    propertyId: uuid("property_id").notNull(),
    buildingId: uuid("building_id"),
    floorId: uuid("floor_id"),
    unitNumber: text("unit_number").notNull(),
    bedrooms: smallint("bedrooms"),
    bathrooms: numeric("bathrooms", { precision: 3, scale: 1 }),
    floorArea: numeric("floor_area", { precision: 12, scale: 2 }),
    areaUnit: text("area_unit", { enum: AREA_UNITS }),
    operationalStatus: text("operational_status", { enum: UNIT_OPERATIONAL_STATUSES })
      .notNull()
      .default("operational"),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("units_org_id_key").on(t.organizationId, t.id),
    unique("units_property_building_number_key").on(t.propertyId, t.buildingId, t.unitNumber).nullsNotDistinct(),
    index("units_org_property_idx").on(t.organizationId, t.propertyId),
    check("units_bedrooms_range", sql`${t.bedrooms} is null or ${t.bedrooms} >= 0`),
    check("units_bathrooms_range", sql`${t.bathrooms} is null or ${t.bathrooms} >= 0`),
    check("units_floor_area_positive", sql`${t.floorArea} is null or ${t.floorArea} > 0`),
    check("units_area_unit_check", sql`${t.areaUnit} is null or ${t.areaUnit} in (${inList(AREA_UNITS)})`),
    check("units_area_pair", sql`(${t.floorArea} is null) = (${t.areaUnit} is null)`),
    check(
      "units_operational_status_check",
      sql`${t.operationalStatus} in (${inList(UNIT_OPERATIONAL_STATUSES)})`,
    ),
    foreignKey({
      name: "units_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "units_building_fk",
      columns: [t.organizationId, t.propertyId, t.buildingId],
      foreignColumns: [buildings.organizationId, buildings.propertyId, buildings.id],
    }),
    foreignKey({
      name: "units_floor_fk",
      columns: [t.organizationId, t.propertyId, t.floorId],
      foreignColumns: [floors.organizationId, floors.propertyId, floors.id],
    }),
    ...actorForeignKeys("units", t),
  ],
);

export const propertyGroups = portfolio.table(
  "property_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    description: text("description"),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("property_groups_org_id_key").on(t.organizationId, t.id),
    unique("property_groups_org_name_key").on(t.organizationId, t.name),
    ...actorForeignKeys("property_groups", t),
  ],
);

export const propertyGroupMembers = portfolio.table(
  "property_group_members",
  {
    organizationId: uuid("organization_id").notNull(),
    propertyGroupId: uuid("property_group_id").notNull(),
    propertyId: uuid("property_id").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    addedBy: uuid("added_by").references(() => users.id),
  },
  (t) => [
    primaryKey({ name: "property_group_members_pkey", columns: [t.propertyGroupId, t.propertyId] }),
    index("property_group_members_property_idx").on(t.propertyId),
    foreignKey({
      name: "property_group_members_group_fk",
      columns: [t.organizationId, t.propertyGroupId],
      foreignColumns: [propertyGroups.organizationId, propertyGroups.id],
    }),
    foreignKey({
      name: "property_group_members_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
  ],
);

/**
 * Who owns a property and when. ends_on is exclusive (the first day the party
 * no longer owns it). Overlapping periods for the same owner and property are
 * rejected by an exclusion constraint (see the security migration).
 */
export const propertyOwnerships = portfolio.table(
  "property_ownerships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    propertyId: uuid("property_id").notNull(),
    ownerPartyId: uuid("owner_party_id").notNull(),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on"),
    ownershipPercent: numeric("ownership_percent", { precision: 5, scale: 2 }),
    agreementReference: text("agreement_reference"),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("property_ownerships_org_id_key").on(t.organizationId, t.id),
    index("property_ownerships_owner_idx").on(t.organizationId, t.ownerPartyId),
    index("property_ownerships_property_idx").on(t.organizationId, t.propertyId),
    check("property_ownerships_interval", sql`${t.endsOn} is null or ${t.endsOn} > ${t.startsOn}`),
    check(
      "property_ownerships_percent_range",
      sql`${t.ownershipPercent} is null or (${t.ownershipPercent} > 0 and ${t.ownershipPercent} <= 100)`,
    ),
    foreignKey({
      name: "property_ownerships_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "property_ownerships_party_fk",
      columns: [t.organizationId, t.ownerPartyId],
      foreignColumns: [parties.organizationId, parties.id],
    }),
    ...actorForeignKeys("property_ownerships", t),
  ],
);

/**
 * A period during which a unit is let to a household. ends_on is the exclusive
 * move-out date, so a same-day turnover does not overlap. Overlapping,
 * non-cancelled occupancies of one unit are rejected by an exclusion
 * constraint (see the security migration).
 */
export const occupancies = portfolio.table(
  "occupancies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on"),
    status: text("status", { enum: OCCUPANCY_STATUSES }).notNull().default("pending"),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("occupancies_org_id_key").on(t.organizationId, t.id),
    index("occupancies_unit_dates_idx").on(t.unitId, t.startsOn),
    check("occupancies_interval", sql`${t.endsOn} is null or ${t.endsOn} > ${t.startsOn}`),
    check("occupancies_status_check", sql`${t.status} in (${inList(OCCUPANCY_STATUSES)})`),
    check("occupancies_ended_has_end", sql`${t.status} <> 'ended' or ${t.endsOn} is not null`),
    foreignKey({
      name: "occupancies_unit_fk",
      columns: [t.organizationId, t.unitId],
      foreignColumns: [units.organizationId, units.id],
    }),
    ...actorForeignKeys("occupancies", t),
  ],
);

export const occupancyMembers = portfolio.table(
  "occupancy_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    occupancyId: uuid("occupancy_id").notNull(),
    partyId: uuid("party_id").notNull(),
    memberType: text("member_type", { enum: OCCUPANCY_MEMBER_TYPES }).notNull(),
    isPrimaryContact: boolean("is_primary_contact").notNull().default(false),
    /** Null means the member follows the occupancy dates. */
    startsOn: date("starts_on"),
    endsOn: date("ends_on"),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("occupancy_members_org_id_key").on(t.organizationId, t.id),
    unique("occupancy_members_occupancy_party_key").on(t.occupancyId, t.partyId),
    uniqueIndex("occupancy_members_one_primary_contact_idx")
      .on(t.occupancyId)
      .where(sql`${t.isPrimaryContact}`),
    index("occupancy_members_party_idx").on(t.organizationId, t.partyId),
    check("occupancy_members_type_check", sql`${t.memberType} in (${inList(OCCUPANCY_MEMBER_TYPES)})`),
    check(
      "occupancy_members_interval",
      sql`${t.startsOn} is null or ${t.endsOn} is null or ${t.endsOn} > ${t.startsOn}`,
    ),
    foreignKey({
      name: "occupancy_members_occupancy_fk",
      columns: [t.organizationId, t.occupancyId],
      foreignColumns: [occupancies.organizationId, occupancies.id],
    }),
    foreignKey({
      name: "occupancy_members_party_fk",
      columns: [t.organizationId, t.partyId],
      foreignColumns: [parties.organizationId, parties.id],
    }),
    ...actorForeignKeys("occupancy_members", t),
  ],
);
