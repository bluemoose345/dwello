import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, numeric, pgSchema, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";
import { properties, units } from "@/modules/portfolio/schema";
import { assetItems } from "@/modules/assets/schema";
import { contractors } from "@/modules/contractors/schema";
import { REQUEST_CATEGORIES, REQUEST_PRIORITIES, workOrders } from "@/modules/maintenance/schema";

/**
 * Preventive maintenance (spec 10, 12.1). A schedule targets a property, a
 * unit or an asset and repeats on a fixed interval, in chosen months, or a set
 * time after the last one was done. The daily run turns each due date into one
 * occurrence (unique per schedule and date) and, when asked, a work order.
 */
export const preventive = pgSchema("preventive");

export const RECURRENCE_KINDS = ["interval", "seasonal", "after_completion"] as const;
export const INTERVAL_UNITS = ["day", "week", "month", "year"] as const;
export const SCHEDULE_STATUSES = ["active", "paused", "ended"] as const;
export const OCCURRENCE_STATUSES = ["open", "work_order", "done", "skipped"] as const;
export const MAX_LEAD_DAYS = 90;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const serviceSchedules = preventive.table(
  "service_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    assetId: uuid("asset_id"),
    name: text("name").notNull(),
    category: text("category").notNull(),
    priority: text("priority").notNull().default("normal"),
    /** One step per line; becomes the work order's scope. */
    checklist: text("checklist"),
    recurrence: text("recurrence").notNull(),
    intervalCount: smallint("interval_count").notNull().default(1),
    intervalUnit: text("interval_unit").notNull().default("year"),
    /** Months (1-12) for seasonal schedules, on the start date's day. */
    seasonMonths: smallint("season_months").array(),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on"),
    /** How many days before the due date the occurrence (and work order) is created. */
    leadDays: smallint("lead_days").notNull().default(14),
    contractorId: uuid("contractor_id"),
    estimate: numeric("estimate", { precision: 12, scale: 2 }),
    currency: text("currency").notNull(),
    /** Create the work order automatically, as the person who last saved the schedule. */
    autoWorkOrder: boolean("auto_work_order").notNull().default(false),
    status: text("status").notNull().default("active"),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("service_schedules_org_id_key").on(t.organizationId, t.id),
    index("service_schedules_property_idx").on(t.organizationId, t.propertyId, t.status),
    index("service_schedules_asset_idx").on(t.organizationId, t.assetId),
    foreignKey({ name: "service_schedules_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "service_schedules_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    foreignKey({ name: "service_schedules_asset_fk", columns: [t.organizationId, t.assetId], foreignColumns: [assetItems.organizationId, assetItems.id] }),
    foreignKey({ name: "service_schedules_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    foreignKey({ name: "service_schedules_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "service_schedules_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    check("service_schedules_name_length", sql`char_length(btrim(${t.name})) between 1 and 120`),
    check("service_schedules_checklist_length", sql`${t.checklist} is null or char_length(${t.checklist}) <= 4000`),
    check("service_schedules_category_check", sql`${t.category} in (${inList(REQUEST_CATEGORIES)})`),
    check("service_schedules_priority_check", sql`${t.priority} in (${inList(REQUEST_PRIORITIES)})`),
    check("service_schedules_recurrence_check", sql`${t.recurrence} in (${inList(RECURRENCE_KINDS)})`),
    check("service_schedules_unit_check", sql`${t.intervalUnit} in (${inList(INTERVAL_UNITS)})`),
    check("service_schedules_interval_check", sql`${t.intervalCount} between 1 and 120`),
    check(
      "service_schedules_season_check",
      sql`(${t.recurrence} = 'seasonal') = (${t.seasonMonths} is not null)
        and (${t.seasonMonths} is null or (cardinality(${t.seasonMonths}) between 1 and 12 and ${t.seasonMonths} <@ array[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]))`,
    ),
    check("service_schedules_dates_check", sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
    check("service_schedules_lead_check", sql`${t.leadDays} between 0 and ${sql.raw(String(MAX_LEAD_DAYS))}`),
    check("service_schedules_estimate_check", sql`${t.estimate} is null or ${t.estimate} >= 0`),
    check("service_schedules_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("service_schedules_status_check", sql`${t.status} in (${inList(SCHEDULE_STATUSES)})`),
  ],
);

/** One due date of a schedule. Unique per schedule and date, so a rerun never doubles up. */
export const serviceOccurrences = preventive.table(
  "service_occurrences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    scheduleId: uuid("schedule_id").notNull(),
    dueOn: date("due_on").notNull(),
    status: text("status").notNull().default("open"),
    workOrderId: uuid("work_order_id"),
    /** Set when marked done or skipped by hand; a work order's own completion counts too. */
    closedOn: date("closed_on"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
  },
  (t) => [
    unique("service_occurrences_org_id_key").on(t.organizationId, t.id),
    unique("service_occurrences_schedule_due_key").on(t.scheduleId, t.dueOn),
    unique("service_occurrences_work_order_key").on(t.workOrderId),
    index("service_occurrences_due_idx").on(t.organizationId, t.status, t.dueOn),
    foreignKey({ name: "service_occurrences_schedule_fk", columns: [t.organizationId, t.scheduleId], foreignColumns: [serviceSchedules.organizationId, serviceSchedules.id] }),
    check("service_occurrences_status_check", sql`${t.status} in (${inList(OCCURRENCE_STATUSES)})`),
    foreignKey({ name: "service_occurrences_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    check("service_occurrences_work_order_check", sql`${t.status} <> 'work_order' or ${t.workOrderId} is not null`),
    check("service_occurrences_closed_check", sql`(${t.status} in ('done', 'skipped')) = (${t.closedOn} is not null)`),
    check("service_occurrences_note_length", sql`${t.note} is null or char_length(${t.note}) <= 2000`),
  ],
);
