import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { propertyOwnerships } from "@/modules/portfolio/schema";
import { createContractor } from "@/modules/contractors/service";
import { assignContractor, changeWorkOrderStatus, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { authorizeWork, saveLimits } from "@/modules/finance/approvals";
import { getInvoice, invoicesToVerifyCount, listInvoices, recordInvoice, reviewInvoice, voidInvoice, workOrderInvoices } from "@/modules/finance/invoices";
import { lineAmount, parseQuantity } from "@/modules/finance/money";
import { listNotifications } from "@/modules/notifications/service";
import { createDocument } from "@/modules/documents/service";
import { setObjectStoreForTests } from "@/server/storage";
import { MemoryStore, testPdf } from "@/tests/support/storage";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("invoices", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "mc" | "assistant" | "accounts" | "landlord" | "otherLandlord" | "prop" | "otherProp" | "acme" | "beta", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    setObjectStoreForTests(new MemoryStore());
    ids.org = (await createOrganization(db, "Invoice Org")).id;
    ids.prop = await createProperty(db, ids.org, "Romeo Road");
    ids.otherProp = await createProperty(db, ids.org, "Sierra Street");
    ids.admin = await member("Invoice Admin", "org_admin");
    ids.pm = await member("Invoice Manager", "property_manager", { propertyId: ids.prop });
    ids.mc = await member("Invoice Coordinator", "maintenance_coordinator", { propertyId: ids.prop });
    ids.assistant = await member("Invoice Assistant", "admin_assistant", { propertyId: ids.prop });
    ids.accounts = await member("Invoice Accounts", "accounts_officer");
    ids.landlord = await member("Invoice Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.prop, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Invoice Landlord"), startsOn: "2020-01-01" });
    ids.otherLandlord = await member("Other Invoice Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.otherProp, ownerPartyId: await linkParty(db, ids.org, ids.otherLandlord, "Other Invoice Landlord"), startsOn: "2020-01-01" });
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Romeo Roofing" }))).id;
    ids.beta = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Sierra Siding" }))).id;
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.prop, delegatedLimit: "1000", emergencyLimit: "", quotesRequired: 1, rowVersion: null }));
  });

  afterAll(async () => {
    setObjectStoreForTests(null);
    await pool?.end();
  });

  const workOrder = async (id: string) => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, id)))!;
  const status = async (id: string, to: string) => {
    const current = await workOrder(id);
    await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: id, status: to, rowVersion: current.rowVersion }));
  };
  /** A work order at Romeo Road authorized for the amount and assigned to Romeo Roofing; completed when asked. */
  const job = async (amount: string, complete = true) => {
    const { id } = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "roofing", title: "Roof Leak", description: "Over the kitchen.", priority: "normal", propertyId: ids.prop }),
    );
    let current = await workOrder(id);
    await as(ids.admin, (tx, context) => authorizeWork(tx, context, { workOrderId: id, rowVersion: current.rowVersion, amount }));
    current = await workOrder(id);
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, rowVersion: current.rowVersion }));
    if (complete) {
      await status(id, "in_progress");
      await status(id, "completed");
    }
    return id;
  };
  let number = 0;
  /** Files a copy of the invoice, so the copy check passes. */
  const attachCopy = async (invoiceId: string) => {
    const file = await testPdf();
    await as(ids.admin, (tx, context) =>
      createDocument(tx, context, { title: "Invoice Copy", category: "invoice", target: { kind: "invoice", id: invoiceId }, shareWithOwners: false, shareWithTenants: false }, file),
    );
  };
  /** Records an invoice and files its copy (unless copy: false). */
  const record = async (workOrderId: string, values: Record<string, unknown> = {}, userId = ids.accounts) => {
    const { copy = true, ...rest } = values;
    const result = await as(userId, (tx, context) =>
      recordInvoice(tx, context, {
        workOrderId,
        externalReference: `R-${++number}`,
        invoiceDate: "2026-11-02",
        dueOn: "2026-12-02",
        lines: [{ kind: "labour", description: "Patch the flashing.", quantity: "2", unitPrice: "100" }],
        ...rest,
      }),
    );
    if (copy) await attachCopy(result.id);
    return result;
  };
  const invoice = async (id: string, userId = ids.admin) => (await as(userId, (tx, context) => getInvoice(tx, context, id)))!;
  const review = async (id: string, userId: string, values: Record<string, string>) => {
    const current = await invoice(id);
    return as(userId, (tx, context) => reviewInvoice(tx, context, { invoiceId: id, rowVersion: current.rowVersion, ...values }));
  };
  const voidIt = async (id: string, userId: string, note?: string) => {
    const current = await invoice(id);
    return as(userId, (tx, context) => voidInvoice(tx, context, { invoiceId: id, rowVersion: current.rowVersion, note }));
  };
  const failed = (detail: { checks: { key: string; passed: boolean }[] | null }) => (detail.checks ?? []).filter((check) => !check.passed).map((check) => check.key);

  it("rounds line amounts the way Postgres does", () => {
    expect(lineAmount(parseQuantity("1.5")!, 3333)).toBe(5000);
    expect(lineAmount(parseQuantity("3")!, 1999)).toBe(5997);
    expect(lineAmount(parseQuantity("0.33")!, 1)).toBe(0);
    expect(parseQuantity("0")).toBeNull();
    expect(parseQuantity("1.234")).toBeNull();
  });

  it("records an itemized invoice against the work order", async () => {
    const id = await job("300");
    const { id: invoiceId, reference } = await record(id, {
      externalReference: "A-1001",
      lines: [
        { kind: "labour", description: "Labor, two hours.", quantity: "2", unitPrice: "85.50" },
        { kind: "materials", description: "Flashing.", quantity: "1.5", unitPrice: "33.33" },
      ],
      tax: "10",
    });
    expect(reference).toMatch(/^INV-\d{6}$/);
    const detail = await invoice(invoiceId);
    expect(detail).toMatchObject({ status: "received", subtotal: 22100, tax: 1000, total: 23100, externalReference: "A-1001", contractorName: "Romeo Roofing", staff: true });
    expect(detail.lines.map((line) => [line.kind, line.quantity, line.unitPrice, line.amount])).toEqual([
      ["labour", 200, 8550, 17100],
      ["materials", 150, 3333, 5000],
    ]);
    expect(detail.allocations).toEqual([expect.objectContaining({ workOrderId: id, amount: 23100, authorized: 30000, invoiced: 23100, variance: -6900 })]);
    expect(failed(detail)).toEqual([]);
    expect(detail).toMatchObject({ canVerify: true, canDispute: true, canVoid: true });

    const card = (await as(ids.admin, (tx, context) => workOrderInvoices(tx, context, { id, propertyId: ids.prop, contractorId: ids.acme })))!;
    expect(card).toMatchObject({ invoiced: 23100, authorized: 30000, variance: -6900, canRecord: true });
    expect((await workOrder(id)).events.some((event) => event.eventType === "invoice_recorded" && event.toValue === `${reference} · $231.00`)).toBe(true);
    // Verifiers hear about it; the person who recorded it doesn't.
    expect((await as(ids.pm, (tx, context) => listNotifications(tx, context))).find((notice) => notice.resourceId === invoiceId)).toMatchObject({ title: "Invoice to Verify", portal: "manager" });
    expect((await as(ids.accounts, (tx, context) => listNotifications(tx, context))).some((notice) => notice.resourceId === invoiceId)).toBe(false);
    expect(await as(ids.pm, (tx, context) => invoicesToVerifyCount(tx, context))).toBeGreaterThanOrEqual(1);

    await review(invoiceId, ids.pm, { outcome: "verified" });
    expect(await invoice(invoiceId)).toMatchObject({ status: "verified", canVerify: false, canDispute: false });
    expect((await invoice(invoiceId)).reviews.map((entry) => [entry.outcome, entry.failed])).toEqual([["verified", []]]);
  });

  it("checks that a copy of the invoice is filed", async () => {
    const bare = await record(await job("300"), { copy: false, invoiceDate: "2026-10-07", lines: [{ kind: "labour", description: "Gutter clip.", quantity: "1", unitPrice: "123" }] });
    expect(failed(await invoice(bare.id))).toEqual(["attachment"]);
    await expect(review(bare.id, ids.pm, { outcome: "verified" })).rejects.toMatchObject({ message: "Give the reason." });
    await attachCopy(bare.id);
    expect(failed(await invoice(bare.id))).toEqual([]);
    await review(bare.id, ids.pm, { outcome: "verified" });
  });

  it("checks the contractor, duplicates, completion and what was authorized", async () => {
    // Not complete yet.
    const open = await job("300", false);
    const early = await record(open);
    expect(failed(await invoice(early.id))).toEqual(["completion"]);
    await expect(review(early.id, ids.pm, { outcome: "verified" })).rejects.toMatchObject({ message: "Give the reason." });
    await review(early.id, ids.pm, { outcome: "verified", note: "Paid on completion by agreement." });
    expect((await invoice(early.id)).reviews[0]).toMatchObject({ outcome: "verified", failed: ["completion"], note: "Paid on completion by agreement." });

    // Over what was authorized: the variance shows.
    const over = await job("300");
    const big = await record(over, { lines: [{ kind: "labour", description: "Bigger job.", quantity: "1", unitPrice: "350" }] });
    const detail = await invoice(big.id);
    expect(failed(detail)).toEqual(["authorization"]);
    expect(detail.allocations[0]).toMatchObject({ authorized: 30000, invoiced: 35000, variance: 5000 });

    // The same number from the same contractor is refused, whatever the case.
    await expect(record(over, { externalReference: detail.externalReference.toLowerCase() })).rejects.toMatchObject({ code: "conflict", message: "This invoice number is already recorded." });
    // A different number on the same date for the same total looks like a duplicate.
    const twin = await job("500");
    const first = await record(twin, { externalReference: "TWIN-1" });
    const second = await record(twin, { externalReference: "TWIN-2" });
    expect(failed(await invoice(first.id))).toContain("duplicate");
    expect(failed(await invoice(second.id))).toEqual(["duplicate"]);

    // Another contractor now holds the job.
    const moved = await job("300", false);
    const moving = await record(moved);
    const current = await workOrder(moved);
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: moved, contractorId: ids.beta, rowVersion: current.rowVersion }));
    expect(failed(await invoice(moving.id))).toContain("contractor");
  });

  it("disputes, verifies and voids with reasons", async () => {
    const id = await job("300");
    const { id: invoiceId } = await record(id, { externalReference: "D-1" });
    await expect(review(invoiceId, ids.pm, { outcome: "disputed" })).rejects.toMatchObject({ message: "Give the reason." });
    await review(invoiceId, ids.pm, { outcome: "disputed", note: "Hours don't match the visit." });
    expect(await invoice(invoiceId)).toMatchObject({ status: "disputed", canVerify: true, canDispute: false });
    await review(invoiceId, ids.pm, { outcome: "verified", note: "Contractor explained the second visit." });
    expect((await invoice(invoiceId)).status).toBe("verified");

    const stale = await invoice(invoiceId);
    await expect(voidIt(invoiceId, ids.accounts)).rejects.toMatchObject({ message: "Give the reason." });
    await voidIt(invoiceId, ids.accounts, "Entered against the wrong job.");
    await expect(as(ids.accounts, (tx, context) => voidInvoice(tx, context, { invoiceId, rowVersion: stale.rowVersion, note: "Again." }))).rejects.toMatchObject({
      code: "version_conflict",
    });
    await expect(voidIt(invoiceId, ids.accounts, "Again.")).rejects.toMatchObject({ message: "This invoice is already void." });
    expect((await invoice(invoiceId)).reviews.map((entry) => entry.outcome)).toEqual(["disputed", "verified", "voided"]);
    // A void invoice no longer counts, and its number can be used again.
    expect((await as(ids.admin, (tx, context) => workOrderInvoices(tx, context, { id, propertyId: ids.prop, contractorId: ids.acme })))!.invoiced).toBe(0);
    await record(id, { externalReference: "D-1" });
  });

  it("validates the invoice", async () => {
    const id = await job("300");
    await expect(record(id, { lines: [] })).rejects.toMatchObject({ message: "Add a line." });
    await expect(record(id, { externalReference: " " })).rejects.toMatchObject({ message: "Enter the invoice number." });
    await expect(record(id, { lines: [{ kind: "labour", description: "", quantity: "1", unitPrice: "1" }] })).rejects.toMatchObject({ message: "Describe each line." });
    await expect(record(id, { lines: [{ kind: "labour", description: "X", quantity: "0", unitPrice: "1" }] })).rejects.toMatchObject({ message: "Enter quantities like 1 or 2.5." });
    await expect(record(id, { lines: [{ kind: "labour", description: "X", quantity: "1", unitPrice: "abc" }] })).rejects.toMatchObject({ message: "Enter amounts like 1250.00." });
    await expect(record(id, { lines: [{ kind: "labour", description: "X", quantity: "1", unitPrice: "0" }] })).rejects.toMatchObject({ message: "The total must be more than zero." });
    await expect(record(id, { dueOn: "2026-10-01" })).rejects.toMatchObject({ message: "The due date can't be before the invoice date." });
    const { id: unassigned } = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "roofing", title: "Gutter", description: "Loose.", priority: "normal", propertyId: ids.prop }),
    );
    await expect(record(unassigned)).rejects.toMatchObject({ message: "Assign a contractor first." });
  });

  it("shows invoices only to the right people", async () => {
    const id = await job("300");
    const { id: invoiceId } = await record(id);
    await expect(record(id, {}, ids.mc)).rejects.toMatchObject({ code: "forbidden" });
    await expect(record(id, {}, ids.assistant)).rejects.toMatchObject({ code: "forbidden" });
    expect(await as(ids.assistant, (tx, context) => workOrderInvoices(tx, context, { id, propertyId: ids.prop, contractorId: ids.acme }))).toBeNull();
    expect(await as(ids.mc, (tx, context) => getInvoice(tx, context, invoiceId))).toBeNull();

    const owned = (await as(ids.landlord, (tx, context) => getInvoice(tx, context, invoiceId)))!;
    expect(owned).toMatchObject({ staff: false, checks: null, canVerify: false, canVoid: false });
    await expect(review(invoiceId, ids.landlord, { outcome: "verified" })).rejects.toMatchObject({ code: "forbidden" });
    expect((await as(ids.landlord, (tx, context) => listInvoices(tx, context))).every((item) => item.propertyId === ids.prop)).toBe(true);
    expect(await as(ids.otherLandlord, (tx, context) => getInvoice(tx, context, invoiceId))).toBeNull();
    expect(await as(ids.otherLandlord, (tx, context) => listInvoices(tx, context))).toEqual([]);
  });

  it("keeps posted invoices fixed for the app", async () => {
    const attempt = (statement: ReturnType<typeof sql>) => withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(statement), db);
    const denied = { cause: expect.objectContaining({ message: expect.stringMatching(/permission denied/) }) };
    await expect(attempt(sql`update finance.invoices set total = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.invoice_line_items set amount = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.invoice_allocations set amount = 1`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`update finance.invoice_verifications set note = 'x'`)).rejects.toMatchObject(denied);
    await expect(attempt(sql`delete from finance.invoices`)).rejects.toMatchObject(denied);
  });
});
