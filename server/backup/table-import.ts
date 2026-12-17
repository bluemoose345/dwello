import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { recordAudit } from "@/server/audit/record";
import type { AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { excelSerialDate } from "@/server/files/xlsx";
import { headerKey, readTable } from "@/server/files/table";
import { REFERENCE_TYPES, SYSTEM_COLUMNS, canImportTables, describeTable, setWorkspaceTimeZone, type DataTableInfo, type TableColumn } from "@/server/backup/tables";

/**
 * Imports one data table from an Excel or CSV file laid out like its export:
 * a heading row of column names, then one row per record.
 *
 * - A row whose key (usually id) matches an existing row updates only the
 *   columns whose values differ; a row without a key, or with a key that is
 *   not there yet, is added. Rows are never deleted.
 * - Blank cells are empty values. Columns left out of the file are untouched.
 * - organization_id, created/updated stamps and row_version are filled in
 *   here; the file's values for them are ignored.
 * - Every write runs as the runtime role, so row level security, column
 *   privileges, constraints and triggers all apply. Each row gets its own
 *   savepoint, so one bad row is reported without hiding the rest.
 *
 * A check runs the whole import and rolls it back. The import itself saves
 * nothing unless every row goes in.
 */

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const SHOWN_ROWS = 500;
const LABEL_COLUMNS = ["name", "title", "display_name", "unit_number", "reference", "email", "address_line1", "item_type"];
const TYPE_NAME = /^[a-z0-9_ ,()[\]".]+$/i;

export type RowOutcome = "new" | "changed" | "error";

export interface ImportRow {
  line: number;
  label: string;
  outcome: RowOutcome;
  /** Columns that change (for new rows, the columns given). */
  changes: string[];
  error: string | null;
}

export interface TableImportReport {
  table: string;
  counts: { new: number; changed: number; unchanged: number; error: number };
  /** New, changed and failed rows, up to SHOWN_ROWS. */
  rows: ImportRow[];
  /** Saved (an import with no errors), as opposed to only checked. */
  saved: boolean;
}

class RowProblem extends Error {}

function castTo(column: TableColumn, value: string | null): SQL {
  if (!TYPE_NAME.test(column.type)) throw new Error(`Unexpected column type ${column.type}`);
  return sql`cast(${value} as ${sql.raw(column.type)})`;
}

/** Cell text for a column: blank is null; Excel day numbers in date and time columns become dates. */
function cellValue(column: TableColumn, text: string): string | null {
  const value = text.trim();
  if (value === "") return null;
  if (column.category === "D" && /^\d+(\.\d+)?$/.test(value)) {
    const serial = Number(value);
    if (serial >= 20000 && serial <= 80000) {
      const day = excelSerialDate(serial);
      if (day && column.type === "date") return day;
      if (day && column.type.startsWith("timestamp")) {
        const seconds = Math.round((serial - Math.floor(serial)) * 86400);
        const time = new Date(seconds * 1000).toISOString().slice(11, 19);
        return `${day} ${time}`;
      }
    }
  }
  return value;
}

/** The database's reason a row was refused, as one short line; null when it isn't a row problem. */
export function rowError(error: unknown, info: DataTableInfo): string | null {
  for (let current: unknown = error; current && typeof current === "object"; current = (current as { cause?: unknown }).cause) {
    const { code, column, constraint, message } = current as { code?: unknown; column?: unknown; constraint?: unknown; message?: unknown };
    if (typeof code !== "string" || !/^[0-9A-Z]{5}$/.test(code)) continue;
    // Row level security hides the "Key (...)=(...)" detail, so the constraint's name says which column it was.
    const constraintColumn = () => {
      const name = (typeof constraint === "string" ? constraint : "").replace(`${info.table}_`, "");
      if (name.endsWith("pkey")) return info.keyColumns.join(", ") || null;
      const found = info.columns
        .map((c) => ({ name: c.name, at: name.indexOf(c.name) }))
        .filter((c) => c.at >= 0 && c.name !== "organization_id")
        .sort((a, b) => a.at - b.at || b.name.length - a.name.length);
      return found[0]?.name ?? null;
    };
    switch (code) {
      case "23502":
        return `Missing ${typeof column === "string" ? column : "a required value"}.`;
      case "23503": {
        const name = constraintColumn();
        return name ? `No matching ${name}.` : "Refers to a missing record.";
      }
      case "23505": {
        const name = constraintColumn();
        return name ? `Duplicate ${name}.` : "Duplicate row.";
      }
      case "23514": {
        const name = constraintColumn();
        return name ? `Invalid ${name}.` : "Not allowed by a rule.";
      }
      case "23P01":
        return "Overlaps another row.";
      case "42501":
        return "Not permitted.";
      case "P0001":
        return typeof message === "string" && message.trim() ? message.trim().split("\n")[0]!.slice(0, 120) : "Refused.";
      default:
        if (code.startsWith("22")) return "Unreadable value.";
        if (code.startsWith("23")) return "Refused by a rule.";
        return null;
    }
  }
  return null;
}

/**
 * Checks (save = false) or imports (save = true) one table from a file.
 * Problems with the file as a whole are thrown as validation errors; problems
 * with single rows are listed in the report.
 */
export async function importTable(tx: Transaction, context: AccessContext, name: string, bytes: Uint8Array, save: boolean): Promise<TableImportReport> {
  if (!canImportTables(context)) throw forbidden();
  const info = await describeTable(tx, name);
  if (!info) throw notFoundError("Table not found.");
  if (!info.importable) throw validationFailed("This table is export only.");

  const read = readTable(bytes, info.table, MAX_IMPORT_BYTES);
  if (!read.ok) throw validationFailed(read.error);
  const headerIndex = read.rows.findIndex((row) => row.some((cell) => cell !== ""));
  if (headerIndex < 0) throw validationFailed("The file has no rows.");

  const byKey = new Map(info.columns.map((column) => [headerKey(column.name), column]));
  const mapping: { index: number; column: TableColumn }[] = [];
  read.rows[headerIndex]!.forEach((cell, index) => {
    if (!cell) return;
    const column = byKey.get(headerKey(cell));
    if (!column) throw validationFailed(`Unknown column ${cell.slice(0, 60)}.`);
    if (mapping.some((m) => m.column === column)) throw validationFailed(`Column ${cell.slice(0, 60)} appears twice.`);
    mapping.push({ index, column });
  });
  const dataRows = read.rows.slice(headerIndex + 1).map((cells, offset) => ({ line: headerIndex + offset + 2, cells }));
  if (!dataRows.some((row) => row.cells.some((cell) => cell !== ""))) throw validationFailed("The file has no rows.");

  const organizationId = context.organization.id;
  const table = sql`${sql.identifier(info.schema)}.${sql.identifier(info.table)}`;
  const has = (column: string) => info.columns.find((c) => c.name === column);
  const keyColumns = info.keyColumns.map((key) => has(key)!);
  const compared = mapping.map((m) => m.column).filter((column) => !column.key && !SYSTEM_COLUMNS.has(column.name));
  const createdBy = has("created_by");
  const updatedBy = has("updated_by");
  const reference = REFERENCE_TYPES[info.name] && has("reference") ? REFERENCE_TYPES[info.name]! : null;

  await setWorkspaceTimeZone(tx, context);
  await tx.execute(sql`savepoint table_import`);

  const report: TableImportReport = { table: info.name, counts: { new: 0, changed: 0, unchanged: 0, error: 0 }, rows: [], saved: false };
  const seenKeys = new Set<string>();
  const add = (row: ImportRow) => {
    report.counts[row.outcome] += 1;
    if (report.rows.length < SHOWN_ROWS) report.rows.push(row);
  };

  for (const { line, cells } of dataRows) {
    const values = new Map<string, string | null>();
    for (const { index, column } of mapping) values.set(column.name, cellValue(column, cells[index] ?? ""));
    if ([...values.values()].every((value) => value === null)) continue;
    const label =
      LABEL_COLUMNS.map((column) => values.get(column)).find((value): value is string => typeof value === "string") ??
      keyColumns.map((column) => values.get(column.name)).find((value): value is string => typeof value === "string") ??
      `Row ${line}`;

    // Each row runs inside its own savepoint, so a refused row leaves the rest of the import intact.
    await tx.execute(sql`savepoint table_import_row`);
    try {
      // Every value must read as its column's type before anything is cast.
      const given = mapping.filter(({ column }) => values.get(column.name) !== null);
      if (given.length > 0) {
        const checks = await tx.execute<Record<string, boolean>>(
          sql`select ${sql.join(
            given.map(({ column }, i) => sql`pg_input_is_valid(${values.get(column.name)!}, ${column.type}) as ${sql.identifier(`v${i}`)}`),
            sql`, `,
          )}`,
        );
        const bad = given.find((_, i) => checks.rows[0]?.[`v${i}`] !== true);
        if (bad) throw new RowProblem(`Unreadable ${bad.column.name}.`);
      }
      const givenOrganization = values.get("organization_id");
      if (givenOrganization && givenOrganization.toLowerCase() !== organizationId) throw new RowProblem("Belongs to another workspace.");

      const keyed = keyColumns.length > 0 && keyColumns.every((column) => values.get(column.name) != null);
      if (keyed) {
        const key = keyColumns.map((column) => values.get(column.name)!.toLowerCase()).join("\u0001");
        if (seenKeys.has(key)) throw new RowProblem("Appears twice in the file.");
        seenKeys.add(key);
      }
      const where = sql.join(
        [sql`organization_id = ${organizationId}::uuid`, ...keyColumns.map((column) => sql`${sql.identifier(column.name)} = ${castTo(column, values.get(column.name) ?? null)}`)],
        sql` and `,
      );

      let existing: Record<string, boolean> | undefined;
      if (keyed) {
        const sameness = compared.map((column, i) => {
          const value = values.get(column.name) ?? null;
          const target = sql.identifier(column.name);
          const same = column.type === "json" ? sql`${target}::text is not distinct from ${value}` : sql`${target} is not distinct from ${castTo(column, value)}`;
          return sql`(${same}${value === null ? sql` or ${target}::text = ''` : sql``}) as ${sql.identifier(`s${i}`)}`;
        });
        const found = await tx.execute<Record<string, boolean>>(sql`select ${sql.join([sql`true as found`, ...sameness], sql`, `)} from ${table} where ${where}`);
        existing = found.rows[0];
      }

      if (existing) {
        const changed = compared.filter((_, i) => existing[`s${i}`] !== true);
        if (changed.length === 0) {
          await tx.execute(sql`release savepoint table_import_row`);
          report.counts.unchanged += 1;
          continue;
        }
        const locked = changed.find((column) => !column.canUpdate);
        if (locked) throw new RowProblem(`Can't change ${locked.name}.`);
        const sets = changed.map((column) => sql`${sql.identifier(column.name)} = ${castTo(column, values.get(column.name) ?? null)}`);
        if (updatedBy?.canUpdate) sets.push(sql`updated_by = ${context.userId}::uuid`);
        const updated = await tx.execute(sql`update ${table} set ${sql.join(sets, sql`, `)} where ${where}`);
        if (!updated.rowCount) throw new RowProblem("Not permitted.");
        add({ line, label, outcome: "changed", changes: changed.map((column) => column.name), error: null });
      } else {
        const columns = mapping.map((m) => m.column).filter((column) => !SYSTEM_COLUMNS.has(column.name) && values.get(column.name) !== null);
        const blocked = columns.find((column) => !column.canInsert);
        if (blocked || !has("organization_id")?.canInsert) throw new RowProblem(blocked ? `Can't set ${blocked.name}.` : "Rows can't be added here.");
        const names: SQL[] = [sql`organization_id`];
        const inserted: SQL[] = [sql`${organizationId}::uuid`];
        for (const column of columns) {
          names.push(sql`${sql.identifier(column.name)}`);
          inserted.push(castTo(column, values.get(column.name) ?? null));
        }
        for (const stamp of [createdBy, updatedBy]) {
          if (!stamp?.canInsert) continue;
          names.push(sql`${sql.identifier(stamp.name)}`);
          inserted.push(sql`${context.userId}::uuid`);
        }
        if (reference && !columns.some((column) => column.name === "reference")) {
          names.push(sql`reference`);
          inserted.push(sql`reference.next_reference(${organizationId}::uuid, ${reference})`);
        }
        await tx.execute(sql`insert into ${table} (${sql.join(names, sql`, `)}) values (${sql.join(inserted, sql`, `)})`);
        add({ line, label, outcome: "new", changes: columns.map((column) => column.name), error: null });
      }
      await tx.execute(sql`release savepoint table_import_row`);
    } catch (error) {
      await tx.execute(sql`rollback to savepoint table_import_row`);
      const message = error instanceof RowProblem ? error.message : rowError(error, info);
      if (message === null) throw error;
      add({ line, label, outcome: "error", changes: [], error: message });
    }
  }

  if (!save || report.counts.error > 0 || report.counts.new + report.counts.changed === 0) {
    await tx.execute(sql`rollback to savepoint table_import`);
    return report;
  }
  await tx.execute(sql`release savepoint table_import`);
  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "organization.table_imported",
    resourceType: "organization",
    resourceId: organizationId,
    outcome: "success",
    details: { table: info.name, added: report.counts.new, updated: report.counts.changed },
  });
  report.saved = true;
  return report;
}
