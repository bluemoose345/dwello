import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { canExportWorkspace } from "@/server/backup/export";
import { canImportTables, describeTables, tableRowCounts, writeTablesWorkbook } from "@/server/backup/tables";
import { importTable } from "@/server/backup/table-import";
import { WorkbookWriter } from "@/server/files/xlsx-write";
import { readFirstSheet } from "@/server/files/xlsx";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

const csv = (text: string) => new TextEncoder().encode(text);

function workbook(sheet: string, rows: string[][]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const writer = new WorkbookWriter((chunk) => chunks.push(chunk));
  writer.addSheet(
    sheet,
    rows[0]!.map((name) => ({ name })),
    rows.slice(1),
  );
  writer.end();
  return new Uint8Array(Buffer.concat(chunks));
}

describeDb("data tables", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "other" | "admin" | "pm" | "otherAdmin" | "prop" | "otherProp" | "unit", string>;

  async function context(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!found) throw new Error("expected access context");
    return found;
  }

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>, organizationId = ids.org): Promise<T> {
    const ctx = await context(userId, organizationId);
    return withScope({ userId, organizationId }, (tx) => run(tx, ctx), db);
  }

  async function member(name: string, role: string, organizationId = ids.org) {
    const userId = await createUser(db, name);
    await assignRole(db, organizationId, await addMember(db, organizationId, userId), role);
    return userId;
  }

  async function exported(userId: string, names: string[] | null, organizationId = ids.org): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    await writeTablesWorkbook(await context(userId, organizationId), names, (chunk) => chunks.push(chunk), db);
    return new Uint8Array(Buffer.concat(chunks));
  }

  const run = (name: string, bytes: Uint8Array, save: boolean, userId = ids.admin) => as(userId, (tx, ctx) => importTable(tx, ctx, name, bytes, save));

  async function property(id: string) {
    const result = await db.execute<{ name: string; year_built: number | null; updated_by: string | null; reference: string }>(
      sql`select name, year_built, updated_by, reference from portfolio.properties where id = ${id}::uuid`,
    );
    return result.rows[0];
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Data Org")).id;
    ids.other = (await createOrganization(db, "Other Data Org")).id;
    ids.admin = await member("Data Admin", "org_admin");
    ids.pm = await member("Data Manager", "property_manager");
    ids.otherAdmin = await member("Other Data Admin", "org_admin", ids.other);
    ids.prop = await createProperty(db, ids.org, "Oak Court");
    ids.otherProp = await createProperty(db, ids.other, "Pine Court");
    ids.unit = await createUnit(db, ids.org, ids.prop, "Up");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("is for Administrators only", async () => {
    const admin = await context(ids.admin);
    const pm = await context(ids.pm);
    expect(canExportWorkspace(admin) && canImportTables(admin)).toBe(true);
    expect(canExportWorkspace(pm) || canImportTables(pm)).toBe(false);
    await expect(writeTablesWorkbook(pm, null, () => undefined, db)).rejects.toThrow();
    await expect(run("portfolio.properties", csv("name\nX\n"), false, ids.pm)).rejects.toThrow("permission");
  });

  it("lists every table, marks which can be imported and leaves out secrets", async () => {
    const tables = await as(ids.admin, (tx) => describeTables(tx));
    const byName = new Map(tables.map((table) => [table.name, table]));
    expect(byName.get("portfolio.properties")).toMatchObject({ label: "Properties", area: "Portfolio", importable: true, keyColumns: ["id"] });
    expect(byName.get("identity.parties")?.importable).toBe(true);
    for (const name of ["identity.role_assignments", "identity.users", "audit.audit_logs", "automation.outbox_events", "messaging.messages", "documents.files", "finance.approval_decisions"]) {
      expect(byName.get(name)?.importable).toBe(false);
    }
    expect(byName.has("identity.google_connections")).toBe(false);
    expect(byName.get("identity.invitations")!.columns.map((c) => c.name)).not.toContain("token_hash");
    expect(byName.get("identity.user_profiles")!.columns.map((c) => c.name)).not.toContain("photo");
    const counts = await as(ids.admin, (tx, ctx) => tableRowCounts(tx, ctx, tables));
    expect(counts.get("portfolio.properties")).toBe(1);
    expect(counts.get("portfolio.units")).toBe(1);
  });

  it("exports one table, or all of them, with only this workspace's rows", async () => {
    const rows = readFirstSheet(await exported(ids.admin, ["portfolio.properties"]));
    const header = rows[0]!;
    expect(header.slice(0, 4)).toEqual(["id", "organization_id", "reference", "name"]);
    expect(rows).toHaveLength(2);
    expect(rows[1]![header.indexOf("id")]).toBe(ids.prop);
    expect(rows[1]![header.indexOf("name")]).toBe("Oak Court");

    const all = await exported(ids.admin, null);
    const units = readFirstSheet(all, "units");
    expect(units[0]).toContain("unit_number");
    expect(units.slice(1).map((row) => row[units[0]!.indexOf("unit_number")])).toEqual(["Up"]);
    expect(readFirstSheet(all, "properties").flat()).not.toContain(ids.otherProp);

    const audit = await db.execute<{ details: unknown }>(sql`select details from audit.audit_logs where organization_id = ${ids.org}::uuid and action = 'organization.tables_exported' order by occurred_at`);
    expect(audit.rows.map((row) => row.details)).toEqual([{ tables: ["portfolio.properties"] }, { tables: "all" }]);
  });

  it("checks an edited export without saving, then imports only the changes", async () => {
    const rows = readFirstSheet(await exported(ids.admin, ["portfolio.properties"]));
    const header = rows[0]!;
    rows[1]![header.indexOf("name")] = "Oak Court East";
    rows[1]![header.indexOf("year_built")] = "1925";
    const file = workbook("properties", rows);

    const check = await run("portfolio.properties", file, false);
    expect(check.saved).toBe(false);
    expect(check.counts).toEqual({ new: 0, changed: 1, unchanged: 0, error: 0 });
    expect(check.rows[0]).toMatchObject({ line: 2, label: "Oak Court East", outcome: "changed", changes: ["name", "year_built"] });
    expect(await property(ids.prop)).toMatchObject({ name: "Oak Court", year_built: null });

    const saved = await run("portfolio.properties", file, true);
    expect(saved.saved).toBe(true);
    expect(await property(ids.prop)).toMatchObject({ name: "Oak Court East", year_built: 1925, updated_by: ids.admin });
    const audit = await db.execute<{ details: unknown }>(sql`select details from audit.audit_logs where organization_id = ${ids.org}::uuid and action = 'organization.table_imported'`);
    expect(audit.rows.map((row) => row.details)).toEqual([{ table: "portfolio.properties", added: 0, updated: 1 }]);

    const again = await run("portfolio.properties", file, false);
    expect(again.counts).toEqual({ new: 0, changed: 0, unchanged: 1, error: 0 });
  });

  it("adds rows without an id, with a new reference number", async () => {
    const file = csv("Name,Property Type Code,Address Line1,City,Year Built\nMaple House,house,9 Maple St,Erie,1950\n");
    const report = await run("portfolio.properties", file, true);
    expect(report).toMatchObject({ saved: true, counts: { new: 1, changed: 0, unchanged: 0, error: 0 } });
    const added = await db.execute<{ reference: string; created_by: string; organization_id: string }>(
      sql`select reference, created_by, organization_id from portfolio.properties where name = 'Maple House' and organization_id = ${ids.org}::uuid`,
    );
    expect(added.rows).toHaveLength(1);
    expect(added.rows[0]).toMatchObject({ created_by: ids.admin, organization_id: ids.org });
    expect(added.rows[0]!.reference).toMatch(/^PROP-\d{6}$/);
  });

  it("reports bad rows, and saves nothing while any row fails", async () => {
    const file = csv(
      [
        "id,name,year_built,property_type_code,address_line1,city",
        `${ids.prop},Oak Court West,abc,house,1 Oak St,Erie`,
        `,Birch Hall,1990,no_such_type,2 Birch St,Erie`,
        `${ids.unit},Elm Hall,1990,house,3 Elm St,Erie`,
        `${ids.unit},Elm Hall,1990,house,3 Elm St,Erie`,
        `,Cedar Hall,1991,apartment_building,,Erie`,
        `${ids.prop},Oak Court East,,,1 Test St,Testville`,
      ].join("\n"),
    );
    const report = await run("portfolio.properties", file, true);
    expect(report.saved).toBe(false);
    expect(report.rows.map((row) => [row.line, row.outcome, row.error])).toEqual([
      [2, "error", "Unreadable year_built."],
      [3, "error", "No matching property_type_code."],
      [4, "new", null],
      [5, "error", "Appears twice in the file."],
      [6, "error", "Missing address_line1."],
      [7, "error", "Missing property_type_code."],
    ]);
    expect(await db.execute(sql`select 1 from portfolio.properties where name = 'Elm Hall' and organization_id = ${ids.org}::uuid`)).toMatchObject({ rows: [] });
    expect((await property(ids.prop))?.name).toBe("Oak Court East");
  });

  it("never reaches another workspace", async () => {
    const foreign = await run("portfolio.properties", csv(`id,name,property_type_code,address_line1,city\n${ids.otherProp},Taken Over,house,1 Pine St,Erie\n`), true);
    expect(foreign.counts.error).toBe(1);
    expect(foreign.rows[0]!.error).toBe("Duplicate id.");
    const stamped = await run("portfolio.properties", csv(`id,organization_id,name\n${ids.prop},${ids.other},Moved\n`), true);
    expect(stamped.rows[0]!.error).toBe("Belongs to another workspace.");
    const other = await db.execute<{ name: string }>(sql`select name from portfolio.properties where id = ${ids.otherProp}::uuid`);
    expect(other.rows[0]!.name).toBe("Pine Court");
  });

  it("keeps the database's locks: columns it can't change and export-only tables", async () => {
    const added = await run("automation.rule_settings", csv("rule,enabled,days\nfollow_ups,true,5\n"), true);
    expect(added.counts.new).toBe(1);
    const rows = readFirstSheet(await exported(ids.admin, ["automation.rule_settings"]));
    const header = rows[0]!;
    rows[1]![header.indexOf("rule")] = "overdue_quotes";
    const locked = await run("automation.rule_settings", workbook("rule_settings", rows), false);
    expect(locked.rows[0]).toMatchObject({ outcome: "error", error: "Can't change rule." });
    const invalid = await run("automation.rule_settings", csv(`id,days\n${rows[1]![header.indexOf("id")]},99\n`), false);
    expect(invalid.rows[0]).toMatchObject({ outcome: "error", error: "Invalid days." });

    await expect(run("identity.role_assignments", csv("reason\nx\n"), false)).rejects.toThrow("This table is export only.");
    await expect(run("portfolio.properties", csv("name,favourite_colour\nX,Blue\n"), false)).rejects.toThrow("Unknown column favourite_colour.");
    await expect(run("no.such_table", csv("a\n1\n"), false)).rejects.toThrow("Table not found.");
  });
});
