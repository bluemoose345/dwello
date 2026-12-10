import { sql } from "drizzle-orm";
import { z } from "zod";
import { actsForContractor, holdsAsContractor, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError } from "@/server/http/errors";
import { creditedSql, paidSql } from "@/modules/finance/balances";
import { insertInvoice, parseInvoice } from "@/modules/finance/invoices";
import { decimalToCents } from "@/modules/finance/money";
import { QUOTABLE_STATUSES, insertQuoteVersion, localToday, parseQuoteVersion, type QuoteStatus, type QuoteVersionView } from "@/modules/finance/quotes";
import type { InvoiceStatus } from "@/modules/finance/invoices";
import type { WorkOrderStatus } from "@/modules/maintenance/work-orders";
import { notifyWorkOrderStaff } from "@/modules/notifications/service";

/**
 * Contractor portal, money side (spec 3, Phase 6): a contractor login sees the
 * quote requests sent to its own company and sends its figures as new quote
 * versions, and sends invoices for its own jobs. It never sees other bids,
 * staff notes, budgets, approvals or another company's invoices.
 */

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const textArray = (values: readonly string[]) => `{${values.join(",")}}`;

/** Jobs a contractor may invoice: work has started. */
export const INVOICEABLE_STATUSES: readonly WorkOrderStatus[] = ["in_progress", "on_hold", "completed", "verified", "closed"];

export function canViewQuoteRequests(context: AccessContext): boolean {
  return holdsAsContractor(context, "job.quote");
}

export interface QuoteRequestItem {
  id: string;
  reference: string;
  status: QuoteStatus;
  dueOn: string | null;
  title: string;
  propertyName: string;
  unitNumber: string | null;
  latestTotal: number | null;
  currency: string;
  open: boolean;
}

type QuoteRequestRow = {
  id: string;
  reference: string;
  status: QuoteStatus;
  due_on: string | null;
  contractor_id: string;
  work_order_id: string;
  title: string;
  category: string;
  description: string;
  property_name: string;
  address_line1: string;
  address_line2: string | null;
  city: string;
  region: string | null;
  postal_code: string | null;
  unit_number: string | null;
  latest_total: string | null;
  open: boolean;
};

/** Open: the quote can still take figures (requested or sent, and the job isn't authorized yet). */
const openCondition = sql`(q.status in ('requested', 'received') and w.status = any(${textArray(QUOTABLE_STATUSES)}::text[]) and w.authorized_at is null)`;

const quoteRequestQuery = (context: AccessContext, where: ReturnType<typeof sql>) => sql`
  select q.id, q.reference, q.status, q.due_on::text as due_on, q.contractor_id, w.id as work_order_id, w.title, w.category, w.description,
    p.name as property_name, p.address_line1, p.address_line2, p.city, p.region, p.postal_code, u.unit_number,
    (select qv.total::text from finance.quote_versions qv where qv.quote_id = q.id order by qv.version desc limit 1) as latest_total,
    ${openCondition} as open
  from finance.quotes q
  join maintenance.work_orders w on w.id = q.work_order_id
  join portfolio.properties p on p.id = w.property_id
  left join portfolio.units u on u.id = w.unit_id
  where q.contractor_id = any(${uuidArray(context.contractorIds)}::uuid[]) and w.status <> 'draft' and ${where}`;

const toItem = (row: QuoteRequestRow, currency: string): QuoteRequestItem => ({
  id: row.id,
  reference: row.reference,
  status: row.status,
  dueOn: row.due_on,
  title: row.title,
  propertyName: row.property_name,
  unitNumber: row.unit_number,
  latestTotal: row.latest_total === null ? null : decimalToCents(row.latest_total),
  currency,
  open: row.open,
});

/** Quote requests sent to the login's company: open ones first, by due date. */
export async function listQuoteRequests(tx: Transaction, context: AccessContext, view: "open" | "all" = "open"): Promise<QuoteRequestItem[]> {
  if (!canViewQuoteRequests(context)) return [];
  const result = await tx.execute<QuoteRequestRow>(sql`
    ${quoteRequestQuery(context, view === "open" ? openCondition : sql`true`)}
    order by ${openCondition} desc, (q.status = 'requested') desc, q.due_on nulls last, q.requested_at desc
    limit 300`);
  return result.rows.filter((row) => actsForContractor(context, "job.quote", row.contractor_id)).map((row) => toItem(row, context.organization.currency));
}

export interface ContractorQuoteDetail extends QuoteRequestItem {
  category: string;
  description: string;
  address: string;
  versions: QuoteVersionView[];
  today: string;
}

/** One quote request of the company with the versions it sent; null when unknown or someone else's. */
export async function getContractorQuote(tx: Transaction, context: AccessContext, quoteId: string): Promise<ContractorQuoteDetail | null> {
  if (!canViewQuoteRequests(context) || !z.uuid().safeParse(quoteId).success) return null;
  const result = await tx.execute<QuoteRequestRow>(quoteRequestQuery(context, sql`q.id = ${quoteId}::uuid`));
  const row = result.rows[0];
  if (!row || !actsForContractor(context, "job.quote", row.contractor_id)) return null;
  const today = localToday(context.organization.timezone);
  const versions = await tx.execute<{
    id: string;
    version: number;
    received_on: string;
    valid_until: string | null;
    expired: boolean;
    currency: string;
    labour: string;
    materials: string;
    equipment: string;
    travel: string;
    discount: string;
    tax: string;
    total: string;
    scope: string;
    exclusions: string | null;
    warranty: string | null;
    estimated_start: string | null;
    duration: string | null;
    external_reference: string | null;
    created_at: string | Date;
  }>(sql`
    select qv.id, qv.version, qv.received_on::text as received_on, qv.valid_until::text as valid_until, coalesce(qv.valid_until < ${today}::date, false) as expired,
      qv.currency, qv.labour::text as labour, qv.materials::text as materials, qv.equipment::text as equipment, qv.travel::text as travel,
      qv.discount::text as discount, qv.tax::text as tax, qv.total::text as total, qv.scope, qv.exclusions, qv.warranty,
      qv.estimated_start::text as estimated_start, qv.duration, qv.external_reference, qv.created_at
    from finance.quote_versions qv where qv.quote_id = ${row.id}::uuid order by qv.version desc`);
  const cityLine = [row.city, [row.region, row.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return {
    ...toItem(row, context.organization.currency),
    category: row.category,
    description: row.description,
    address: [row.address_line1, row.address_line2, cityLine].filter(Boolean).join(", "),
    today,
    versions: versions.rows.map((version) => ({
      id: version.id,
      version: Number(version.version),
      receivedOn: version.received_on,
      validUntil: version.valid_until,
      expired: version.expired,
      currency: version.currency,
      amounts: {
        labour: decimalToCents(version.labour),
        materials: decimalToCents(version.materials),
        equipment: decimalToCents(version.equipment),
        travel: decimalToCents(version.travel),
        discount: decimalToCents(version.discount),
        tax: decimalToCents(version.tax),
      },
      total: decimalToCents(version.total),
      scope: version.scope,
      exclusions: version.exclusions,
      warranty: version.warranty,
      estimatedStart: version.estimated_start,
      duration: version.duration,
      externalReference: version.external_reference,
      // Who typed it in stays internal.
      createdByName: null,
      createdAt: new Date(version.created_at),
    })),
  };
}

/** The contractor sends its figures as the quote's next version (received today); staff who manage quotes are told. */
export async function submitQuote(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; version: number }> {
  const parsed = parseQuoteVersion({ ...(typeof raw === "object" && raw !== null ? raw : {}), receivedOn: localToday(context.organization.timezone) });
  const owner = await tx.execute<{ work_order_id: string; contractor_id: string }>(sql`
    select q.work_order_id, q.contractor_id from finance.quotes q where q.id = ${parsed.input.quoteId}::uuid`);
  const found = owner.rows[0];
  if (!found || !actsForContractor(context, "job.quote", found.contractor_id)) throw notFoundError();
  // Work order first, like every work order change.
  const locked = await tx.execute<{ id: string; status: WorkOrderStatus; authorized: boolean }>(sql`
    select w.id, w.status, w.authorized_at is not null as authorized from maintenance.work_orders w where w.id = ${found.work_order_id}::uuid for update`);
  const workOrder = locked.rows[0];
  if (!workOrder || workOrder.status === "draft") throw notFoundError();
  const quoteRow = await tx.execute<{ id: string; reference: string; status: QuoteStatus; contractor_name: string }>(sql`
    select q.id, q.reference, q.status, c.name as contractor_name
    from finance.quotes q join contractors.contractors c on c.id = q.contractor_id where q.id = ${parsed.input.quoteId}::uuid for update of q`);
  const quote = quoteRow.rows[0];
  if (!quote) throw notFoundError();
  if (!QUOTABLE_STATUSES.includes(workOrder.status) || workOrder.authorized) throw new AppError("conflict", "This quote is closed.");
  const inserted = await insertQuoteVersion(tx, context, workOrder.id, quote, parsed);
  await notifyWorkOrderStaff(tx, context, {
    eventType: "quote.contractor_sent",
    workOrderId: workOrder.id,
    title: "Quote Received",
    extra: quote.contractor_name,
    permission: "quote.manage",
  });
  return inserted;
}

export interface JobInvoice {
  id: string;
  externalReference: string;
  invoiceDate: string;
  total: number;
  currency: string;
  status: InvoiceStatus;
  outstanding: number;
}

/** The company's own invoices on one of its jobs (number, date, total and status only). */
export async function jobInvoices(tx: Transaction, context: AccessContext, job: { id: string; contractorId: string }): Promise<JobInvoice[]> {
  if (!actsForContractor(context, "job.invoice", job.contractorId)) return [];
  const result = await tx.execute<{ id: string; external_reference: string; invoice_date: string; total: string; currency: string; status: InvoiceStatus; outstanding: string }>(sql`
    select i.id, i.external_reference, i.invoice_date::text as invoice_date, i.total::text as total, i.currency, i.status,
      (i.total - ${paidSql(sql`i.id`)} - ${creditedSql(sql`i.id`)})::text as outstanding
    from finance.invoices i
    where i.contractor_id = ${job.contractorId}::uuid
      and exists (select 1 from finance.invoice_allocations a where a.invoice_id = i.id and a.work_order_id = ${job.id}::uuid)
    order by i.invoice_date desc, i.created_at desc
    limit 100`);
  return result.rows.map((row) => ({
    id: row.id,
    externalReference: row.external_reference,
    invoiceDate: row.invoice_date,
    total: decimalToCents(row.total),
    currency: row.currency,
    status: row.status,
    outstanding: decimalToCents(row.outstanding),
  }));
}

/** Whether the login may send an invoice for a job in this status. */
export function canInvoiceJob(context: AccessContext, job: { contractorId: string; status: WorkOrderStatus }): boolean {
  return actsForContractor(context, "job.invoice", job.contractorId) && INVOICEABLE_STATUSES.includes(job.status);
}

/** The contractor sends an invoice for its own job once work has started; verifiers are told. */
export async function submitInvoice(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  const parsed = parseInvoice({ ...(typeof raw === "object" && raw !== null ? raw : {}), receivedOn: localToday(context.organization.timezone) });
  const locked = await tx.execute<{ id: string; property_id: string; contractor_id: string | null; title: string; status: WorkOrderStatus }>(sql`
    select w.id, w.property_id, w.contractor_id, w.title, w.status from maintenance.work_orders w where w.id = ${parsed.input.workOrderId}::uuid for update`);
  const workOrder = locked.rows[0];
  if (!workOrder || workOrder.status === "draft" || !workOrder.contractor_id || !actsForContractor(context, "job.view", workOrder.contractor_id)) throw notFoundError();
  if (!actsForContractor(context, "job.invoice", workOrder.contractor_id)) throw forbidden();
  if (!INVOICEABLE_STATUSES.includes(workOrder.status)) throw new AppError("conflict", "Start the job first.");
  return insertInvoice(tx, context, workOrder, workOrder.contractor_id, parsed);
}
