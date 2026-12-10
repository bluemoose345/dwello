import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { addContact, createContractor } from "@/modules/contractors/service";
import { createInvitation } from "@/modules/identity/invitations";
import { redeemInvitation } from "@/modules/identity/invitation-acceptance";
import { hashInvitationToken } from "@/modules/identity/invitation-tokens";
import { createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { getJob, startJob } from "@/modules/maintenance/jobs";
import { declineQuote, getQuote, recordQuoteVersion, requestQuote } from "@/modules/finance/quotes";
import { getInvoice, reviewInvoice } from "@/modules/finance/invoices";
import { canInvoiceJob, getContractorQuote, jobInvoices, listQuoteRequests, submitInvoice, submitQuote } from "@/modules/finance/contractor-work";
import { listNotifications, notificationPath } from "@/modules/notifications/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser, uniqueSuffix } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

describeDb("contractor quotes and invoices (own company only)", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "prop" | "acme" | "rival" | "pat" | "rae", string>;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function contractorLogin(contactId: string) {
    const address = `money.${uniqueSuffix()}@example.test`;
    const result = await as(ids.admin, (tx, context) => createInvitation(tx, context, { email: address, roleKey: "contractor", scope: "organization", contactId }));
    if (!result.ok) throw result.error;
    return (await redeemInvitation(hashInvitationToken(result.token)!, { provider: "test", subject: randomUUID(), email: address }, null, db)).userId;
  }

  const titles = async (userId: string) => (await as(userId, (tx, context) => listNotifications(tx, context))).map((notice) => notice.title);
  const job = { category: "plumbing", title: "Replace Heater", description: "Old water heater leaks.", priority: "normal" };
  const figures = { scope: "Supply and fit a 40 gallon heater.", amounts: { labour: "600", materials: "900" } };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Contractor Money Org")).id;
    ids.prop = await createProperty(db, ids.org, "Erie Duplex");
    ids.admin = await createUser(db, "Money Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Acme Heating", trades: ["plumbing"] }))).id;
    ids.rival = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Rival Heating", trades: ["plumbing"] }))).id;
    ids.pat = await contractorLogin((await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.acme, name: "Pat Heat", role: "technician" }))).id);
    ids.rae = await contractorLogin((await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.rival, name: "Rae Heat", role: "technician" }))).id);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("shows only the company's own quote requests and takes its figures", async () => {
    const workOrder = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, propertyId: ids.prop }));
    const mine = await as(ids.admin, (tx, context) => requestQuote(tx, context, { workOrderId: workOrder.id, contractorId: ids.acme, dueOn: day(5) }));
    const theirs = await as(ids.admin, (tx, context) => requestQuote(tx, context, { workOrderId: workOrder.id, contractorId: ids.rival }));
    expect(await titles(ids.pat)).toContain("Quote Requested");
    const notice = (await as(ids.pat, (tx, context) => listNotifications(tx, context))).find((item) => item.title === "Quote Requested")!;
    expect(notificationPath("org", notice)).toBe(`/o/org/contractor/quotes/${mine.id}`);

    const list = await as(ids.pat, (tx, context) => listQuoteRequests(tx, context));
    expect(list.map((item) => item.id)).toEqual([mine.id]);
    expect(list[0]).toMatchObject({ status: "requested", dueOn: day(5), title: "Replace Heater", open: true, latestTotal: null });
    expect(await as(ids.pat, (tx, context) => getContractorQuote(tx, context, theirs.id))).toBeNull();
    // Staff never reach quotes through the contractor screens, and a contractor can't use the staff ones.
    expect(await as(ids.admin, (tx, context) => listQuoteRequests(tx, context, "all"))).toEqual([]);
    expect(await as(ids.pat, (tx, context) => getQuote(tx, context, mine.id))).toBeNull();
    await expect(as(ids.pat, (tx, context) => recordQuoteVersion(tx, context, { quoteId: mine.id, receivedOn: day(0), ...figures }))).rejects.toMatchObject({ code: "not_found" });

    await expect(as(ids.pat, (tx, context) => submitQuote(tx, context, { quoteId: mine.id, scope: "", amounts: {} }))).rejects.toMatchObject({ message: "Describe the work quoted." });
    await expect(as(ids.rae, (tx, context) => submitQuote(tx, context, { quoteId: mine.id, ...figures }))).rejects.toMatchObject({ code: "not_found" });
    await as(ids.pat, (tx, context) => submitQuote(tx, context, { quoteId: mine.id, ...figures, externalReference: "Q-77" }));
    expect(await titles(ids.admin)).toContain("Quote Received");

    const detail = (await as(ids.pat, (tx, context) => getContractorQuote(tx, context, mine.id)))!;
    expect(detail).toMatchObject({ status: "received", latestTotal: 150_000, description: "Old water heater leaks." });
    expect(detail.versions).toHaveLength(1);
    expect(detail.versions[0]).toMatchObject({ version: 1, total: 150_000, externalReference: "Q-77", createdByName: null });
    const staff = (await as(ids.admin, (tx, context) => getQuote(tx, context, mine.id)))!;
    expect(staff.versions[0]).toMatchObject({ total: 150_000, scope: figures.scope });

    // Declined: the contractor hears about it and can't send more.
    await as(ids.admin, (tx, context) => declineQuote(tx, context, { quoteId: mine.id, rowVersion: staff.rowVersion, note: "Too high." }));
    expect(await titles(ids.pat)).toContain("Quote Declined");
    expect((await as(ids.pat, (tx, context) => getContractorQuote(tx, context, mine.id)))!.open).toBe(false);
    expect(await as(ids.pat, (tx, context) => listQuoteRequests(tx, context))).toEqual([]);
    await expect(as(ids.pat, (tx, context) => submitQuote(tx, context, { quoteId: mine.id, ...figures }))).rejects.toMatchObject({ message: "This quote is closed." });
  });

  it("sends invoices only for its own started jobs, and hears the review", async () => {
    const created = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, title: "Fix Boiler", propertyId: ids.prop, contractorId: ids.acme }));
    let detail = (await as(ids.pat, (tx, context) => getJob(tx, context, created.id)))!;
    const context = await withScope({ userId: ids.pat, organizationId: ids.org }, (tx) => loadAccessContext(tx, ids.pat, ids.org), db);
    expect(canInvoiceJob(context!, detail)).toBe(false);
    const invoice = { workOrderId: created.id, externalReference: "A-1001", invoiceDate: day(0), lines: [{ kind: "labour", description: "Boiler service", quantity: "2", unitPrice: "95" }], tax: "0" };
    await expect(as(ids.pat, (tx, ctx) => submitInvoice(tx, ctx, invoice))).rejects.toMatchObject({ message: "Start the job first." });
    await as(ids.pat, (tx, ctx) => startJob(tx, ctx, { workOrderId: created.id, rowVersion: detail.rowVersion }));
    detail = (await as(ids.pat, (tx, ctx) => getJob(tx, ctx, created.id)))!;
    expect(canInvoiceJob(context!, detail)).toBe(true);

    await expect(as(ids.rae, (tx, ctx) => submitInvoice(tx, ctx, invoice))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.pat, (tx, ctx) => submitInvoice(tx, ctx, { ...invoice, lines: [] }))).rejects.toMatchObject({ message: "Add a line." });
    const sent = await as(ids.pat, (tx, ctx) => submitInvoice(tx, ctx, invoice));
    await expect(as(ids.pat, (tx, ctx) => submitInvoice(tx, ctx, invoice))).rejects.toMatchObject({ message: "This invoice number is already recorded." });
    expect(await titles(ids.admin)).toContain("Invoice to Verify");

    let mine = await as(ids.pat, (tx, ctx) => jobInvoices(tx, ctx, detail));
    expect(mine).toEqual([expect.objectContaining({ id: sent.id, externalReference: "A-1001", total: 19_000, status: "received" })]);
    expect(await as(ids.rae, (tx, ctx) => jobInvoices(tx, ctx, detail))).toEqual([]);
    expect(await as(ids.pat, (tx, ctx) => getInvoice(tx, ctx, sent.id))).toBeNull();
    const staff = (await as(ids.admin, (tx, ctx) => getInvoice(tx, ctx, sent.id)))!;
    expect(staff).toMatchObject({ contractorId: ids.acme, total: 19_000, status: "received" });
    expect((await as(ids.admin, (tx, ctx) => getWorkOrder(tx, ctx, created.id)))!.events.map((event) => event.eventType)).toContain("invoice_recorded");

    await as(ids.admin, (tx, ctx) => reviewInvoice(tx, ctx, { invoiceId: sent.id, rowVersion: staff.rowVersion, outcome: "disputed", note: "Only one hour on site." }));
    expect(await titles(ids.pat)).toContain("Invoice Disputed");
    mine = await as(ids.pat, (tx, ctx) => jobInvoices(tx, ctx, detail));
    expect(mine[0]!.status).toBe("disputed");
  });
});
