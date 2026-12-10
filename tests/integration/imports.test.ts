import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { createContractor, addContact } from "@/modules/contractors/service";
import { canImportContacts, importContacts, parseContacts, previewContactImport } from "@/modules/contractors/contact-import";
import { canImportWorkOrders, importWorkOrders, parseWorkList, previewWorkOrderImport } from "@/modules/maintenance/work-order-import";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;
const workList = new Uint8Array(readFileSync(join(__dirname, "../fixtures/work-list.xlsx")));
const contacts = new Uint8Array(readFileSync(join(__dirname, "../fixtures/google-contacts.csv")));

describe("spreadsheet parsing", () => {
  it("reads the work list: heading, dates, money, skipping blank and total rows", () => {
    const list = parseWorkList(workList);
    if (!list.ok) throw new Error(list.error);
    expect(list.hasProperty).toBe(false);
    expect(list.lines.map((line) => line.title)).toEqual(["Gutter cleaning", "Rewire basement", "Roof patch", "Tree removal", "Paint hallway", "Fix porch steps"]);
    expect(list.lines[0]).toMatchObject({ line: 3, contractorText: "Acme Plumbing", startedOn: "2026-05-20", completedOn: "2026-05-21", expected: 30000, actual: 28000, statusText: "Done" });
    expect(list.lines[3]).toMatchObject({ actual: 120050, contractorText: null });
    expect(list.lines[5]).toMatchObject({ problem: "Check Date Started" });
  });

  it("reads a CSV work list too", () => {
    const csv = new TextEncoder().encode("Title,Property,Unit,Cost\nFix sink,10 Pine St,1A,$1,250.00\nTotal,,,1250\n");
    const list = parseWorkList(csv);
    if (!list.ok) throw new Error(list.error);
    expect(list.hasProperty).toBe(true);
    expect(list.lines).toHaveLength(1);
    expect(list.lines[0]).toMatchObject({ title: "Fix sink", propertyText: "10 Pine St", unitText: "1A" });
  });

  it("refuses files without a work item column", () => {
    expect(parseWorkList(new TextEncoder().encode("Foo,Bar\n1,2\n"))).toEqual({ ok: false, error: "No Work Item column found." });
  });

  it("reads Google Contacts: names, first phone as digits, lower-case email", () => {
    const parsed = parseContacts(contacts);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.lines).toHaveLength(6);
    expect(parsed.lines[0]).toMatchObject({
      personName: "Andy Mason",
      organization: "Brick & Stone Masonry",
      phone: "2165550101",
      email: "andy@example.test",
      addressLine1: "1 Mortar Way, Suite 2",
      city: "Lakewood",
      website: "brickstone.example",
    });
    expect(parsed.lines[3]).toMatchObject({ personName: "Jane Renter", organization: null, phone: "2165550102" });
    expect(parsed.lines[4]).toMatchObject({ phone: null, notes: "Account Numbers:\n123 up\n456 down\nPhone: 555-0105" });
    expect(parsed.lines[5]).toMatchObject({ phone: "2165550103" });
  });
});

describeDb("imports (Administrators only)", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "property" | "other" | "acme" | "unit", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>): Promise<T> {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("no context");
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function errorOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
      return "none";
    } catch (error) {
      return (error as { code?: string }).code ?? "other";
    }
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Import Org")).id;
    ids.property = await createProperty(db, ids.org, "Daisy House");
    ids.other = await createProperty(db, ids.org, "Pine House");
    await db.execute(sql`update portfolio.properties set address_line1 = '10 Pine St' where id = ${ids.other}::uuid`);
    ids.unit = await createUnit(db, ids.org, ids.other, "1A");
    const member = async (name: string, role: string) => {
      const user = await createUser(db, name);
      await assignRole(db, ids.org, await addMember(db, ids.org, user), role);
      return user;
    };
    ids.admin = await member("Import Admin", "org_admin");
    ids.pm = await member("Import PM", "property_manager");
    ids.acme = await as(ids.admin, async (tx, context) => {
      const created = await createContractor(tx, context, { name: "Acme Plumbing", trades: ["plumbing"] });
      await addContact(tx, context, { contractorId: created.id, name: "Sam Acme", role: "dispatch", isPrimary: true });
      return created.id;
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("only Administrators may import", async () => {
    expect(await as(ids.admin, async (_tx, context) => [canImportWorkOrders(context), canImportContacts(context)])).toEqual([true, true]);
    expect(await as(ids.pm, async (_tx, context) => [canImportWorkOrders(context), canImportContacts(context)])).toEqual([false, false]);
    expect(await errorOf(as(ids.pm, (tx, context) => previewWorkOrderImport(tx, context, workList, { propertyId: ids.property, choices: new Map() })))).toBe("forbidden");
    expect(await errorOf(as(ids.pm, (tx, context) => importContacts(tx, context, contacts, new Map([[2, "contractor"]]), null)))).toBe("forbidden");
  });

  it("previews the work list: property to choose, contractors matched, maybes left out", async () => {
    const noProperty = await as(ids.admin, (tx, context) => previewWorkOrderImport(tx, context, workList, { propertyId: null, choices: new Map() }));
    expect(noProperty.needsProperty).toBe(true);
    expect(noProperty.counts).toEqual({ new: 0, duplicate: 0, unmatched: 5, invalid: 1 });

    const preview = await as(ids.admin, (tx, context) => previewWorkOrderImport(tx, context, workList, { propertyId: ids.property, choices: new Map() }));
    expect(preview.counts).toEqual({ new: 5, duplicate: 0, unmatched: 0, invalid: 1 });
    expect(preview.contractors).toEqual([
      { text: "Acme Plumbing", choice: ids.acme },
      { text: "Bright Sparks LLC", choice: "new" },
      { text: "Maybe Roofers?", choice: "none" },
    ]);
    const status = Object.fromEntries(preview.rows.map((row) => [row.title, row.status]));
    expect(status).toEqual({ "Gutter cleaning": "closed", "Rewire basement": "in_progress", "Roof patch": "draft", "Tree removal": "closed", "Paint hallway": "draft", "Fix porch steps": "draft" });
    expect(await db.execute(sql`select 1 from maintenance.work_orders where organization_id = ${ids.org}::uuid`).then((r) => r.rows.length)).toBe(0);
  });

  it("imports work orders with costs and dates, creates new contractors, notifies nobody; a second run finds duplicates", async () => {
    const result = await as(ids.admin, (tx, context) => importWorkOrders(tx, context, workList, { propertyId: ids.property, choices: new Map(), fileName: "list.xlsx" }));
    expect(result).toEqual({ added: 5, skipped: 1, contractorsAdded: 1 });
    const rows = await db.execute<{ title: string; status: string; contractor: string | null; started_on: string | null; estimated_cost: string | null; actual_cost: string | null; completed: string | null; description: string; category: string }>(sql`
      select w.title, w.status, c.name as contractor, w.started_on::text, w.estimated_cost, w.actual_cost,
        (w.completed_at at time zone 'UTC')::date::text as completed, w.description, w.category
      from maintenance.work_orders w left join contractors.contractors c on c.id = w.contractor_id
      where w.organization_id = ${ids.org}::uuid order by w.title`);
    const byTitle = Object.fromEntries(rows.rows.map((row) => [row.title, row]));
    expect(byTitle["Gutter cleaning"]).toMatchObject({ status: "closed", contractor: "Acme Plumbing", started_on: "2026-05-20", estimated_cost: "300.00", actual_cost: "280.00", completed: "2026-05-21" });
    expect(byTitle["Rewire basement"]).toMatchObject({ status: "in_progress", contractor: "Bright Sparks LLC", category: "electrical" });
    expect(byTitle["Roof patch"]).toMatchObject({ status: "draft", contractor: null, category: "roofing" });
    expect(byTitle["Roof patch"]!.description).toContain("Contractor: Maybe Roofers?");
    expect(byTitle["Roof patch"]!.description).toContain("Waiting to see budget");
    expect(byTitle["Tree removal"]).toMatchObject({ status: "closed", actual_cost: "1200.50", category: "landscaping" });
    const created = await db.execute<{ trades: string[] }>(sql`select trades from contractors.contractors where organization_id = ${ids.org}::uuid and name = 'Bright Sparks LLC'`);
    expect(created.rows[0]!.trades).toEqual([]);
    const notices = await db.execute(sql`select 1 from messaging.notifications where organization_id = ${ids.org}::uuid`);
    expect(notices.rows).toHaveLength(0);

    const again = await as(ids.admin, (tx, context) => previewWorkOrderImport(tx, context, workList, { propertyId: ids.property, choices: new Map() }));
    expect(again.counts).toMatchObject({ new: 0, duplicate: 5 });
    expect(again.contractors.find((c) => c.text === "Bright Sparks LLC")?.choice).not.toBe("new");
  });

  it("matches property and unit from the file", async () => {
    const csv = new TextEncoder().encode("Work Item,Property,Unit,Contractor,Status\nFix sink,\"10 Pine St, Springfield\",1A,Sam Acme,\nFix door,10 Pine St,9Z,,\nFix gate,99 Nowhere,,,\n");
    const preview = await as(ids.admin, (tx, context) => previewWorkOrderImport(tx, context, csv, { propertyId: null, choices: new Map() }));
    expect(preview.needsProperty).toBe(false);
    expect(preview.rows.map((row) => [row.title, row.outcome, row.reason, row.place])).toEqual([
      ["Fix sink", "new", null, "Pine House · 1A"],
      ["Fix door", "unmatched", "Unit Not Found", "Pine House"],
      ["Fix gate", "unmatched", "Property Not Found", "99 Nowhere"],
    ]);
    expect(preview.contractors).toEqual([{ text: "Sam Acme", choice: ids.acme }]);
    expect(preview.rows[0]!.status).toBe("assigned");
  });

  it("previews contacts: new, add a contact to a known company, already added", async () => {
    const preview = await as(ids.admin, (tx, context) => previewContactImport(tx, context, contacts));
    expect(preview.canAddPeople).toBe(true);
    expect(preview.rows.map((row) => [row.name, row.suggested, row.contractor, row.person])).toEqual([
      ["Brick & Stone Masonry", "contractor", "new", "new"],
      ["Acme Plumbing", "contractor", "add_contact", "new"],
      ["Acme Plumbing", "contractor", "exists", "new"],
      ["Jane Renter", "person", "new", "new"],
      ["City Water Department", "contractor", "new", "new"],
      ["Westside Roofing Co", "contractor", "new", "new"],
    ]);
  });

  it("imports only the picked contacts, as contractors or people, once", async () => {
    const picks = new Map<number, "contractor" | "person">([
      [2, "contractor"],
      [3, "contractor"],
      [4, "contractor"],
      [5, "person"],
    ]);
    const result = await as(ids.admin, (tx, context) => importContacts(tx, context, contacts, picks, "contacts.csv"));
    expect(result).toEqual({ contractors: 1, contacts: 2, people: 1, skipped: 1 });
    const brick = await db.execute<{ name: string; trades: string[]; phone: string; email: string; address_line1: string; contact: string; primary: boolean }>(sql`
      select c.name, c.trades, c.phone, c.email, c.address_line1, k.name as contact, k.is_primary as primary
      from contractors.contractors c join contractors.contacts k on k.contractor_id = c.id
      where c.organization_id = ${ids.org}::uuid and c.name = 'Brick & Stone Masonry'`);
    expect(brick.rows[0]).toMatchObject({ trades: ["masonry"], phone: "2165550101", email: "andy@example.test", address_line1: "1 Mortar Way, Suite 2", contact: "Andy Mason", primary: true });
    const acme = await db.execute<{ name: string }>(sql`select k.name from contractors.contacts k where k.contractor_id = ${ids.acme}::uuid order by k.name`);
    expect(acme.rows.map((row) => row.name)).toEqual(["Pat Plumber", "Sam Acme"]);
    const jane = await db.execute<{ party_type: string; phone: string }>(sql`select party_type, phone from identity.parties where organization_id = ${ids.org}::uuid and display_name = 'Jane Renter'`);
    expect(jane.rows[0]).toEqual({ party_type: "person", phone: "2165550102" });
    expect(await db.execute(sql`select 1 from contractors.contractors where organization_id = ${ids.org}::uuid and name = 'Westside Roofing Co'`).then((r) => r.rows.length)).toBe(0);

    const again = await as(ids.admin, (tx, context) => importContacts(tx, context, contacts, picks, "contacts.csv"));
    expect(again).toEqual({ contractors: 0, contacts: 0, people: 0, skipped: 4 });
    const audit = await db.execute<{ n: number }>(sql`select count(*)::int as n from audit.audit_logs where organization_id = ${ids.org}::uuid and action = 'contact.imported'`);
    expect(audit.rows[0]!.n).toBe(2);
  });
});
