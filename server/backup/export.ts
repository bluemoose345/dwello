import "server-only";
import { sql } from "drizzle-orm";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, ORGANIZATION_TARGET, type AccessContext } from "@/server/authz/policy";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { objectStore } from "@/server/storage";

/**
 * Workspace backup (spec 13.2 backups, while the database plan has none):
 * one zip with every row of the workspace, table by table as JSON, plus every
 * stored file. Only Administrators (organization.export, organization-wide)
 * may download it, and each download is audited.
 *
 * Everything is read in one read-only, repeatable-read transaction as the
 * runtime role, so row level security still applies and all tables come from
 * the same moment. The zip is streamed as it is built.
 */

export const BACKUP_SCHEMAS = ["identity", "portfolio", "maintenance", "contractors", "documents", "messaging", "finance", "assets", "preventive", "inspections", "audit", "automation", "reference"] as const;

/** Shared catalogs, exported whole. */
export const CATALOGS = new Set(["identity.permissions", "identity.role_permissions", "identity.roles", "portfolio.property_types"]);
/** A person's own Google connection and calendar links: not workspace data. */
export const PERSONAL = new Set(["identity.google_connections", "identity.google_calendar_events"]);
/** Columns never exported. */
export const SECRET_COLUMNS = new Set(["identity.invitations.token_hash", "identity.email_changes.token_hash"]);

export function canExportWorkspace(context: AccessContext): boolean {
  return accessBasis(context, "organization.export", ORGANIZATION_TARGET) === "staff";
}

export interface BackupManifest {
  format: "dwello-backup";
  version: 1;
  exportedAt: string;
  organization: { id: string; slug: string; name: string };
  tables: { name: string; rows: number }[];
  files: { count: number; bytes: number; missing: string[] };
}

type TableInfo = { schema: string; table: string; columns: string[] };

/** Tables the runtime role can read in the business schemas, with the columns it can see. */
async function readableTables(tx: Transaction): Promise<TableInfo[]> {
  const result = await tx.execute<{ schema: string; table: string; columns: string[] }>(sql`
    select c.table_schema as schema, c.table_name as table, array_agg(c.column_name::text order by c.ordinal_position) as columns
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = any(${`{${BACKUP_SCHEMAS.join(",")}}`}::text[])
    group by c.table_schema, c.table_name
    order by c.table_schema, c.table_name`);
  return result.rows;
}

/** Which rows of a table belong in this workspace's backup; null skips the table. */
export function rowFilter(info: { schema: string; table: string; columns: string[] }, organizationId: string) {
  const name = `${info.schema}.${info.table}`;
  if (CATALOGS.has(name)) return sql`true`;
  if (PERSONAL.has(name)) return null;
  if (name === "identity.organizations") return sql`id = ${organizationId}::uuid`;
  const members = sql`(select m.user_id from identity.organization_memberships m where m.organization_id = ${organizationId}::uuid)`;
  if (name === "identity.users") return sql`id in ${members}`;
  if (name === "identity.user_profiles") return sql`user_id in ${members}`;
  if (info.columns.includes("organization_id")) return sql`organization_id = ${organizationId}::uuid`;
  return null;
}

/** JSON for a row: bytes as base64, everything else as node-postgres returns it. */
function jsonValue(_key: string, value: unknown): unknown {
  if (value && typeof value === "object" && "type" in value && (value as { type: unknown }).type === "Buffer" && "data" in value) {
    return Buffer.from((value as { data: number[] }).data).toString("base64");
  }
  return value;
}

const encoder = new TextEncoder();

/**
 * Builds the backup and hands each chunk of the zip to `write` as it is made.
 * Audits the download first (in its own transaction), then reads everything
 * in one snapshot.
 */
export async function writeWorkspaceBackup(context: AccessContext, write: (chunk: Uint8Array) => void, database?: Database): Promise<BackupManifest> {
  if (!canExportWorkspace(context)) throw new Error("Not allowed to export this workspace.");
  const organizationId = context.organization.id;
  await withScope(
    { userId: context.userId, organizationId },
    (tx) => recordAudit(tx, { organizationId, actorUserId: context.userId, action: "organization.exported", resourceType: "organization", resourceId: organizationId, outcome: "success", details: {} }),
    database,
  );

  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else write(chunk);
  });
  const addText = (name: string, text: string) => {
    const entry = new ZipDeflate(name, { level: 6 });
    zip.add(entry);
    entry.push(encoder.encode(text), true);
  };

  const manifest: BackupManifest = {
    format: "dwello-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    organization: { id: organizationId, slug: context.organization.slug, name: context.organization.name },
    tables: [],
    files: { count: 0, bytes: 0, missing: [] },
  };

  await withScope(
    { userId: context.userId, organizationId },
    async (tx) => {
      for (const info of await readableTables(tx)) {
        const filter = rowFilter(info, organizationId);
        if (!filter) continue;
        const name = `${info.schema}.${info.table}`;
        const columns = info.columns.filter((column) => !SECRET_COLUMNS.has(`${name}.${column}`));
        const list = sql.join(
          columns.map((column) => sql.identifier(column)),
          sql`, `,
        );
        const rows = (await tx.execute<Record<string, unknown>>(sql`select ${list} from ${sql.identifier(info.schema)}.${sql.identifier(info.table)} where ${filter}`)).rows;
        addText(`data/${name}.json`, JSON.stringify(rows, jsonValue, 1));
        manifest.tables.push({ name, rows: rows.length });
      }

      // Stored files (photos and documents), one at a time; thumbnails are left out (they are remade from the full file).
      const stored = await tx.execute<{ storage_key: string }>(sql`
        select storage_key from documents.files where organization_id = ${organizationId}::uuid order by created_at, id`);
      const store = objectStore();
      for (const { storage_key: key } of stored.rows) {
        const bytes = await store.get(key).catch(() => null);
        if (!bytes) {
          manifest.files.missing.push(key);
          continue;
        }
        const entry = new ZipPassThrough(`files/${key}`);
        zip.add(entry);
        entry.push(new Uint8Array(bytes), true);
        manifest.files.count += 1;
        manifest.files.bytes += bytes.byteLength;
      }
    },
    database,
    "snapshot",
  );

  addText("manifest.json", JSON.stringify(manifest, null, 2));
  zip.end();
  if (failure) throw failure;
  return manifest;
}

/** Recent backup downloads, newest first, for the Backup page. */
export async function recentBackups(tx: Transaction, context: AccessContext): Promise<{ at: Date; by: string | null }[]> {
  if (!canExportWorkspace(context)) return [];
  const result = await tx.execute<{ created_at: Date | string; display_name: string | null }>(sql`
    select a.occurred_at as created_at, up.display_name from audit.audit_logs a left join identity.user_profiles up on up.user_id = a.actor_user_id
    where a.organization_id = ${context.organization.id}::uuid and a.action = 'organization.exported'
    order by a.occurred_at desc limit 10`);
  return result.rows.map((row) => ({ at: new Date(row.created_at), by: row.display_name }));
}
