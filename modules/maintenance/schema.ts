import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, foreignKey, index, pgSchema, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, parties, users } from "@/modules/identity/schema";
import { occupancies, properties, units } from "@/modules/portfolio/schema";

/**
 * Maintenance (spec 5, 7, 9): a request is the original issue as reported.
 * Work orders (the repair assignments) link to requests later; a request's
 * status is separate from any work order's.
 *
 * Like the portfolio schema, every table has UNIQUE (organization_id, id) and
 * children reference parents through composite keys that include
 * organization_id, so nothing can point at another organization's data.
 */
export const maintenance = pgSchema("maintenance");

export const REQUEST_CATEGORIES = [
  "plumbing",
  "electrical",
  "heating_cooling",
  "appliances",
  "doors_windows",
  "locks_keys",
  "pest_control",
  "roofing",
  "flooring",
  "walls_ceilings",
  "exterior",
  "landscaping",
  "snow_removal",
  "cleaning",
  "fire_safety",
  "other",
] as const;
export const REQUEST_PRIORITIES = ["low", "normal", "urgent", "emergency"] as const;
export const REQUEST_STATUSES = ["submitted", "reviewing", "in_progress", "on_hold", "completed", "closed", "cancelled", "declined"] as const;
export const REQUEST_SOURCES = ["tenant_portal", "phone", "email", "inspection", "preventive", "staff"] as const;
export const REQUEST_EVENT_TYPES = ["created", "status_changed", "priority_changed", "comment", "updated"] as const;
export const REQUEST_EVENT_VISIBILITIES = ["shared", "internal"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

const actorForeignKeys = (prefix: string, t: { createdBy: AnyPgColumn; updatedBy: AnyPgColumn }) => [
  foreignKey({ name: `${prefix}_created_by_fk`, columns: [t.createdBy], foreignColumns: [users.id] }),
  foreignKey({ name: `${prefix}_updated_by_fk`, columns: [t.updatedBy], foreignColumns: [users.id] }),
];

export const requests = maintenance.table(
  "requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    /** The occupancy the reporter belonged to; tenants only ever see their own occupancy's requests. */
    occupancyId: uuid("occupancy_id"),
    reporterUserId: uuid("reporter_user_id").references(() => users.id),
    reporterPartyId: uuid("reporter_party_id"),
    source: text("source").notNull(),
    category: text("category").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    /** What the reporter said; the assessed priority is set at triage. */
    reportedPriority: text("reported_priority").notNull(),
    priority: text("priority").notNull(),
    status: text("status").notNull().default("submitted"),
    entryPermitted: boolean("entry_permitted").notNull().default(false),
    petsPresent: boolean("pets_present").notNull().default(false),
    preferredTimes: text("preferred_times"),
    triagedAt: timestamp("triaged_at", { withTimezone: true }),
    triagedBy: uuid("triaged_by").references(() => users.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("requests_org_id_key").on(t.organizationId, t.id),
    unique("requests_org_reference_key").on(t.organizationId, t.reference),
    foreignKey({
      name: "requests_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "requests_unit_fk",
      columns: [t.organizationId, t.unitId],
      foreignColumns: [units.organizationId, units.id],
    }),
    foreignKey({
      name: "requests_occupancy_fk",
      columns: [t.organizationId, t.occupancyId],
      foreignColumns: [occupancies.organizationId, occupancies.id],
    }),
    foreignKey({
      name: "requests_reporter_party_fk",
      columns: [t.organizationId, t.reporterPartyId],
      foreignColumns: [parties.organizationId, parties.id],
    }),
    ...actorForeignKeys("requests", t),
    check("requests_category_check", sql`${t.category} in (${inList(REQUEST_CATEGORIES)})`),
    check("requests_reported_priority_check", sql`${t.reportedPriority} in (${inList(REQUEST_PRIORITIES)})`),
    check("requests_priority_check", sql`${t.priority} in (${inList(REQUEST_PRIORITIES)})`),
    check("requests_status_check", sql`${t.status} in (${inList(REQUEST_STATUSES)})`),
    check("requests_source_check", sql`${t.source} in (${inList(REQUEST_SOURCES)})`),
    check("requests_title_length", sql`char_length(btrim(${t.title})) between 1 and 120`),
    check("requests_description_length", sql`char_length(btrim(${t.description})) between 1 and 4000`),
    check("requests_preferred_times_length", sql`${t.preferredTimes} is null or char_length(${t.preferredTimes}) <= 500`),
    check("requests_occupancy_needs_unit", sql`${t.occupancyId} is null or ${t.unitId} is not null`),
    index("requests_org_status_idx").on(t.organizationId, t.status, t.createdAt),
    index("requests_property_idx").on(t.organizationId, t.propertyId, t.createdAt),
    index("requests_unit_idx").on(t.organizationId, t.unitId, t.category),
    index("requests_occupancy_idx").on(t.organizationId, t.occupancyId),
  ],
);

/** The request's timeline: every change and comment, in order. Shared entries are visible to the tenant. */
export const requestEvents = maintenance.table(
  "request_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    requestId: uuid("request_id").notNull(),
    eventType: text("event_type").notNull(),
    visibility: text("visibility").notNull(),
    body: text("body"),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("request_events_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "request_events_request_fk",
      columns: [t.organizationId, t.requestId],
      foreignColumns: [requests.organizationId, requests.id],
    }),
    check("request_events_type_check", sql`${t.eventType} in (${inList(REQUEST_EVENT_TYPES)})`),
    check("request_events_visibility_check", sql`${t.visibility} in (${inList(REQUEST_EVENT_VISIBILITIES)})`),
    check("request_events_body_length", sql`${t.body} is null or char_length(${t.body}) <= 4000`),
    index("request_events_request_idx").on(t.organizationId, t.requestId, t.createdAt),
  ],
);
