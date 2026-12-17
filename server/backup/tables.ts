import "server-only";
import { sql } from "drizzle-orm";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, ORGANIZATION_TARGET, type AccessContext } from "@/server/authz/policy";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { WorkbookWriter } from "@/server/files/xlsx-write";
import { BACKUP_SCHEMAS, PERSONAL, SECRET_COLUMNS, canExportWorkspace, rowFilter } from "@/server/backup/export";

/**
 * Data tables: every table of the workspace as an Excel sheet, one table or
 * all of them in one workbook, and the list of tables that can be imported
 * back (server/backup/table-import.ts). Administrators only: exporting needs
 * organization.export and importing organization.import, both held
 * organization-wide.
 *
 * Everything runs as the runtime role, so row level security and the
 * database's column privileges decide what can be read and written.
 */

export function canImportTables(context: AccessContext): boolean {
  return canExportWorkspace(context) && accessBasis(context, "organization.import", ORGANIZATION_TARGET) === "staff";
}

/**
 * Tables that are only exported. Sign-ins, roles and access, the audit trail,
 * queued emails, notifications and messages between people, stored files,
 * history entries and sign-offs (who approved, authorized or verified what)
 * are written by the app's own steps, never from a spreadsheet.
 */
const EXPORT_ONLY_SCHEMAS = new Set(["identity", "audit", "reference"]);
const IMPORTABLE_IN_EXPORT_ONLY_SCHEMAS = new Set(["identity.parties"]);
const EXPORT_ONLY = new Set([
  "automation.outbox_events",
  "automation.reminders",
  "messaging.notifications",
  "messaging.messages",
  "messaging.conversations",
  "messaging.conversation_participants",
  "documents.files",
  "documents.document_versions",
  "maintenance.request_events",
  "maintenance.work_order_events",
  "maintenance.appointment_events",
  "assets.asset_events",
  "finance.approval_decisions",
  "finance.work_authorizations",
  "finance.invoice_verifications",
]);

/** Columns the importer fills itself; a file's values for them are ignored. */
export const SYSTEM_COLUMNS = new Set(["organization_id", "created_at", "created_by", "updated_at", "updated_by", "row_version"]);

/** Reference numbers (PROP-000001 ...) given to new rows that have none. */
export const REFERENCE_TYPES: Record<string, string> = {
  "portfolio.properties": "PROP",
  "maintenance.requests": "MR",
  "maintenance.work_orders": "WO",
  "finance.quotes": "QT",
  "finance.approval_requests": "APR",
  "finance.invoices": "INV",
  "assets.assets": "AST",
  "inspections.inspections": "INS",
  "contractors.contractors": "CTR",
};

/** Areas in the order the Data page lists them: everyday records first, accounts and the audit trail last. */
const AREAS: [schema: string, label: string][] = [
  ["portfolio", "Portfolio"],
  ["maintenance", "Maintenance"],
  ["contractors", "Contractors"],
  ["finance", "Finance"],
  ["assets", "Assets"],
  ["preventive", "Preventive"],
  ["inspections", "Inspections"],
  ["documents", "Documents"],
  ["messaging", "Messages"],
  ["automation", "Automation"],
  ["identity", "People"],
  ["audit", "Audit"],
  ["reference", "Reference"],
];
const AREA_ORDER = AREAS.map(([schema]) => schema);
const AREA_LABELS = new Map(AREAS);

export interface TableColumn {
  name: string;
  /** Full type name for casts, e.g. "numeric(12,2)" or "text[]". */
  type: string;
  /** pg_type.typcategory: N numeric, D date/time, B boolean, S text ... */
  category: string;
  notNull: boolean;
  key: boolean;
  canInsert: boolean;
  canUpdate: boolean;
}

export interface DataTableInfo {
  /** "schema.table", the id used in links. */
  name: string;
  schema: string;
  table: string;
  label: string;
  area: string;
  columns: TableColumn[];
  /** Primary key columns other than organization_id: how imported rows find existing ones. */
  keyColumns: string[];
  importable: boolean;
}

type ColumnRow = {
  schema: string;
  table: string;
  column: string;
  type: string;
  category: string;
  not_null: boolean;
  generated: boolean;
  key: boolean;
  can_insert: boolean;
  can_update: boolean;
};

export function tableLabel(table: string): string {
  return table
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Every exported table of the business schemas with the columns this role can read, in area order. */
export async function describeTables(tx: Transaction): Promise<DataTableInfo[]> {
  const result = await tx.execute<ColumnRow>(sql`
    select n.nspname as schema, c.relname as table, a.attname as column,
      format_type(a.atttypid, a.atttypmod) as type, t.typcategory as category, a.attnotnull as not_null,
      a.attgenerated <> '' as generated, coalesce(a.attnum = any(i.indkey), false) as key,
      has_column_privilege(c.oid, a.attnum, 'INSERT') as can_insert, has_column_privilege(c.oid, a.attnum, 'UPDATE') as can_update
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    join pg_type t on t.oid = a.atttypid
    left join pg_index i on i.indrelid = c.oid and i.indisprimary
    where c.relkind = 'r' and n.nspname = any(${`{${BACKUP_SCHEMAS.join(",")}}`}::text[])
      and has_column_privilege(c.oid, a.attnum, 'SELECT')
    order by n.nspname, c.relname, a.attnum`);

  const tables = new Map<string, DataTableInfo>();
  for (const row of result.rows) {
    const name = `${row.schema}.${row.table}`;
    if (PERSONAL.has(name) || SECRET_COLUMNS.has(`${name}.${row.column}`) || row.type === "bytea") continue;
    let info = tables.get(name);
    if (!info) {
      info = { name, schema: row.schema, table: row.table, label: tableLabel(row.table), area: AREA_LABELS.get(row.schema) ?? tableLabel(row.schema), columns: [], keyColumns: [], importable: false };
      tables.set(name, info);
    }
    info.columns.push({
      name: row.column,
      type: row.type,
      category: row.category,
      notNull: row.not_null,
      key: row.key,
      canInsert: row.can_insert && !row.generated,
      canUpdate: row.can_update && !row.generated,
    });
  }

  const rank = (schema: string) => (AREA_ORDER.includes(schema) ? AREA_ORDER.indexOf(schema) : AREA_ORDER.length);
  return [...tables.values()]
    .map((info) => {
      const scoped = info.columns.some((column) => column.name === "organization_id");
      info.keyColumns = info.columns.filter((column) => column.key && column.name !== "organization_id").map((column) => column.name);
      const exportOnly = EXPORT_ONLY.has(info.name) || (EXPORT_ONLY_SCHEMAS.has(info.schema) && !IMPORTABLE_IN_EXPORT_ONLY_SCHEMAS.has(info.name));
      const writable = info.columns.some((column) => column.canInsert || column.canUpdate);
      info.importable = scoped && info.keyColumns.length > 0 && !exportOnly && writable;
      return info;
    })
    .sort((a, b) => rank(a.schema) - rank(b.schema) || a.table.localeCompare(b.table));
}

/** One table by its "schema.table" name, or null when it isn't a data table. */
export async function describeTable(tx: Transaction, name: string): Promise<DataTableInfo | null> {
  if (!/^[a-z_]+\.[a-z0-9_]+$/.test(name)) return null;
  return (await describeTables(tx)).find((info) => info.name === name) ?? null;
}

function filterFor(info: DataTableInfo, organizationId: string) {
  return rowFilter({ schema: info.schema, table: info.table, columns: info.columns.map((column) => column.name) }, organizationId);
}

/** Rows per table in this workspace, for the Data page. */
export async function tableRowCounts(tx: Transaction, context: AccessContext, tables: DataTableInfo[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (!canExportWorkspace(context)) return counts;
  for (const info of tables) {
    const filter = filterFor(info, context.organization.id);
    if (!filter) continue;
    const result = await tx.execute<{ count: string | number }>(sql`select count(*) as count from ${sql.identifier(info.schema)}.${sql.identifier(info.table)} where ${filter}`);
    counts.set(info.name, Number(result.rows[0]?.count ?? 0));
  }
  return counts;
}

/** Shows and reads dates and times in the workspace's own time zone for the rest of the transaction. */
export async function setWorkspaceTimeZone(tx: Transaction, context: AccessContext): Promise<void> {
  await tx.execute(sql`select set_config('TimeZone', ${context.organization.timezone}, true)`);
}

/** Every row of one table as text (null for blank), in a stable order. */
export async function tableRows(tx: Transaction, context: AccessContext, info: DataTableInfo): Promise<(string | null)[][]> {
  const filter = filterFor(info, context.organization.id);
  if (!filter) return [];
  const names = info.columns.map((column) => column.name);
  const list = sql.join(
    names.map((name, index) => sql`${sql.identifier(name)}::text as ${sql.identifier(`c${index}`)}`),
    sql`, `,
  );
  const orderColumns = [...(names.includes("created_at") ? ["created_at"] : []), ...(info.keyColumns.length ? info.keyColumns : names.slice(0, 1))];
  const order = sql.join(
    orderColumns.map((name) => sql.identifier(name)),
    sql`, `,
  );
  const result = await tx.execute<Record<string, string | null>>(sql`select ${list} from ${sql.identifier(info.schema)}.${sql.identifier(info.table)} where ${filter} order by ${order}`);
  return result.rows.map((row) => names.map((_, index) => row[`c${index}`] ?? null));
}

/**
 * Builds one workbook: the named tables (all of them when `names` is null),
 * one sheet each, named after the table. Audits the export first, then reads
 * everything in one snapshot.
 */
export async function writeTablesWorkbook(context: AccessContext, names: string[] | null, write: (chunk: Uint8Array) => void, database?: Database): Promise<{ tables: number }> {
  if (!canExportWorkspace(context)) throw new Error("Not allowed to export this workspace.");
  const organizationId = context.organization.id;
  const scope = { userId: context.userId, organizationId };
  const tables = await withScope(scope, describeTables, database);
  const chosen = names === null ? tables : tables.filter((info) => names.includes(info.name));
  if (chosen.length === 0) throw new Error("No such table.");
  await withScope(
    scope,
    (tx) =>
      recordAudit(tx, {
        organizationId,
        actorUserId: context.userId,
        action: "organization.tables_exported",
        resourceType: "organization",
        resourceId: organizationId,
        outcome: "success",
        details: { tables: names === null ? "all" : chosen.map((info) => info.name) },
      }),
    database,
  );

  const workbook = new WorkbookWriter(write);
  await withScope(
    scope,
    async (tx) => {
      await setWorkspaceTimeZone(tx, context);
      for (const info of chosen) {
        const rows = await tableRows(tx, context, info);
        workbook.addSheet(
          info.table,
          info.columns.map((column) => ({ name: column.name, numeric: column.category === "N" })),
          rows,
        );
      }
    },
    database,
    "snapshot",
  );
  workbook.end();
  return { tables: chosen.length };
}
