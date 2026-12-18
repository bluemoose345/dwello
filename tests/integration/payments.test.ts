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
import { getInvoice, invoiceTotals, listInvoices, recordInvoice, reviewInvoice, voidInvoice, workOrderInvoices } from "@/modules/finance/invoices";
import { invoicePayments, recordCredit, recordPayment, reversePayment, voidCredit } from "@/modules/finance/payments";
import { createDocument } from "@/modules/documents/service";
import { setObjectStoreForTests } from "@/server/storage";
import { MemoryStore, testPdf } from "@/tests/support/storage";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser, linkParty, pgErrorCode } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("payments and credits", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "mc" | "accounts" | "landlord" | "otherLandlord" | "prop" | "otherProp" | "acme", string>;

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
    ids.org = (await createOrganization(db, "Payment Org")).id;
    ids.prop = await createProperty(db, ids.org, "Tango Terrace");
    ids.otherProp = await createProperty(db, ids.org, "Uniform Union");
    ids.admin = await member("Payment Admin", "org_admin");
    ids.pm = await member("Payment Manager", "property_manager", { propertyId: ids.prop });
    ids.mc = await member("Payment Coordinator", "maintenance_coordinator", { propertyId: ids.prop });
    ids.accounts = await member("Payment Accounts", "accounts_officer");
    ids.landlord = await member("Payment Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.prop, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Payment Landlord"), startsOn: "2020-01-01" });
    ids.otherLandlord = await member("Other Payment Landlord", "landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.otherProp, ownerPartyId: await linkParty(db, ids.org, ids.otherLandlord, "Other Payment Landlord"), startsOn: "2020-01-01" });
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Tango Tiling" }))).id;
    await as(ids.admin, (tx, context) => saveLimits(tx, context, { propertyId: ids.prop, delegatedLimit: "5000", emergencyLimit: "", quotesRequired: 1, rowVersion: null }));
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
  let number = 0;
  /** A completed, authorized job at Tango Terrace with an invoice for 2 x $100; verified unless asked not to. */
  const invoiced = async (verify = true, dueOn = "2026-12-02") => {
    const { id } = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { category: "flooring", title: "Cracked Tile", description: "In the hall.", priority: "normal", propertyId: ids.prop }),
    );
    let current = await workOrder(id);
    await as(ids.admin, (tx, context) => authorizeWork(tx, context, { workOrderId: id, rowVersion: current.rowVersion, amount: "300" }));
    current = await workOrder(id);
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: id, contractorId: ids.acme, rowVersion: current.rowVersion }));
    await status(id, "in_progress");
    await status(id, "completed");
    const { id: invoiceId } = await as(ids.accounts, (tx, context) =>
      recordInvoice(tx, context, {
        workOrderId: id,
        externalReference: `T-${++number}`,
        // A distinct date per invoice, so the duplicate check passes.
        invoiceDate: `2026-11-${String(number % 28 + 1).padStart(2, "0")}`,
        dueOn,
        lines: [{ kind: "labour", description: "Replace the tile.", quantity: "2", unitPrice: "100" }],
      }),
    );
    const copy = await testPdf();
    await as(ids.admin, (tx, context) =>
      createDocument(tx, context, { title: "Invoice Copy", category: "invoice", target: { kind: "invoice", id: invoiceId }, shareWithOwners: false, shareWithTenants: false }, copy),
    );
    if (verify) {
      const detail = (await as(ids.admin, (tx, context) => getInvoice(tx, context, invoiceId)))!;
      await as(ids.pm, (tx, context) => reviewInvoice(tx, context, { invoiceId, rowVersion: detail.rowVersion, outcome: "verified" }));
    }
    return { workOrderId: id, invoiceId };
  };
  const invoice = async (id: string, userId = ids.admin) => (await as(userId, (tx, context) => getInvoice(tx, context, id)))!;
  const money = async (id: string, userId = ids.admin) => {
    const detail = await invoice(id, userId);
    return as(userId, (tx, context) => invoicePayments(tx, context, detail));
  };
  const pay = async (invoiceId: string, amount: string, userId = ids.accounts, extra: Record<string, unknown> = {}) => {
    const current = await invoice(invoiceId);
    return as(userId, (tx, context) => recordPayment(tx, context, { invoiceId, rowVersion: current.rowVersion, paidOn: "2026-12-01", method: "check", transactionReference: "1001", amount, ...extra }));
  };
  const credit = async (invoiceId: string, amount: string, values: Record<string, unknown> = {}, userId = ids.accounts) => {
    const current = await invoice(invoiceId);
    return as(userId, (tx, context) =>
      recordCredit(tx, context, { invoiceId, rowVersion: current.rowVersion, externalReference: `CN-${++number}`, creditDate: "2026-12-01", amount, reason: "Tile left over.", ...values }),
    );
  };

  it("records partial and full payments against a verified invoice", async () => {
    const { workOrderId, invoiceId } = await invoiced();
    expect(await money(invoiceId)).toMatchObject({ paid: 0, credited: 0, outstanding: 20000, entries: [], canPay: true, canCredit: true });
    expect((await as(ids.admin, (tx, context) => listInvoices(tx, context, { open: true }))).find((item) => item.id === invoiceId)).toMatchObject({ outstanding: 20000, overdue: true });

    await pay(invoiceId, "50", ids.accounts, { method: "bank_transfer", transactionReference: "TX-9", note: "First half." });
    expect(await money(invoiceId)).toMatchObject({ paid: 5000, outstanding: 15000, canPay: true });
    await expect(pay(invoiceId, "150.01")).rejects.toMatchObject({ message: "This is more than the balance." });
    await expect(pay(invoiceId, "0")).rejects.toMatchObject({ message: "Enter the amount." });
    await expect(pay(invoiceId, "abc")).rejects.toMatchObject({ message: "Enter amounts like 1250.00." });

    // A form sent twice is refused rather than recorded twice.
    const stale = await invoice(invoiceId);
    await pay(invoiceId, "100");
    await expect(
      as(ids.accounts, (tx, context) => recordPayment(tx, context, { invoiceId, rowVersion: stale.rowVersion, paidOn: "2026-12-01", method: "check", amount: "50" })),
    ).rejects.toMatchObject({ code: "version_conflict" });

    await pay(invoiceId, "50");
    const settled = (await money(invoiceId))!;
    expect(settled).toMatchObject({ paid: 20000, outstanding: 0, canPay: false, canCredit: false });
    expect(settled.entries.map((entry) => [entry.type, entry.method, entry.amount, entry.cancelled])).toEqual([
      ["payment", "bank_transfer", 5000, false],
      ["payment", "check", 10000, false],
      ["payment", "check", 5000, false],
    ]);
    expect(settled.entries[0]).toMatchObject({ externalReference: "TX-9", note: "First half.", byName: "Payment Accounts", canCancel: true });
    await expect(pay(invoiceId, "1")).rejects.toMatchObject({ message: "This is more than the balance." });

    // Paid invoices leave the open list and are no longer overdue.
    expect((await as(ids.admin, (tx, context) => listInvoices(tx, context, { open: true }))).some((item) => item.id === invoiceId)).toBe(false);
    expect((await as(ids.admin, (tx, context) => listInvoices(tx, context))).find((item) => item.id === invoiceId)).toMatchObject({ outstanding: 0, overdue: false });
    expect((await as(ids.admin, (tx, context) => workOrderInvoices(tx, context, { id: workOrderId, propertyId: ids.prop, contractorId: ids.acme })))!.items[0]).toMatchObject({
      total: 20000,
      outstanding: 0,
    });
  });

  it("pays only verified invoices", async () => {
    const { invoiceId } = await invoiced(false);
    await expect(pay(invoiceId, "10")).rejects.toMatchObject({ code: "conflict", message: "Verify the invoice first." });
    expect(await money(invoiceId)).toMatchObject({ canPay: false, canCredit: true });
    expect((await as(ids.admin, (tx, context) => listInvoices(tx, context, { open: true }))).some((item) => item.id === invoiceId)).toBe(true);
  });

  it("reverses a payment with a reason and keeps it on record", async () => {
    const { invoiceId } = await invoiced();
    const { id: paymentId } = await pay(invoiceId, "200");
    expect(await money(invoiceId)).toMatchObject({ outstanding: 0 });
    await expect(as(ids.accounts, (tx, context) => reversePayment(tx, context, { paymentId }))).rejects.toMatchObject({ message: "Give the reason." });
    await as(ids.accounts, (tx, context) => reversePayment(tx, context, { paymentId, note: "Check bounced." }));
    const after = (await money(invoiceId))!;
    expect(after).toMatchObject({ paid: 0, outstanding: 20000, canPay: true });
    expect(after.entries.map((entry) => [entry.type, entry.amount, entry.cancelled, entry.canCancel])).toEqual([
      ["payment", 20000, true, false],
      ["reversal", 20000, false, false],
    ]);
    expect(after.entries[1]).toMatchObject({ note: "Check bounced." });
    await expect(as(ids.accounts, (tx, context) => reversePayment(tx, context, { paymentId, note: "Again." }))).rejects.toMatchObject({
      message: "This payment is already reversed.",
    });
    // The reversal itself can't be reversed.
    await expect(as(ids.accounts, (tx, context) => reversePayment(tx, context, { paymentId: after.entries[1]!.id, note: "Undo." }))).rejects.toMatchObject({ code: "not_found" });
    // Paid again after the bounce.
    await pay(invoiceId, "200");
    expect(await money(invoiceId)).toMatchObject({ paid: 20000, outstanding: 0 });
  });

  it("applies credit notes and voids them with a reason", async () => {
    const { invoiceId } = await invoiced(false);
    const { id: creditId } = await credit(invoiceId, "25", { externalReference: "CN-500" });
    expect(await money(invoiceId)).toMatchObject({ paid: 0, credited: 2500, outstanding: 17500 });
    await expect(credit(invoiceId, "10", { externalReference: "cn-500" })).rejects.toMatchObject({ message: "This credit number is already recorded." });
    await expect(credit(invoiceId, "10", { reason: " " })).rejects.toMatchObject({ message: "Give the reason." });
    await expect(credit(invoiceId, "175.01")).rejects.toMatchObject({ message: "This is more than the balance." });
    await expect(credit(invoiceId, "10", { externalReference: " " })).rejects.toMatchObject({ message: "Enter the credit number." });

    await expect(as(ids.accounts, (tx, context) => voidCredit(tx, context, { creditId }))).rejects.toMatchObject({ message: "Give the reason." });
    await as(ids.accounts, (tx, context) => voidCredit(tx, context, { creditId, note: "Wrong invoice." }));
    const after = (await money(invoiceId))!;
    expect(after).toMatchObject({ credited: 0, outstanding: 20000 });
    expect(after.entries).toEqual([expect.objectContaining({ type: "credit", externalReference: "CN-500", amount: 2500, cancelled: true, canCancel: false, note: "Wrong invoice." })]);
    await expect(as(ids.accounts, (tx, context) => voidCredit(tx, context, { creditId, note: "Again." }))).rejects.toMatchObject({ message: "This credit is already void." });
    // A void credit number can be used again.
    await credit(invoiceId, "25", { externalReference: "CN-500" });
    expect(await money(invoiceId)).toMatchObject({ credited: 2500, outstanding: 17500 });
  });

  it("keeps an invoice with payments or credits from being voided", async () => {
    const { invoiceId } = await invoiced();
    const { id: paymentId } = await pay(invoiceId, "20");
    const { id: creditId } = await credit(invoiceId, "5");
    expect(await invoice(invoiceId)).toMatchObject({ canVoid: false, outstanding: 17500 });
    const voidIt = async () => {
      const current = await invoice(invoiceId);
      return as(ids.accounts, (tx, context) => voidInvoice(tx, context, { invoiceId, rowVersion: current.rowVersion, note: "Duplicate." }));
    };
    await expect(voidIt()).rejects.toMatchObject({ message: "Reverse the payments and credits first." });
    await as(ids.accounts, (tx, context) => reversePayment(tx, context, { paymentId, note: "Sent in error." }));
    await expect(voidIt()).rejects.toMatchObject({ message: "Reverse the payments and credits first." });
    await as(ids.accounts, (tx, context) => voidCredit(tx, context, { creditId, note: "Sent in error." }));
    expect(await invoice(invoiceId)).toMatchObject({ canVoid: true });
    await voidIt();
    expect(await money(invoiceId)).toMatchObject({ outstanding: 0, canPay: false, canCredit: false });
    await expect(credit(invoiceId, "1")).rejects.toMatchObject({ message: "This invoice is void." });
  });

  it("limits payments to finance staff in scope and shows them to the owner", async () => {
    const { invoiceId } = await invoiced();
    const { id: paymentId } = await pay(invoiceId, "40", ids.pm);
    await expect(pay(invoiceId, "10", ids.mc)).rejects.toMatchObject({ status: expect.any(Number) });
    await expect(pay(invoiceId, "10", ids.landlord)).rejects.toMatchObject({ code: "forbidden" });
    await expect(pay(invoiceId, "10", ids.otherLandlord)).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.landlord, (tx, context) => reversePayment(tx, context, { paymentId, note: "No." }))).rejects.toMatchObject({ code: "forbidden" });

    const owner = (await money(invoiceId, ids.landlord))!;
    expect(owner).toMatchObject({ paid: 4000, outstanding: 16000, canPay: false, canCredit: false });
    expect(owner.entries.every((entry) => !entry.canCancel)).toBe(true);
    expect(await as(ids.otherLandlord, (tx, context) => invoicePayments(tx, context, { id: invoiceId, propertyId: ids.prop, status: "verified" }))).toBeNull();
    expect(await as(ids.mc, (tx, context) => invoicePayments(tx, context, { id: invoiceId, propertyId: ids.prop, status: "verified" }))).toBeNull();
  });

  it("totals invoiced and outstanding over the caller's invoices only", async () => {
    const range = { from: "2026-11-01", to: "2026-11-30" };
    const before = await as(ids.landlord, (tx, context) => invoiceTotals(tx, context, range));
    const { invoiceId, workOrderId } = await invoiced();
    await pay(invoiceId, "50");
    const after = await as(ids.landlord, (tx, context) => invoiceTotals(tx, context, range));
    expect(after.invoiced - before.invoiced).toBe(20000);
    expect(after.outstanding - before.outstanding).toBe(15000);
    expect(await as(ids.admin, (tx, context) => invoiceTotals(tx, context, range))).toEqual(after);
    expect(await as(ids.otherLandlord, (tx, context) => invoiceTotals(tx, context, range))).toEqual({ invoiced: 0, outstanding: 0 });
    // Owners see the invoices on their own work orders, without recording.
    expect(await as(ids.landlord, (tx, context) => workOrderInvoices(tx, context, { id: workOrderId, propertyId: ids.prop, contractorId: ids.acme }))).toMatchObject({ canRecord: false, invoiced: 20000 });
    expect(await as(ids.otherLandlord, (tx, context) => workOrderInvoices(tx, context, { id: workOrderId, propertyId: ids.prop, contractorId: ids.acme }))).toBeNull();
  });

  it("keeps payments insert-only for the app", async () => {
    const { invoiceId } = await invoiced();
    const { id: paymentId } = await pay(invoiceId, "10");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`update finance.payments set amount = 1 where id = ${paymentId}::uuid`)))).toBe("42501");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`delete from finance.payment_allocations where payment_id = ${paymentId}::uuid`)))).toBe("42501");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`update finance.credit_notes set amount = 1`)))).toBe("42501");
  });
});
