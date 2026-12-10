import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgSchema, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";
import { occupancies, properties, units } from "@/modules/portfolio/schema";
import { requests } from "@/modules/maintenance/schema";
import { files } from "@/modules/documents/schema";

/**
 * Inspections (spec 10, 12.1). A template is a checklist; every change makes
 * a new version, and an inspection copies the version's items into its own
 * results, so a finished inspection never changes when the template does.
 * Results are pass, issue, not applicable or pending, with condition, notes,
 * corrective action and a deadline; an issue can become a maintenance
 * request. Tenants see their own home's finished inspections and may agree
 * or disagree; nothing here decides deposit liability.
 */
export const inspectionsSchema = pgSchema("inspections");

export const INSPECTION_TYPES = ["move_in", "move_out", "routine", "safety", "annual", "post_repair", "pre_rental", "common_area", "custom"] as const;
export const TEMPLATE_STATUSES = ["active", "archived"] as const;
export const INSPECTION_STATUSES = ["scheduled", "in_progress", "completed", "cancelled"] as const;
export const RESULT_VALUES = ["pending", "pass", "issue", "na"] as const;
export const RESULT_CONDITIONS = ["good", "fair", "poor", "damaged"] as const;
export const OVERALL_CONDITIONS = ["excellent", "good", "fair", "poor"] as const;
export const TENANT_RESPONSES = ["agreed", "disagreed"] as const;
export const MAX_TEMPLATE_ITEMS = 200;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const inspectionTemplates = inspectionsSchema.table(
  "templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    inspectionType: text("inspection_type").notNull(),
    status: text("status").notNull().default("active"),
    currentVersion: smallint("current_version").notNull().default(1),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("templates_org_id_key").on(t.organizationId, t.id),
    foreignKey({ name: "templates_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "templates_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    check("templates_name_length", sql`char_length(btrim(${t.name})) between 1 and 120`),
    check("templates_type_check", sql`${t.inspectionType} in (${inList(INSPECTION_TYPES)})`),
    check("templates_status_check", sql`${t.status} in (${inList(TEMPLATE_STATUSES)})`),
    check("templates_version_check", sql`${t.currentVersion} >= 1`),
  ],
);

/** One saved state of a template's checklist. Insert-only. */
export const inspectionTemplateVersions = inspectionsSchema.table(
  "template_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    templateId: uuid("template_id").notNull(),
    version: smallint("version").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("template_versions_org_id_key").on(t.organizationId, t.id),
    unique("template_versions_number_key").on(t.templateId, t.version),
    foreignKey({ name: "template_versions_template_fk", columns: [t.organizationId, t.templateId], foreignColumns: [inspectionTemplates.organizationId, inspectionTemplates.id] }),
    check("template_versions_version_check", sql`${t.version} >= 1`),
  ],
);

/** The checklist lines of a version, in order, optionally grouped by section ("Kitchen"). Insert-only. */
export const inspectionTemplateItems = inspectionsSchema.table(
  "template_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    versionId: uuid("version_id").notNull(),
    position: smallint("position").notNull(),
    section: text("section"),
    label: text("label").notNull(),
  },
  (t) => [
    unique("template_items_position_key").on(t.versionId, t.position),
    foreignKey({ name: "template_items_version_fk", columns: [t.organizationId, t.versionId], foreignColumns: [inspectionTemplateVersions.organizationId, inspectionTemplateVersions.id] }),
    check("template_items_position_check", sql`${t.position} between 1 and ${sql.raw(String(MAX_TEMPLATE_ITEMS))}`),
    check("template_items_lengths", sql`char_length(btrim(${t.label})) between 1 and 200 and coalesce(char_length(${t.section}), 0) <= 80`),
  ],
);

export const inspections = inspectionsSchema.table(
  "inspections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    templateVersionId: uuid("template_version_id").notNull(),
    name: text("name").notNull(),
    inspectionType: text("inspection_type").notNull(),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    /** The household living there when it was scheduled, who may see and answer it once completed. */
    occupancyId: uuid("occupancy_id"),
    scheduledOn: date("scheduled_on").notNull(),
    status: text("status").notNull().default("scheduled"),
    inspectorUserId: uuid("inspector_user_id").references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    overallCondition: text("overall_condition"),
    summary: text("summary"),
    tenantResponse: text("tenant_response"),
    tenantComment: text("tenant_comment"),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    respondedBy: uuid("responded_by").references(() => users.id),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("inspections_org_id_key").on(t.organizationId, t.id),
    unique("inspections_org_reference_key").on(t.organizationId, t.reference),
    index("inspections_property_idx").on(t.organizationId, t.propertyId, t.status, t.scheduledOn),
    index("inspections_unit_idx").on(t.organizationId, t.unitId, t.inspectionType),
    foreignKey({ name: "inspections_version_fk", columns: [t.organizationId, t.templateVersionId], foreignColumns: [inspectionTemplateVersions.organizationId, inspectionTemplateVersions.id] }),
    foreignKey({ name: "inspections_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "inspections_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    foreignKey({ name: "inspections_occupancy_fk", columns: [t.organizationId, t.occupancyId], foreignColumns: [occupancies.organizationId, occupancies.id] }),
    foreignKey({ name: "inspections_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "inspections_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    check("inspections_name_length", sql`char_length(btrim(${t.name})) between 1 and 120`),
    check("inspections_type_check", sql`${t.inspectionType} in (${inList(INSPECTION_TYPES)})`),
    check("inspections_status_check", sql`${t.status} in (${inList(INSPECTION_STATUSES)})`),
    check("inspections_condition_check", sql`${t.overallCondition} is null or ${t.overallCondition} in (${inList(OVERALL_CONDITIONS)})`),
    check("inspections_response_check", sql`${t.tenantResponse} is null or ${t.tenantResponse} in (${inList(TENANT_RESPONSES)})`),
    check("inspections_completed_check", sql`(${t.status} = 'completed') = (${t.completedAt} is not null)`),
    check("inspections_response_pair", sql`(${t.tenantResponse} is null) = (${t.respondedAt} is null)`),
    check("inspections_occupancy_unit", sql`${t.occupancyId} is null or ${t.unitId} is not null`),
    check("inspections_text_lengths", sql`coalesce(char_length(${t.summary}), 0) <= 4000 and coalesce(char_length(${t.tenantComment}), 0) <= 2000`),
  ],
);

/** One checklist line of one inspection, copied from the template version when the inspection is created. */
export const inspectionResults = inspectionsSchema.table(
  "results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    inspectionId: uuid("inspection_id").notNull(),
    position: smallint("position").notNull(),
    section: text("section"),
    label: text("label").notNull(),
    result: text("result").notNull().default("pending"),
    condition: text("condition"),
    note: text("note"),
    /** Corrective action and its deadline, for issues. */
    action: text("action"),
    dueOn: date("due_on"),
    /** The maintenance request this issue became. */
    requestId: uuid("request_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
  },
  (t) => [
    unique("results_org_id_key").on(t.organizationId, t.id),
    unique("results_position_key").on(t.inspectionId, t.position),
    unique("results_request_key").on(t.requestId),
    foreignKey({ name: "results_inspection_fk", columns: [t.organizationId, t.inspectionId], foreignColumns: [inspections.organizationId, inspections.id] }),
    foreignKey({ name: "results_request_fk", columns: [t.organizationId, t.requestId], foreignColumns: [requests.organizationId, requests.id] }),
    check("results_value_check", sql`${t.result} in (${inList(RESULT_VALUES)})`),
    check("results_condition_check", sql`${t.condition} is null or ${t.condition} in (${inList(RESULT_CONDITIONS)})`),
    check("results_lengths", sql`char_length(btrim(${t.label})) between 1 and 200 and coalesce(char_length(${t.section}), 0) <= 80
      and coalesce(char_length(${t.note}), 0) <= 2000 and coalesce(char_length(${t.action}), 0) <= 2000`),
    check("results_request_issue", sql`${t.requestId} is null or ${t.result} = 'issue'`),
  ],
);

/** Photos of one checklist item. Insert-only: a photo stays with the record it documents. */
export const resultFiles = inspectionsSchema.table(
  "result_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    resultId: uuid("result_id").notNull(),
    fileId: uuid("file_id").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("result_files_file_key").on(t.organizationId, t.fileId),
    index("result_files_result_idx").on(t.organizationId, t.resultId),
    foreignKey({ name: "result_files_result_fk", columns: [t.organizationId, t.resultId], foreignColumns: [inspectionResults.organizationId, inspectionResults.id] }),
    foreignKey({ name: "result_files_file_fk", columns: [t.organizationId, t.fileId], foreignColumns: [files.organizationId, files.id] }),
  ],
);
