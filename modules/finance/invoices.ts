import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import type { INVOICE_LINE_KINDS, INVOICE_REVIEW_OUTCOMES, INVOICE_STATUSES } from "@/modules/finance/schema";
import { centsToDecimal, decimalToCents, formatMoney, lineAmount, MAX_CENTS, parseCents, parseQuantity } from "@/modules/finance/money";
import { authorizedTotal } from "@/modules/finance/authority";
import { creditedSql, invoiceBalance, paidSql } from "@/modules/finance/balances";
import { localToday } from "@/modules/finance/quotes";
import { workOrderEvent, type WorkOrderStatus } from "@/modules/maintenance/work-orders";
import { notifyInvoiceVerifiers, notifyJobContractor } from "@/modules/notifications/service";

/**
 * Invoices (spec 6): what the contractor actually charged. Recorded against a
 * work order (one property per invoice), itemized, and verified against the
 * contractor, possible duplicates, completion and what was authorized.
 * Invoiced minus authorized is the variance. Posted invoices are never edited:
 * a wrong one is voided with a reason and recorded again.
 */

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];
export type InvoiceReviewOutcome = (typeof INVOICE_REVIEW_OUTCOMES)[number];
export type InvoiceCheckKey = "contractor" | "duplicate" | "completion" | "authorization" | "attachment";

export const LINE_KINDS: readonly InvoiceLineKind[] = ["labour", "materials", "equipment", "travel", "other"];
export const OPEN_INVOICE_STATUSES: readonly InvoiceStatus[] = ["received", "disputed"];
const COMPLETE_STATUSES: readonly WorkOrderStatus[] = ["completed", "verified", "closed"];
const MAX_LINES = 50;

export interface InvoiceListItem {
  id: string;
  reference: string;
  status: InvoiceStatus;
  contractorName: string;
  externalReference: string;
  invoiceDate: string;
  dueOn: string | null;
  total: number;
  currency: string;
  propertyId: string;
  propertyName: string;
  /** Total less live payments and credits; 0 once void. */
  outstanding: number;
  overdue: boolean;
}

export interface InvoiceLineView {
  id: string;
  lineNumber: number;
  kind: InvoiceLineKind;
  description: string;
  /** Hundredths. */
  quantity: number;
  unitPrice: number;
  amount: number;
}

export interface InvoiceAllocationView {
  workOrderId: string;
  workOrderReference: string;
  workOrderTitle: string;
  amount: number;
  /** Authorized for the work order (null: unpriced or not authorized). */
  authorized: number | null;
  /** Everything invoiced against the work order on invoices that aren't void. */
  invoiced: number;
  variance: number | null;
}

export interface InvoiceCheck {
  key: InvoiceCheckKey;
  passed: boolean;
}

export interface InvoiceReviewView {
  id: string;
  outcome: InvoiceReviewOutcome;
  note: string | null;
  failed: InvoiceCheckKey[];
  actorName: string | null;
  createdAt: Date;
}

export interface InvoiceDetail extends InvoiceListItem {
  contractorId: string;
  receivedOn: string;
  subtotal: number;
  tax: number;
  rowVersion: number;
  recordedByName: string | null;
  createdAt: Date;
  lines: InvoiceLineView[];
  allocations: InvoiceAllocationView[];
  /** Staff only. */
  checks: InvoiceCheck[] | null;
  reviews: InvoiceReviewView[];
  staff: boolean;
  canVerify: boolean;
  canDispute: boolean;
  canVoid: boolean;
}

export interface WorkOrderInvoices {
  items: { id: string; reference: string; externalReference: string; invoiceDate: string; amount: number; currency: string; status: InvoiceStatus; total: number; outstanding: number }[];
  invoiced: number;
  authorized: number | null;
  variance: number | null;
  canRecord: boolean;
}

const property = (propertyId: string) => ({ kind: "property" as const, propertyId });
const versionConflict = () => new AppError("version_conflict", "This invoice changed. Refresh the page.");

function viewBasis(context: AccessContext, propertyId: string): "staff" | "owner" | null {
  const basis = accessBasis(context, "invoice.view", property(propertyId));
  return basis === "staff" || basis === "owner" ? basis : null;
}

function propertyClause(context: AccessContext, permission: "invoice.view" | "invoice.verify") {
  const filter = propertyFilter(context, permission);
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return sql`false`;
  return sql`i.property_id in (${sql.join(
    [...filter.propertyIds].map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

type ListRow = {
  id: string;
  reference: string;
  status: InvoiceStatus;
  contractor_name: string;
  external_reference: string;
  invoice_date: string;
  due_on: string | null;
  total: string;
  currency: string;
  property_id: string;
  property_name: string;
  outstanding: string;
};

const listColumns = sql`
  i.id, i.reference, i.status, c.name as contractor_name, i.external_reference, i.invoice_date::text as invoice_date, i.due_on::text as due_on,
  i.total::text as total, i.currency, i.property_id, p.name as property_name,
  (case when i.status = 'voided' then 0 else i.total - b.paid - b.credited end)::text as outstanding`;

const listJoins = sql`
  from finance.invoices i
  join contractors.contractors c on c.id = i.contractor_id
  join portfolio.properties p on p.id = i.property_id
  cross join lateral (select ${paidSql(sql`i.id`)} as paid, ${creditedSql(sql`i.id`)} as credited) b`;

/** Waiting on review, or verified and not fully settled. */
const openClause = sql`(i.status in ('received', 'disputed') or (i.status = 'verified' and i.total - b.paid - b.credited > 0))`;

function toListItem(row: ListRow, today: string): InvoiceListItem {
  const outstanding = decimalToCents(row.outstanding);
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    contractorName: row.contractor_name,
    externalReference: row.external_reference,
    invoiceDate: row.invoice_date,
    dueOn: row.due_on,
    total: decimalToCents(row.total),
    currency: row.currency,
    propertyId: row.property_id,
    propertyName: row.property_name,
    outstanding,
    overdue: row.due_on !== null && row.due_on < today && outstanding > 0,
  };
}

/** Invoices the caller may see: open ones first, then by invoice date. */
export async function listInvoices(tx: Transaction, context: AccessContext, options: { open?: boolean } = {}): Promise<InvoiceListItem[]> {
  const result = await tx.execute<ListRow>(sql`
    select ${listColumns} ${listJoins}
    where ${propertyClause(context, "invoice.view")}
      ${options.open ? sql`and ${openClause}` : sql``}
    order by ${openClause} desc, i.invoice_date desc, i.reference desc
    limit 200`);
  const today = localToday(context.organization.timezone);
  return result.rows.map((row) => toListItem(row, today));
}

/** Invoiced (by invoice date) in a period, and outstanding now, over the invoices the caller may see. */
export async function invoiceTotals(tx: Transaction, context: AccessContext, period: { from: string; to: string }): Promise<{ invoiced: number; outstanding: number }> {
  const result = await tx.execute<{ invoiced: string; outstanding: string }>(sql`
    select
      coalesce(sum(i.total) filter (where i.status <> 'voided' and i.invoice_date between ${period.from}::date and ${period.to}::date), 0)::text as invoiced,
      coalesce(sum(i.total - b.paid - b.credited) filter (where i.status <> 'voided'), 0)::text as outstanding
    ${listJoins}
    where ${propertyClause(context, "invoice.view")}`);
  const row = result.rows[0];
  return { invoiced: decimalToCents(row?.invoiced ?? "0"), outstanding: decimalToCents(row?.outstanding ?? "0") };
}

/** Invoices waiting for verification by this person (nav badge). */
export async function invoicesToVerifyCount(tx: Transaction, context: AccessContext): Promise<number> {
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from finance.invoices i where i.status = 'received' and ${propertyClause(context, "invoice.verify")}`);
  return Number(result.rows[0]?.count ?? 0);
}

async function allocationsFor(tx: Transaction, invoiceId: string): Promise<InvoiceAllocationView[]> {
  const result = await tx.execute<{
    work_order_id: string;
    reference: string;
    title: string;
    amount: string;
    invoiced: string;
  }>(sql`
    select a.work_order_id, w.reference, w.title, a.amount::text as amount,
      (select coalesce(sum(x.amount), 0)::text from finance.invoice_allocations x join finance.invoices xi on xi.id = x.invoice_id
        where x.work_order_id = a.work_order_id and xi.status <> 'voided') as invoiced
    from finance.invoice_allocations a join maintenance.work_orders w on w.id = a.work_order_id
    where a.invoice_id = ${invoiceId}::uuid order by w.reference`);
  const allocations: InvoiceAllocationView[] = [];
  for (const row of result.rows) {
    const authorized = await authorizedTotal(tx, row.work_order_id);
    const invoiced = decimalToCents(row.invoiced);
    allocations.push({
      workOrderId: row.work_order_id,
      workOrderReference: row.reference,
      workOrderTitle: row.title,
      amount: decimalToCents(row.amount),
      authorized,
      invoiced,
      variance: authorized === null ? null : invoiced - authorized,
    });
  }
  return allocations;
}

/**
 * The verification checks (spec 6), as they stand now: the work orders are
 * the contractor's, no other live invoice from the contractor has the same
 * number or the same date and total, the work is complete, what was invoiced
 * is within what was authorized, and a copy of the invoice is filed with it.
 */
async function invoiceChecks(tx: Transaction, invoiceId: string): Promise<InvoiceCheck[]> {
  const result = await tx.execute<{ contractor: boolean; duplicate: boolean; completion: boolean; authorized: boolean; attachment: boolean }>(sql`
    select
      not exists (
        select 1 from finance.invoice_allocations a join maintenance.work_orders w on w.id = a.work_order_id
        where a.invoice_id = i.id and w.contractor_id is distinct from i.contractor_id) as contractor,
      not exists (
        select 1 from finance.invoices o
        where o.contractor_id = i.contractor_id and o.id <> i.id and o.status <> 'voided'
          and (lower(o.external_reference) = lower(i.external_reference) or (o.invoice_date = i.invoice_date and o.total = i.total))) as duplicate,
      not exists (
        select 1 from finance.invoice_allocations a join maintenance.work_orders w on w.id = a.work_order_id
        where a.invoice_id = i.id and w.status not in (${sql.join(
          COMPLETE_STATUSES.map((status) => sql`${status}`),
          sql`, `,
        )})) as completion,
      not exists (
        select 1 from finance.invoice_allocations a join maintenance.work_orders w on w.id = a.work_order_id
        where a.invoice_id = i.id and (
          w.authorized_at is null
          or (select sum(z.amount) from finance.work_authorizations z where z.work_order_id = w.id) <
             (select sum(x.amount) from finance.invoice_allocations x join finance.invoices xi on xi.id = x.invoice_id
              where x.work_order_id = w.id and xi.status <> 'voided'))) as authorized,
      exists (
        select 1 from documents.document_links l join documents.documents d on d.id = l.document_id
        where l.invoice_id = i.id and d.archived_at is null) as attachment
    from finance.invoices i where i.id = ${invoiceId}::uuid`);
  const row = result.rows[0];
  if (!row) return [];
  return [
    { key: "contractor", passed: row.contractor },
    { key: "duplicate", passed: row.duplicate },
    { key: "completion", passed: row.completion },
    { key: "authorization", passed: row.authorized },
    { key: "attachment", passed: row.attachment },
  ];
}

export async function getInvoice(tx: Transaction, context: AccessContext, invoiceId: string): Promise<InvoiceDetail | null> {
  if (!z.uuid().safeParse(invoiceId).success) return null;
  const result = await tx.execute<
    ListRow & { contractor_id: string; received_on: string; subtotal: string; tax: string; row_version: number; recorded_by_name: string | null; created_at: string | Date }
  >(sql`
    select ${listColumns}, i.contractor_id, i.received_on::text as received_on, i.subtotal::text as subtotal, i.tax::text as tax, i.row_version, i.created_at,
      (select up.display_name from identity.user_profiles up where up.user_id = i.created_by) as recorded_by_name
    ${listJoins}
    where i.id = ${invoiceId}::uuid`);
  const row = result.rows[0];
  if (!row) return null;
  const basis = viewBasis(context, row.property_id);
  if (!basis) return null;
  const lines = await tx.execute<{ id: string; line_number: number; kind: InvoiceLineKind; description: string; quantity: string; unit_price: string; amount: string }>(sql`
    select l.id, l.line_number, l.kind, l.description, l.quantity::text as quantity, l.unit_price::text as unit_price, l.amount::text as amount
    from finance.invoice_line_items l where l.invoice_id = ${row.id}::uuid order by l.line_number`);
  const reviews = await tx.execute<{ id: string; outcome: InvoiceReviewOutcome; note: string | null; checks: InvoiceCheck[]; actor_name: string | null; created_at: string | Date }>(sql`
    select v.id, v.outcome, v.note, v.checks, v.created_at,
      (select up.display_name from identity.user_profiles up where up.user_id = v.actor_user_id) as actor_name
    from finance.invoice_verifications v where v.invoice_id = ${row.id}::uuid order by v.created_at, v.id`);
  const staff = basis === "staff";
  const target = property(row.property_id);
  const verifier = staff && accessBasis(context, "invoice.verify", target) === "staff";
  const manager = staff && accessBasis(context, "invoice.manage", target) === "staff";
  return {
    ...toListItem(row, localToday(context.organization.timezone)),
    contractorId: row.contractor_id,
    receivedOn: row.received_on,
    subtotal: decimalToCents(row.subtotal),
    tax: decimalToCents(row.tax),
    rowVersion: Number(row.row_version),
    recordedByName: row.recorded_by_name,
    createdAt: new Date(row.created_at),
    lines: lines.rows.map((line) => ({
      id: line.id,
      lineNumber: Number(line.line_number),
      kind: line.kind,
      description: line.description,
      quantity: decimalToCents(line.quantity),
      unitPrice: decimalToCents(line.unit_price),
      amount: decimalToCents(line.amount),
    })),
    allocations: await allocationsFor(tx, row.id),
    checks: staff ? await invoiceChecks(tx, row.id) : null,
    reviews: reviews.rows.map((review) => ({
      id: review.id,
      outcome: review.outcome,
      note: review.note,
      failed: (Array.isArray(review.checks) ? review.checks : []).filter((check) => !check.passed).map((check) => check.key),
      actorName: review.actor_name,
      createdAt: new Date(review.created_at),
    })),
    staff,
    canVerify: verifier && (row.status === "received" || row.status === "disputed"),
    canDispute: verifier && row.status === "received",
    // Payments and credits are reversed or voided first, so nothing settles a void invoice.
    canVoid: manager && row.status !== "voided" && decimalToCents(row.outstanding) === decimalToCents(row.total),
  };
}

/** Invoices against a work order, with the variance (staff who may see invoices). */
export async function workOrderInvoices(
  tx: Transaction,
  context: AccessContext,
  workOrder: { id: string; propertyId: string; contractorId: string | null },
): Promise<WorkOrderInvoices | null> {
  const target = property(workOrder.propertyId);
  const basis = accessBasis(context, "invoice.view", target);
  if (basis !== "staff" && basis !== "owner") return null;
  const result = await tx.execute<{ id: string; reference: string; external_reference: string; invoice_date: string; amount: string; currency: string; status: InvoiceStatus; total: string; outstanding: string }>(sql`
    select i.id, i.reference, i.external_reference, i.invoice_date::text as invoice_date, a.amount::text as amount, i.currency, i.status, i.total::text as total,
      (case when i.status = 'voided' then 0 else i.total - ${paidSql(sql`i.id`)} - ${creditedSql(sql`i.id`)} end)::text as outstanding
    from finance.invoice_allocations a join finance.invoices i on i.id = a.invoice_id
    where a.work_order_id = ${workOrder.id}::uuid order by i.invoice_date, i.reference`);
  const items = result.rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    externalReference: row.external_reference,
    invoiceDate: row.invoice_date,
    amount: decimalToCents(row.amount),
    currency: row.currency,
    status: row.status,
    total: decimalToCents(row.total),
    outstanding: decimalToCents(row.outstanding),
  }));
  const invoiced = items.filter((item) => item.status !== "voided").reduce((sum, item) => sum + item.amount, 0);
  const authorized = await authorizedTotal(tx, workOrder.id);
  return {
    items,
    invoiced,
    authorized,
    variance: authorized === null || items.length === 0 ? null : invoiced - authorized,
    canRecord: workOrder.contractorId !== null && accessBasis(context, "invoice.manage", target) === "staff",
  };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

async function audit(tx: Transaction, context: AccessContext, action: string, invoiceId: string, details: Record<string, unknown>) {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType: "invoice", resourceId: invoiceId, outcome: "success", details });
}

const optionalText = (max: number) => z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(max).optional());
const optionalDate = z.preprocess((value) => (value === "" || value == null ? undefined : value), z.iso.date().optional());

const lineInput = z.object({
  kind: z.enum(["labour", "materials", "equipment", "travel", "other"]),
  description: z.string().trim().min(1).max(500),
  quantity: z.string().max(20),
  unitPrice: z.string().max(20),
});

const recordInput = z.object({
  workOrderId: z.uuid(),
  externalReference: z.string().trim().min(1).max(100),
  invoiceDate: z.iso.date(),
  dueOn: optionalDate,
  receivedOn: optionalDate,
  tax: z.string().max(20).optional(),
  lines: z.array(lineInput).min(1).max(MAX_LINES),
});

function recordError(issue: z.core.$ZodIssue | undefined) {
  const [field, , part] = issue?.path ?? [];
  switch (field) {
    case "externalReference":
      return validationFailed("Enter the invoice number.", { field: "externalReference" });
    case "invoiceDate":
      return validationFailed("Enter the invoice date.", { field: "invoiceDate" });
    case "dueOn":
    case "receivedOn":
      return validationFailed("Enter a valid date.", { field: String(field) });
    case "lines":
      if (part === "description") return validationFailed("Describe each line.", { field: "lines" });
      return validationFailed("Add a line.", { field: "lines" });
    default:
      return validationFailed("Check the invoice and try again.");
  }
}

type InvoiceLine = { number: number; kind: (typeof lineInput.shape.kind.options)[number]; description: string; quantity: number; unitPrice: number; amount: number };
export type ParsedInvoice = { input: z.infer<typeof recordInput>; lines: InvoiceLine[]; subtotal: number; tax: number; total: number };

/** Checks an invoice's fields and lines (amounts in cents). */
export function parseInvoice(raw: unknown): ParsedInvoice {
  const parsed = recordInput.safeParse(raw);
  if (!parsed.success) throw recordError(parsed.error.issues[0]);
  const input = parsed.data;
  if (input.dueOn && input.dueOn < input.invoiceDate) throw validationFailed("The due date can't be before the invoice date.", { field: "dueOn" });

  const lines = input.lines.map((line, index) => {
    const quantity = parseQuantity(line.quantity);
    if (quantity === null) throw validationFailed("Enter quantities like 1 or 2.5.", { field: "lines" });
    const unitPrice = parseCents(line.unitPrice);
    if (unitPrice === null) throw validationFailed("Enter amounts like 1250.00.", { field: "lines" });
    const amount = lineAmount(quantity, unitPrice);
    if (amount > MAX_CENTS) throw validationFailed("Enter amounts like 1250.00.", { field: "lines" });
    return { number: index + 1, kind: line.kind, description: line.description, quantity, unitPrice, amount };
  });
  const tax = parseCents(input.tax);
  if (tax === null) throw validationFailed("Enter amounts like 1250.00.", { field: "tax" });
  const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
  const total = subtotal + tax;
  if (total <= 0) throw validationFailed("The total must be more than zero.", { field: "lines" });
  if (total > MAX_CENTS) throw validationFailed("Enter amounts like 1250.00.", { field: "lines" });
  return { input, lines, subtotal, tax, total };
}

/** Records a contractor's invoice against a work order and allocates it in full. */
export async function recordInvoice(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  const parsed = parseInvoice(raw);
  const input = parsed.input;
  const locked = await tx.execute<{ id: string; property_id: string; contractor_id: string | null; title: string; reference: string }>(sql`
    select w.id, w.property_id, w.contractor_id, w.title, w.reference from maintenance.work_orders w where w.id = ${input.workOrderId}::uuid for update`);
  const workOrder = locked.rows[0];
  if (!workOrder) throw notFoundError();
  const target = property(workOrder.property_id);
  if (accessBasis(context, "invoice.manage", target) !== "staff") {
    if (accessBasis(context, "work_order.view", target) !== "staff") throw notFoundError();
    throw forbidden();
  }
  if (!workOrder.contractor_id) throw new AppError("conflict", "Assign a contractor first.");
  const contractorId = workOrder.contractor_id;

  return insertInvoice(tx, context, workOrder, contractorId, parsed);
}

/** Inserts an invoice for a locked work order and its contractor, allocates it in full and tells the verifiers. */
export async function insertInvoice(
  tx: Transaction,
  context: AccessContext,
  workOrder: { id: string; property_id: string; title: string },
  contractorId: string,
  { input, lines, subtotal, tax, total }: ParsedInvoice,
): Promise<{ id: string; reference: string }> {
  const duplicate = await tx.execute<{ id: string }>(sql`
    select i.id from finance.invoices i
    where i.contractor_id = ${contractorId}::uuid and lower(i.external_reference) = lower(${input.externalReference}) and i.status <> 'voided'`);
  if (duplicate.rows.length > 0) throw new AppError("conflict", "This invoice number is already recorded.");

  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'INV') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate an invoice reference");
  const currency = context.organization.currency;
  const receivedOn = input.receivedOn ?? localToday(context.organization.timezone);
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.invoices (organization_id, reference, property_id, contractor_id, external_reference, invoice_date, due_on, received_on,
      currency, subtotal, tax, total, created_by, updated_by)
    values (${context.organization.id}::uuid, ${reference}, ${workOrder.property_id}::uuid, ${contractorId}::uuid, ${input.externalReference},
      ${input.invoiceDate}::date, ${input.dueOn ?? null}::date, ${receivedOn}::date, ${currency},
      ${centsToDecimal(subtotal)}::numeric, ${centsToDecimal(tax)}::numeric, ${centsToDecimal(total)}::numeric,
      ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  for (const line of lines) {
    await tx.execute(sql`
      insert into finance.invoice_line_items (organization_id, invoice_id, line_number, kind, description, quantity, unit_price, amount)
      values (${context.organization.id}::uuid, ${id}::uuid, ${line.number}, ${line.kind}, ${line.description},
        ${centsToDecimal(line.quantity)}::numeric, ${centsToDecimal(line.unitPrice)}::numeric, ${centsToDecimal(line.amount)}::numeric)`);
  }
  await tx.execute(sql`
    insert into finance.invoice_allocations (organization_id, invoice_id, work_order_id, amount)
    values (${context.organization.id}::uuid, ${id}::uuid, ${workOrder.id}::uuid, ${centsToDecimal(total)}::numeric)`);

  const money = formatMoney(total, currency);
  await workOrderEvent(tx, context, workOrder.id, { eventType: "invoice_recorded", toValue: `${reference} · ${money}` });
  await audit(tx, context, "invoice.recorded", id, {
    reference,
    workOrderId: workOrder.id,
    contractorId,
    externalReference: input.externalReference,
    subtotal: centsToDecimal(subtotal),
    tax: centsToDecimal(tax),
    total: centsToDecimal(total),
    currency,
  });
  await notifyInvoiceVerifiers(tx, context, {
    eventType: "invoice.recorded",
    invoiceId: id,
    propertyId: workOrder.property_id,
    title: "Invoice to Verify",
    detail: `${reference} · ${workOrder.title} · ${money}`,
  });
  return { id, reference };
}

async function lockInvoice(tx: Transaction, context: AccessContext, invoiceId: string, rowVersion: number) {
  if (!z.uuid().safeParse(invoiceId).success) throw notFoundError();
  const result = await tx.execute<{ id: string; reference: string; property_id: string; status: InvoiceStatus; row_version: number }>(sql`
    select i.id, i.reference, i.property_id, i.status, i.row_version from finance.invoices i where i.id = ${invoiceId}::uuid for update`);
  const row = result.rows[0];
  if (!row || viewBasis(context, row.property_id) === null) throw notFoundError();
  return { ...row, current: Number(row.row_version) === rowVersion };
}

async function review(tx: Transaction, context: AccessContext, invoiceId: string, outcome: InvoiceReviewOutcome, checks: InvoiceCheck[], note: string | null) {
  await tx.execute(sql`
    insert into finance.invoice_verifications (organization_id, invoice_id, outcome, checks, note, actor_user_id, created_at)
    values (${context.organization.id}::uuid, ${invoiceId}::uuid, ${outcome}, ${JSON.stringify(checks)}::jsonb, ${note}, ${context.userId}::uuid, clock_timestamp())`);
  await tx.execute(sql`update finance.invoices set status = ${outcome}, updated_by = ${context.userId}::uuid where id = ${invoiceId}::uuid`);
  // The contractor hears the outcome on the job the invoice is for (status only, never the note).
  const jobs = await tx.execute<{ work_order_id: string; external_reference: string }>(sql`
    select a.work_order_id, i.external_reference from finance.invoice_allocations a
    join finance.invoices i on i.id = a.invoice_id join maintenance.work_orders w on w.id = a.work_order_id
    where a.invoice_id = ${invoiceId}::uuid and w.contractor_id = i.contractor_id`);
  for (const job of jobs.rows) {
    await notifyJobContractor(tx, context, { eventType: `invoice.${outcome}`, workOrderId: job.work_order_id, title: INVOICE_NOTICES[outcome], extra: job.external_reference });
  }
}

const INVOICE_NOTICES: Record<InvoiceReviewOutcome, string> = { verified: "Invoice Verified", disputed: "Invoice Disputed", voided: "Invoice Void" };

const reviewInput = z.object({
  invoiceId: z.uuid(),
  rowVersion: z.number().int().positive(),
  outcome: z.enum(["verified", "disputed"]),
  note: optionalText(2000),
});

/**
 * Verifies an invoice, or disputes it with a reason. Verifying while a check
 * fails needs the reason too; the checks are kept with the decision.
 */
export async function reviewInvoice(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = reviewInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the decision and try again.");
  const input = parsed.data;
  const invoice = await lockInvoice(tx, context, input.invoiceId, input.rowVersion);
  if (accessBasis(context, "invoice.verify", property(invoice.property_id)) !== "staff") throw forbidden();
  if (!invoice.current) throw versionConflict();
  const allowed = input.outcome === "verified" ? invoice.status === "received" || invoice.status === "disputed" : invoice.status === "received";
  if (!allowed) throw new AppError("conflict", "This invoice can't be changed now.");
  const checks = await invoiceChecks(tx, invoice.id);
  const failed = checks.filter((check) => !check.passed).map((check) => check.key);
  if (!input.note && (input.outcome === "disputed" || failed.length > 0)) throw validationFailed("Give the reason.", { field: "note" });
  await review(tx, context, invoice.id, input.outcome, checks, input.note ?? null);
  await audit(tx, context, `invoice.${input.outcome}`, invoice.id, { failed, note: input.note ?? null });
}

const voidInput = z.object({ invoiceId: z.uuid(), rowVersion: z.number().int().positive(), note: optionalText(2000) });

/** Voids an invoice with a reason; it stays on record and its number can be used again. */
export async function voidInvoice(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = voidInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the reason and try again.");
  const input = parsed.data;
  const invoice = await lockInvoice(tx, context, input.invoiceId, input.rowVersion);
  if (accessBasis(context, "invoice.manage", property(invoice.property_id)) !== "staff") throw forbidden();
  if (!invoice.current) throw versionConflict();
  if (invoice.status === "voided") throw new AppError("conflict", "This invoice is already void.");
  const balance = await invoiceBalance(tx, invoice.id);
  if (balance.paid > 0 || balance.credited > 0) throw new AppError("conflict", "Reverse the payments and credits first.");
  if (!input.note) throw validationFailed("Give the reason.", { field: "note" });
  await review(tx, context, invoice.id, "voided", await invoiceChecks(tx, invoice.id), input.note);
  await audit(tx, context, "invoice.voided", invoice.id, { reason: input.note });
}

/** The work order a new invoice is recorded against, if the caller may record one. */
export async function invoiceTarget(
  tx: Transaction,
  context: AccessContext,
  workOrderId: string,
): Promise<{ id: string; reference: string; title: string; propertyName: string; contractorName: string; authorized: number | null; invoiced: number } | null> {
  if (!z.uuid().safeParse(workOrderId).success) return null;
  const result = await tx.execute<{ id: string; reference: string; title: string; property_id: string; property_name: string; contractor_name: string | null }>(sql`
    select w.id, w.reference, w.title, w.property_id, p.name as property_name, c.name as contractor_name
    from maintenance.work_orders w join portfolio.properties p on p.id = w.property_id left join contractors.contractors c on c.id = w.contractor_id
    where w.id = ${workOrderId}::uuid`);
  const row = result.rows[0];
  if (!row || !row.contractor_name || accessBasis(context, "invoice.manage", property(row.property_id)) !== "staff") return null;
  const invoiced = await tx.execute<{ total: string }>(sql`
    select coalesce(sum(a.amount), 0)::text as total from finance.invoice_allocations a join finance.invoices i on i.id = a.invoice_id
    where a.work_order_id = ${row.id}::uuid and i.status <> 'voided'`);
  return {
    id: row.id,
    reference: row.reference,
    title: row.title,
    propertyName: row.property_name,
    contractorName: row.contractor_name,
    authorized: await authorizedTotal(tx, row.id),
    invoiced: decimalToCents(invoiced.rows[0]?.total ?? "0"),
  };
}
