import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, numeric, pgSchema, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";
import { properties, units } from "@/modules/portfolio/schema";
import { files } from "@/modules/documents/schema";

/**
 * Asset register and warranties (spec 10, 12.1). An asset sits at a property
 * (and optionally a unit and a named spot such as "Basement"). Condition,
 * operational status, warranty and service are kept apart. Nothing is
 * overwritten without a trace: every change of place, condition or status is
 * an asset event, and a retired asset keeps its link to what replaced it.
 */
export const assets = pgSchema("assets");

export const ASSET_CATEGORIES = [
  "hvac",
  "plumbing",
  "appliances",
  "electrical",
  "safety",
  "security",
  "structure",
  "exterior",
  "mechanical",
  "recreation",
  "furnishings",
  "utilities",
] as const;
export const ASSET_CONDITIONS = ["excellent", "good", "fair", "poor", "failed"] as const;
export const ASSET_STATUSES = ["in_service", "out_of_service", "retired"] as const;
export const ASSET_EVENT_TYPES = ["created", "updated", "moved", "condition_changed", "status_changed", "retired", "warranty_added", "claim_added", "claim_updated", "linked", "unlinked", "replacement_planned"] as const;
export const WARRANTY_COVERAGES = ["parts", "labour", "parts_and_labour"] as const;
export const CLAIM_STATUSES = ["open", "approved", "denied", "paid"] as const;
export const REPLACEMENT_CONFIDENCES = ["high", "medium", "low"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const money = (name: string) => numeric(name, { precision: 12, scale: 2 });

/**
 * Shared model specifications (spec 10): one row per manufacturer and model,
 * organization-wide. Assets join their model by the same manufacturer and
 * model text (case and spacing ignored), so the specifications and manuals
 * filed against the model show on every asset of that model.
 */
export const assetModels = assets.table(
  "asset_models",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    category: text("category").notNull(),
    manufacturer: text("manufacturer").notNull(),
    model: text("model").notNull(),
    expectedLifeYears: integer("expected_life_years"),
    replacementCost: money("replacement_cost"),
    currency: text("currency").notNull(),
    specifications: text("specifications"),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("asset_models_org_id_key").on(t.organizationId, t.id),
    uniqueIndex("asset_models_name_key").on(t.organizationId, sql`lower(btrim(${t.manufacturer}))`, sql`lower(btrim(${t.model}))`),
    foreignKey({ name: "asset_models_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "asset_models_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    check("asset_models_category_check", sql`${t.category} in (${inList(ASSET_CATEGORIES)})`),
    check("asset_models_name_lengths", sql`char_length(btrim(${t.manufacturer})) between 1 and 120 and char_length(btrim(${t.model})) between 1 and 120`),
    check("asset_models_specifications_length", sql`${t.specifications} is null or char_length(${t.specifications}) <= 4000`),
    check("asset_models_life_check", sql`${t.expectedLifeYears} is null or ${t.expectedLifeYears} between 1 and 100`),
    check("asset_models_cost_check", sql`coalesce(${t.replacementCost}, 0) >= 0`),
    check("asset_models_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const assetItems = assets.table(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    /** Where in the property or unit, e.g. "Basement" or "Kitchen". */
    location: text("location"),
    category: text("category").notNull(),
    name: text("name").notNull(),
    manufacturer: text("manufacturer"),
    model: text("model"),
    serialNumber: text("serial_number"),
    installedOn: date("installed_on"),
    purchaseCost: money("purchase_cost"),
    installer: text("installer"),
    condition: text("condition").notNull().default("good"),
    status: text("status").notNull().default("in_service"),
    expectedLifeYears: integer("expected_life_years"),
    replacementCost: money("replacement_cost"),
    currency: text("currency").notNull(),
    notes: text("notes"),
    retiredOn: date("retired_on"),
    replacedById: uuid("replaced_by_id"),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("assets_org_id_key").on(t.organizationId, t.id),
    unique("assets_org_reference_key").on(t.organizationId, t.reference),
    index("assets_property_idx").on(t.organizationId, t.propertyId, t.status),
    index("assets_unit_idx").on(t.organizationId, t.unitId),
    foreignKey({ name: "assets_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "assets_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    foreignKey({ name: "assets_replaced_by_fk", columns: [t.organizationId, t.replacedById], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "assets_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "assets_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    check("assets_category_check", sql`${t.category} in (${inList(ASSET_CATEGORIES)})`),
    check("assets_condition_check", sql`${t.condition} in (${inList(ASSET_CONDITIONS)})`),
    check("assets_status_check", sql`${t.status} in (${inList(ASSET_STATUSES)})`),
    check("assets_name_length", sql`char_length(btrim(${t.name})) between 1 and 120`),
    check("assets_location_length", sql`${t.location} is null or char_length(${t.location}) <= 120`),
    check("assets_text_lengths", sql`coalesce(char_length(${t.manufacturer}), 0) <= 120 and coalesce(char_length(${t.model}), 0) <= 120
      and coalesce(char_length(${t.serialNumber}), 0) <= 120 and coalesce(char_length(${t.installer}), 0) <= 200 and coalesce(char_length(${t.notes}), 0) <= 4000`),
    check("assets_costs_check", sql`coalesce(${t.purchaseCost}, 0) >= 0 and coalesce(${t.replacementCost}, 0) >= 0`),
    check("assets_life_check", sql`${t.expectedLifeYears} is null or ${t.expectedLifeYears} between 1 and 100`),
    check("assets_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("assets_retired_check", sql`(${t.status} = 'retired') = (${t.retiredOn} is not null)`),
    check("assets_not_self_replaced", sql`${t.replacedById} is null or ${t.replacedById} <> ${t.id}`),
  ],
);

/** History of an asset: every move, condition, status, warranty and link change. Insert-only. */
export const assetEvents = assets.table(
  "asset_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    assetId: uuid("asset_id").notNull(),
    eventType: text("event_type").notNull(),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    body: text("body"),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("asset_events_asset_idx").on(t.organizationId, t.assetId, t.createdAt),
    foreignKey({ name: "asset_events_asset_fk", columns: [t.organizationId, t.assetId], foreignColumns: [assetItems.organizationId, assetItems.id] }),
    check("asset_events_type_check", sql`${t.eventType} in (${inList(ASSET_EVENT_TYPES)})`),
    check("asset_events_lengths", sql`coalesce(char_length(${t.fromValue}), 0) <= 300 and coalesce(char_length(${t.toValue}), 0) <= 300 and coalesce(char_length(${t.body}), 0) <= 2000`),
  ],
);

export const warranties = assets.table(
  "warranties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    assetId: uuid("asset_id").notNull(),
    provider: text("provider").notNull(),
    coverage: text("coverage").notNull(),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on").notNull(),
    registrationNumber: text("registration_number"),
    /** Exclusions and how to claim. */
    terms: text("terms"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("warranties_org_id_key").on(t.organizationId, t.id),
    index("warranties_asset_idx").on(t.organizationId, t.assetId, t.endsOn),
    foreignKey({ name: "warranties_asset_fk", columns: [t.organizationId, t.assetId], foreignColumns: [assetItems.organizationId, assetItems.id] }),
    check("warranties_coverage_check", sql`${t.coverage} in (${inList(WARRANTY_COVERAGES)})`),
    check("warranties_dates_check", sql`${t.endsOn} >= ${t.startsOn}`),
    check("warranties_lengths", sql`char_length(btrim(${t.provider})) between 1 and 200 and coalesce(char_length(${t.registrationNumber}), 0) <= 120 and coalesce(char_length(${t.terms}), 0) <= 4000`),
  ],
);

export const warrantyClaims = assets.table(
  "warranty_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    warrantyId: uuid("warranty_id").notNull(),
    workOrderId: uuid("work_order_id"),
    claimedOn: date("claimed_on").notNull(),
    status: text("status").notNull().default("open"),
    amount: money("amount"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("warranty_claims_warranty_idx").on(t.organizationId, t.warrantyId, t.claimedOn),
    foreignKey({ name: "warranty_claims_warranty_fk", columns: [t.organizationId, t.warrantyId], foreignColumns: [warranties.organizationId, warranties.id] }),
    check("warranty_claims_status_check", sql`${t.status} in (${inList(CLAIM_STATUSES)})`),
    check("warranty_claims_amount_check", sql`${t.amount} is null or ${t.amount} >= 0`),
    check("warranty_claims_note_length", sql`${t.note} is null or char_length(${t.note}) <= 2000`),
  ],
);

/** Which assets a work order is about (spec 12.1 work_order_assets). Unlinking stamps removed_at; rows stay. */
export const workOrderAssets = assets.table(
  "work_order_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workOrderId: uuid("work_order_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedBy: uuid("removed_by").references((): AnyPgColumn => users.id),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("work_order_assets_key").on(t.organizationId, t.workOrderId, t.assetId).where(sql`${t.removedAt} is null`),
    check("work_order_assets_removed_pair", sql`(${t.removedAt} is null) = (${t.removedBy} is null)`),
    index("work_order_assets_asset_idx").on(t.organizationId, t.assetId),
    foreignKey({ name: "work_order_assets_asset_fk", columns: [t.organizationId, t.assetId], foreignColumns: [assetItems.organizationId, assetItems.id] }),
  ],
);

/** Photos of an asset (nameplate, condition). Insert-only. */
export const assetFiles = assets.table(
  "asset_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    assetId: uuid("asset_id").notNull(),
    fileId: uuid("file_id").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("asset_files_file_key").on(t.organizationId, t.fileId),
    index("asset_files_asset_idx").on(t.organizationId, t.assetId),
    foreignKey({ name: "asset_files_asset_fk", columns: [t.organizationId, t.assetId], foreignColumns: [assetItems.organizationId, assetItems.id] }),
    foreignKey({ name: "asset_files_file_fk", columns: [t.organizationId, t.fileId], foreignColumns: [files.organizationId, files.id] }),
  ],
);

/**
 * Replacement plans (spec 12.1 asset_replacement_plans): the year, estimate and
 * confidence staff expect for replacing an asset. Insert-only: the latest row
 * is the plan, earlier rows are how it changed.
 */
export const replacementPlans = assets.table(
  "replacement_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    assetId: uuid("asset_id").notNull(),
    plannedYear: integer("planned_year").notNull(),
    estimate: money("estimate"),
    confidence: text("confidence").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("replacement_plans_asset_idx").on(t.organizationId, t.assetId, t.createdAt),
    foreignKey({ name: "replacement_plans_asset_fk", columns: [t.organizationId, t.assetId], foreignColumns: [assetItems.organizationId, assetItems.id] }),
    check("replacement_plans_year_check", sql`${t.plannedYear} between 2000 and 2200`),
    check("replacement_plans_estimate_check", sql`${t.estimate} is null or ${t.estimate} >= 0`),
    check("replacement_plans_confidence_check", sql`${t.confidence} in (${inList(REPLACEMENT_CONFIDENCES)})`),
    check("replacement_plans_note_length", sql`${t.note} is null or char_length(${t.note}) <= 2000`),
  ],
);
