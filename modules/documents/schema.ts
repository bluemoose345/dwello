import { sql } from "drizzle-orm";
import { check, integer, pgSchema, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";

/**
 * Stored files (spec 11, 16). The bytes live in private object storage under
 * storage_key; this table holds what the app checked about them. Rows are
 * append-only. A file is reachable only through a typed link table (for
 * example maintenance.request_files), and every download checks that link's
 * record scope first.
 */
export const documents = pgSchema("documents");

export const FILE_KINDS = ["photo"] as const;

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
    check("files_kind_check", sql`${t.kind} in ('photo')`),
    check("files_content_type_check", sql`${t.contentType} in ('image/jpeg')`),
    check("files_byte_size_check", sql`${t.byteSize} > 0 and ${t.byteSize} <= 10485760`),
    check("files_sha256_check", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("files_original_name_length", sql`${t.originalName} is null or char_length(${t.originalName}) <= 200`),
  ],
);
