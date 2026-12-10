import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgSchema, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actorColumns, archiveColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";
import { occupancies, properties, units } from "@/modules/portfolio/schema";
import { contractors } from "@/modules/contractors/schema";

/**
 * Stored files (spec 11, 16). The bytes live in private object storage under
 * storage_key; this table holds what the app checked about them. Rows are
 * append-only. A file is reachable only through a typed link table (for
 * example maintenance.request_files), and every download checks that link's
 * record scope first.
 */
export const documents = pgSchema("documents");

export const FILE_KINDS = ["photo", "document"] as const;
export const FILE_CONTENT_TYPES = ["image/jpeg", "image/webp", "application/pdf"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const files = documents.table(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    /** Small preview stored next to the file; null when there is none. */
    thumbnailKey: text("thumbnail_key"),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    width: integer("width"),
    height: integer("height"),
    originalName: text("original_name"),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("files_org_id_key").on(t.organizationId, t.id),
    unique("files_storage_key_key").on(t.storageKey),
    check("files_kind_check", sql`${t.kind} in (${inList(FILE_KINDS)})`),
    check("files_content_type_check", sql`${t.contentType} in (${inList(FILE_CONTENT_TYPES)})`),
    check("files_byte_size_check", sql`${t.byteSize} > 0 and ${t.byteSize} <= 10485760`),
    check("files_sha256_check", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("files_original_name_length", sql`${t.originalName} is null or char_length(${t.originalName}) <= 200`),
  ],
);

export const DOCUMENT_CATEGORIES = ["lease", "lease_application", "insurance", "warranty", "manual", "inspection", "compliance", "contract", "quote", "invoice", "receipt", "other"] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];
export const DOCUMENT_AUDIENCES = ["owners", "tenants"] as const;
export type DocumentAudience = (typeof DOCUMENT_AUDIENCES)[number];

/**
 * A document (spec 11, 12.1): a titled record whose content is a series of
 * immutable versions. It may belong to a property (and a unit of it); without
 * one it is organization-wide and seen only by organization-wide staff.
 * Owners and tenants see a document only through an access grant.
 */
export const documentRecords = documents.table(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    title: text("title").notNull(),
    category: text("category").notNull(),
    propertyId: uuid("property_id"),
    unitId: uuid("unit_id"),
    currentVersion: integer("current_version").notNull(),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("documents_org_id_key").on(t.organizationId, t.id),
    index("documents_property_idx").on(t.organizationId, t.propertyId, t.createdAt),
    check("documents_title_length", sql`char_length(${t.title}) between 1 and 160`),
    check("documents_category_check", sql`${t.category} in (${inList(DOCUMENT_CATEGORIES)})`),
    check("documents_unit_needs_property", sql`${t.unitId} is null or ${t.propertyId} is not null`),
    check("documents_current_version_positive", sql`${t.currentVersion} > 0`),
    check("documents_archive_pair", sql`(${t.archivedAt} is null) = (${t.archivedBy} is null)`),
    foreignKey({ name: "documents_organization_fk", columns: [t.organizationId], foreignColumns: [organizations.id] }),
    foreignKey({ name: "documents_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "documents_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    foreignKey({ name: "documents_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "documents_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    foreignKey({ name: "documents_archived_by_fk", columns: [t.archivedBy], foreignColumns: [users.id] }),
  ],
);

/** One immutable version of a document; each points at its own stored file. */
export const documentVersions = documents.table(
  "document_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    documentId: uuid("document_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    fileId: uuid("file_id").notNull(),
    note: text("note"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("document_versions_org_id_key").on(t.organizationId, t.id),
    unique("document_versions_number_key").on(t.organizationId, t.documentId, t.versionNumber),
    unique("document_versions_file_key").on(t.organizationId, t.fileId),
    check("document_versions_number_positive", sql`${t.versionNumber} > 0`),
    check("document_versions_note_length", sql`${t.note} is null or char_length(${t.note}) <= 500`),
    foreignKey({ name: "document_versions_document_fk", columns: [t.organizationId, t.documentId], foreignColumns: [documentRecords.organizationId, documentRecords.id] }),
    foreignKey({ name: "document_versions_file_fk", columns: [t.organizationId, t.fileId], foreignColumns: [files.organizationId, files.id] }),
    foreignKey({ name: "document_versions_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
  ],
);

/**
 * Typed links from a document to the records it supports. Exactly one target
 * per row. Links to work orders, quotes, invoices, assets, asset models and inspections are
 * declared in security migrations (those schemas already depend on this one).
 */
export const documentLinks = documents.table(
  "document_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    documentId: uuid("document_id").notNull(),
    workOrderId: uuid("work_order_id"),
    quoteId: uuid("quote_id"),
    invoiceId: uuid("invoice_id"),
    contractorId: uuid("contractor_id"),
    assetId: uuid("asset_id"),
    inspectionId: uuid("inspection_id"),
    modelId: uuid("model_id"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("document_links_org_id_key").on(t.organizationId, t.id),
    unique("document_links_work_order_key").on(t.organizationId, t.documentId, t.workOrderId),
    unique("document_links_quote_key").on(t.organizationId, t.documentId, t.quoteId),
    unique("document_links_invoice_key").on(t.organizationId, t.documentId, t.invoiceId),
    unique("document_links_contractor_key").on(t.organizationId, t.documentId, t.contractorId),
    unique("document_links_asset_key").on(t.organizationId, t.documentId, t.assetId),
    unique("document_links_inspection_key").on(t.organizationId, t.documentId, t.inspectionId),
    unique("document_links_model_key").on(t.organizationId, t.documentId, t.modelId),
    index("document_links_work_order_idx").on(t.organizationId, t.workOrderId),
    index("document_links_quote_idx").on(t.organizationId, t.quoteId),
    index("document_links_invoice_idx").on(t.organizationId, t.invoiceId),
    index("document_links_contractor_idx").on(t.organizationId, t.contractorId),
    index("document_links_asset_idx").on(t.organizationId, t.assetId),
    index("document_links_inspection_idx").on(t.organizationId, t.inspectionId),
    index("document_links_model_idx").on(t.organizationId, t.modelId),
    check("document_links_one_target", sql`num_nonnulls(${t.workOrderId}, ${t.quoteId}, ${t.invoiceId}, ${t.contractorId}, ${t.assetId}, ${t.inspectionId}, ${t.modelId}) = 1`),
    foreignKey({ name: "document_links_document_fk", columns: [t.organizationId, t.documentId], foreignColumns: [documentRecords.organizationId, documentRecords.id] }),
    foreignKey({ name: "document_links_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    foreignKey({ name: "document_links_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
  ],
);

/**
 * Who outside the staff may see a document. Owners: the property's current
 * owners. Tenants: the household of one occupancy, fixed when the grant is
 * made, so a later household never inherits it. Revoking stamps the row.
 */
export const documentAccessGrants = documents.table(
  "document_access_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    documentId: uuid("document_id").notNull(),
    audience: text("audience").notNull(),
    occupancyId: uuid("occupancy_id"),
    grantedBy: uuid("granted_by"),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    revokedBy: uuid("revoked_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    unique("document_access_grants_org_id_key").on(t.organizationId, t.id),
    uniqueIndex("document_access_grants_active_idx").on(t.organizationId, t.documentId, t.audience).where(sql`${t.revokedAt} is null`),
    check("document_access_grants_audience_check", sql`${t.audience} in (${inList(DOCUMENT_AUDIENCES)})`),
    check("document_access_grants_occupancy", sql`(${t.audience} = 'tenants') = (${t.occupancyId} is not null)`),
    check("document_access_grants_revoke_pair", sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
    foreignKey({ name: "document_access_grants_document_fk", columns: [t.organizationId, t.documentId], foreignColumns: [documentRecords.organizationId, documentRecords.id] }),
    foreignKey({ name: "document_access_grants_occupancy_fk", columns: [t.organizationId, t.occupancyId], foreignColumns: [occupancies.organizationId, occupancies.id] }),
    foreignKey({ name: "document_access_grants_granted_by_fk", columns: [t.grantedBy], foreignColumns: [users.id] }),
    foreignKey({ name: "document_access_grants_revoked_by_fk", columns: [t.revokedBy], foreignColumns: [users.id] }),
  ],
);
