import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, date, foreignKey, index, numeric, pgSchema, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, parties, users } from "@/modules/identity/schema";
import { occupancies, properties, units } from "@/modules/portfolio/schema";
import { contractorContacts, contractors } from "@/modules/contractors/schema";
import { files } from "@/modules/documents/schema";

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

// ---------------------------------------------------------------------------
// Work orders (spec 5): the repair assignment. Its operational status is
// separate from the request's; many requests may share one work order and
// one request may need several.
// ---------------------------------------------------------------------------

export const WORK_ORDER_STATUSES = [
  "draft",
  "awaiting_quote",
  "awaiting_authorization",
  "authorized",
  "assigned",
  "scheduled",
  "in_progress",
  "completed",
  "verified",
  "closed",
  "on_hold",
  "cancelled",
  "reopened",
] as const;
export const WORK_ORDER_EVENT_TYPES = [
  "created",
  "status_changed",
  "priority_changed",
  "assigned",
  "request_linked",
  "note",
  "updated",
  "quote_requested",
  "quote_received",
  "quote_selected",
  "quote_declined",
  "authorized",
  "approval_requested",
  "approval_approved",
  "approval_declined",
  "approval_info_requested",
  "approval_withdrawn",
  "change_order_added",
  "invoice_recorded",
] as const;

export const workOrders = maintenance.table(
  "work_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    category: text("category").notNull(),
    title: text("title").notNull(),
    /** Scope of work, for staff and the contractor. */
    description: text("description").notNull(),
    priority: text("priority").notNull(),
    status: text("status").notNull().default("draft"),
    contractorId: uuid("contractor_id"),
    contractorContactId: uuid("contractor_contact_id"),
    targetDate: date("target_date"),
    accessNotes: text("access_notes"),
    /** Recorded by hand or from an imported work list; invoices remain the formal charge. */
    startedOn: date("started_on"),
    estimatedCost: numeric("estimated_cost", { precision: 12, scale: 2 }),
    actualCost: numeric("actual_cost", { precision: 12, scale: 2 }),
    authorizedAt: timestamp("authorized_at", { withTimezone: true }),
    authorizedBy: uuid("authorized_by").references(() => users.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verifiedBy: uuid("verified_by").references(() => users.id),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("work_orders_org_id_key").on(t.organizationId, t.id),
    unique("work_orders_org_reference_key").on(t.organizationId, t.reference),
    foreignKey({
      name: "work_orders_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "work_orders_unit_fk",
      columns: [t.organizationId, t.unitId],
      foreignColumns: [units.organizationId, units.id],
    }),
    foreignKey({
      name: "work_orders_contractor_fk",
      columns: [t.organizationId, t.contractorId],
      foreignColumns: [contractors.organizationId, contractors.id],
    }),
    foreignKey({
      name: "work_orders_contact_fk",
      columns: [t.organizationId, t.contractorContactId],
      foreignColumns: [contractorContacts.organizationId, contractorContacts.id],
    }),
    ...actorForeignKeys("work_orders", t),
    check("work_orders_category_check", sql`${t.category} in (${inList(REQUEST_CATEGORIES)})`),
    check("work_orders_priority_check", sql`${t.priority} in (${inList(REQUEST_PRIORITIES)})`),
    check("work_orders_status_check", sql`${t.status} in (${inList(WORK_ORDER_STATUSES)})`),
    check("work_orders_title_length", sql`char_length(btrim(${t.title})) between 1 and 120`),
    check("work_orders_description_length", sql`char_length(btrim(${t.description})) between 1 and 4000`),
    check("work_orders_access_notes_length", sql`${t.accessNotes} is null or char_length(${t.accessNotes}) <= 1000`),
    check("work_orders_costs_check", sql`coalesce(${t.estimatedCost}, 0) >= 0 and coalesce(${t.actualCost}, 0) >= 0`),
    check("work_orders_contact_needs_contractor", sql`${t.contractorContactId} is null or ${t.contractorId} is not null`),
    check(
      "work_orders_assigned_has_contractor",
      sql`${t.status} not in ('assigned', 'scheduled', 'in_progress', 'completed', 'verified') or ${t.contractorId} is not null`,
    ),
    index("work_orders_org_status_idx").on(t.organizationId, t.status, t.createdAt),
    index("work_orders_property_idx").on(t.organizationId, t.propertyId, t.createdAt),
    index("work_orders_contractor_idx").on(t.organizationId, t.contractorId),
  ],
);

/** Which requests a work order addresses (many to many). */
export const workOrderRequests = maintenance.table(
  "work_order_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workOrderId: uuid("work_order_id").notNull(),
    requestId: uuid("request_id").notNull(),
    linkedBy: uuid("linked_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("work_order_requests_org_id_key").on(t.organizationId, t.id),
    unique("work_order_requests_pair_key").on(t.organizationId, t.workOrderId, t.requestId),
    foreignKey({
      name: "work_order_requests_work_order_fk",
      columns: [t.organizationId, t.workOrderId],
      foreignColumns: [workOrders.organizationId, workOrders.id],
    }),
    foreignKey({
      name: "work_order_requests_request_fk",
      columns: [t.organizationId, t.requestId],
      foreignColumns: [requests.organizationId, requests.id],
    }),
    index("work_order_requests_request_idx").on(t.organizationId, t.requestId),
  ],
);

/** Work order history and internal notes (staff only). */
export const workOrderEvents = maintenance.table(
  "work_order_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workOrderId: uuid("work_order_id").notNull(),
    eventType: text("event_type").notNull(),
    body: text("body"),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("work_order_events_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "work_order_events_work_order_fk",
      columns: [t.organizationId, t.workOrderId],
      foreignColumns: [workOrders.organizationId, workOrders.id],
    }),
    check("work_order_events_type_check", sql`${t.eventType} in (${inList(WORK_ORDER_EVENT_TYPES)})`),
    check("work_order_events_body_length", sql`${t.body} is null or char_length(${t.body}) <= 4000`),
    check("work_order_events_value_length", sql`coalesce(char_length(${t.fromValue}), 0) <= 200 and coalesce(char_length(${t.toValue}), 0) <= 200`),
    index("work_order_events_work_order_idx").on(t.organizationId, t.workOrderId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Appointments (spec 5, 9): contractor visits for a work order. The visit's
// own status is separate from the tenant's response, so a reschedule by staff
// can reset the response without losing the visit's history.
// ---------------------------------------------------------------------------

export const APPOINTMENT_STATUSES = ["scheduled", "completed", "missed", "cancelled"] as const;
export const APPOINTMENT_RESPONSES = ["pending", "confirmed", "reschedule_requested"] as const;
export const APPOINTMENT_EVENT_TYPES = [
  "scheduled",
  "rescheduled",
  "confirmed",
  "reschedule_requested",
  "completed",
  "missed",
  "cancelled",
  "contractor_confirmed",
  "contractor_reschedule_requested",
] as const;

export const appointments = maintenance.table(
  "appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workOrderId: uuid("work_order_id").notNull(),
    contractorId: uuid("contractor_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("scheduled"),
    tenantResponse: text("tenant_response").notNull().default("pending"),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    respondedBy: uuid("responded_by").references(() => users.id),
    /** The contractor's own reply in the contractor portal; a move asks both sides again. */
    contractorResponse: text("contractor_response").notNull().default("pending"),
    contractorRespondedAt: timestamp("contractor_responded_at", { withTimezone: true }),
    contractorRespondedBy: uuid("contractor_responded_by").references(() => users.id),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("appointments_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "appointments_work_order_fk",
      columns: [t.organizationId, t.workOrderId],
      foreignColumns: [workOrders.organizationId, workOrders.id],
    }),
    foreignKey({
      name: "appointments_contractor_fk",
      columns: [t.organizationId, t.contractorId],
      foreignColumns: [contractors.organizationId, contractors.id],
    }),
    ...actorForeignKeys("appointments", t),
    check("appointments_status_check", sql`${t.status} in (${inList(APPOINTMENT_STATUSES)})`),
    check("appointments_response_check", sql`${t.tenantResponse} in (${inList(APPOINTMENT_RESPONSES)})`),
    check("appointments_contractor_response_check", sql`${t.contractorResponse} in (${inList(APPOINTMENT_RESPONSES)})`),
    // 25 hours: an all-day visit on the day clocks fall back runs midnight to midnight.
    check("appointments_window_check", sql`${t.endsAt} > ${t.startsAt} and ${t.endsAt} - ${t.startsAt} <= interval '25 hours'`),
    index("appointments_org_start_idx").on(t.organizationId, t.startsAt),
    index("appointments_work_order_idx").on(t.organizationId, t.workOrderId),
    index("appointments_contractor_idx").on(t.organizationId, t.contractorId, t.startsAt),
  ],
);

/** Appointment history: who scheduled, moved, confirmed or cancelled a visit. */
export const appointmentEvents = maintenance.table(
  "appointment_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    appointmentId: uuid("appointment_id").notNull(),
    eventType: text("event_type").notNull(),
    body: text("body"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("appointment_events_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "appointment_events_appointment_fk",
      columns: [t.organizationId, t.appointmentId],
      foreignColumns: [appointments.organizationId, appointments.id],
    }),
    check("appointment_events_type_check", sql`${t.eventType} in (${inList(APPOINTMENT_EVENT_TYPES)})`),
    check("appointment_events_body_length", sql`${t.body} is null or char_length(${t.body}) <= 1000`),
    index("appointment_events_appointment_idx").on(t.organizationId, t.appointmentId, t.createdAt),
  ],
);

/** Photos attached to a request (typed link to documents.files). */
export const requestFiles = maintenance.table(
  "request_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    requestId: uuid("request_id").notNull(),
    fileId: uuid("file_id").notNull(),
    visibility: text("visibility").notNull().default("shared"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("request_files_org_id_key").on(t.organizationId, t.id),
    unique("request_files_file_key").on(t.organizationId, t.fileId),
    foreignKey({
      name: "request_files_request_fk",
      columns: [t.organizationId, t.requestId],
      foreignColumns: [requests.organizationId, requests.id],
    }),
    foreignKey({
      name: "request_files_file_fk",
      columns: [t.organizationId, t.fileId],
      foreignColumns: [files.organizationId, files.id],
    }),
    check("request_files_visibility_check", sql`${t.visibility} in ('shared', 'internal')`),
    index("request_files_request_idx").on(t.organizationId, t.requestId, t.createdAt),
  ],
);
