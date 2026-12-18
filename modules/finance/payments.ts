import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import type { PAYMENT_METHODS } from "@/modules/finance/schema";
import { invoiceBalance } from "@/modules/finance/balances";
import { centsToDecimal, decimalToCents, parseCents } from "@/modules/finance/money";

/**
 * Payments and credits on invoices (spec 6). Dwello records payments made
 * outside it and never moves money. Each payment and credit is allocated to
 * the invoice it settles and can't exceed what is outstanding. Corrections
 * are explicit: a payment is reversed by a new reversal row, a credit note is
 * voided with a reason. Every change also bumps the invoice's row_version, so
 * a form sent twice is refused rather than recorded twice.
 */

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const METHODS: readonly PaymentMethod[] = ["check", "bank_transfer", "card", "cash", "other"];

export interface InvoiceMoneyEntry {
  id: string;
  type: "payment" | "reversal" | "credit";
  date: string;
  method: PaymentMethod | null;
  /** What the payer or contractor wrote: a check or transfer number, or a credit note number. */
  externalReference: string | null;
  amount: number;
  note: string | null;
  /** A payment that was reversed, or a credit note that was voided. */
  cancelled: boolean;
  byName: string | null;
  createdAt: Date;
  canCancel: boolean;
}

export interface InvoicePayments {
  paid: number;
  credited: number;
  outstanding: number;
  entries: InvoiceMoneyEntry[];
  canPay: boolean;
  canCredit: boolean;
}

const property = (propertyId: string) => ({ kind: "property" as const, propertyId });
const versionConflict = () => new AppError("version_conflict", "This invoice changed. Refresh the page.");

function canView(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "invoice.view", property(propertyId));
  return basis === "staff" || basis === "owner";
}

function canManage(context: AccessContext, propertyId: string): boolean {
  return accessBasis(context, "payment.manage", property(propertyId)) === "staff";
}

/** Payments, reversals and credits on an invoice, for those who may see the invoice. */
export async function invoicePayments(
  tx: Transaction,
  context: AccessContext,
  invoice: { id: string; propertyId: string; status: string },
): Promise<InvoicePayments | null> {
  if (!canView(context, invoice.propertyId)) return null;
  const manage = canManage(context, invoice.propertyId);
  const rows = await tx.execute<{
    id: string;
    type: "payment" | "reversal" | "credit";
    date: string;
    method: PaymentMethod | null;
    reference: string | null;
    amount: string;
    note: string | null;
    cancelled: boolean;
    by_name: string | null;
    created_at: string | Date;
  }>(sql`
    select p.id, p.kind as type, p.paid_on::text as date, p.method, p.transaction_reference as reference,
      (case when p.kind = 'reversal' then (select x.amount from finance.payment_allocations x where x.payment_id = p.reverses_payment_id and x.invoice_id = ${invoice.id}::uuid) else pa.amount end)::text as amount,
      p.note, exists (select 1 from finance.payments r where r.reverses_payment_id = p.id) as cancelled,
      (select up.display_name from identity.user_profiles up where up.user_id = p.created_by) as by_name, p.created_at
    from finance.payments p
    left join finance.payment_allocations pa on pa.payment_id = p.id and pa.invoice_id = ${invoice.id}::uuid
    where pa.id is not null
       or p.reverses_payment_id in (select x.payment_id from finance.payment_allocations x where x.invoice_id = ${invoice.id}::uuid)
    union all
    select cn.id, 'credit', cn.credit_date::text, null, cn.external_reference, ca.amount::text, coalesce(cn.void_reason, cn.reason), cn.voided_at is not null,
      (select up.display_name from identity.user_profiles up where up.user_id = cn.created_by), cn.created_at
    from finance.credit_allocations ca join finance.credit_notes cn on cn.id = ca.credit_note_id
    where ca.invoice_id = ${invoice.id}::uuid
    order by created_at, id`);
  const balance = await invoiceBalance(tx, invoice.id);
  return {
    ...balance,
    entries: rows.rows.map((row) => ({
      id: row.id,
      type: row.type,
      date: row.date,
      method: row.method,
      externalReference: row.reference,
      amount: decimalToCents(row.amount),
      note: row.note,
      cancelled: Boolean(row.cancelled),
      byName: row.by_name,
      createdAt: new Date(row.created_at),
      canCancel: manage && row.type !== "reversal" && !row.cancelled,
    })),
    canPay: manage && invoice.status === "verified" && balance.outstanding > 0,
    canCredit: manage && invoice.status !== "voided" && balance.outstanding > 0,
  };
}

/** Locks the invoice (serializing every money change on it) and checks the caller may record against it. */
async function lockInvoice(tx: Transaction, context: AccessContext, invoiceId: string, rowVersion: number | null) {
  if (!z.uuid().safeParse(invoiceId).success) throw notFoundError();
  const result = await tx.execute<{ id: string; reference: string; property_id: string; contractor_id: string; status: string; currency: string; row_version: number }>(sql`
    select i.id, i.reference, i.property_id, i.contractor_id, i.status, i.currency, i.row_version from finance.invoices i where i.id = ${invoiceId}::uuid for update`);
  const row = result.rows[0];
  if (!row || !canView(context, row.property_id)) throw notFoundError();
  if (!canManage(context, row.property_id)) throw forbidden();
  if (rowVersion !== null && Number(row.row_version) !== rowVersion) throw versionConflict();
  return row;
}

/** Bumps the invoice's row_version (app.touch_row) so a repeated form is refused. */
async function touch(tx: Transaction, context: AccessContext, invoiceId: string) {
  await tx.execute(sql`update finance.invoices set updated_by = ${context.userId}::uuid where id = ${invoiceId}::uuid`);
}

async function audit(tx: Transaction, context: AccessContext, action: string, resourceType: string, resourceId: string, details: Record<string, unknown>) {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType, resourceId, outcome: "success", details });
}

function amountWithin(raw: string, outstanding: number): number {
  const amount = parseCents(raw);
  if (amount === null) throw validationFailed("Enter amounts like 1250.00.", { field: "amount" });
  if (amount === 0) throw validationFailed("Enter the amount.", { field: "amount" });
  if (amount > outstanding) throw validationFailed("This is more than the balance.", { field: "amount" });
  return amount;
}

const optionalText = (max: number) => z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(max).optional());

const paymentInput = z.object({
  invoiceId: z.uuid(),
  rowVersion: z.number().int().positive(),
  paidOn: z.iso.date(),
  method: z.enum(["check", "bank_transfer", "card", "cash", "other"]),
  transactionReference: optionalText(100),
  amount: z.string().max(20),
  note: optionalText(2000),
});

/** Records a payment (full or partial) on a verified invoice. */
export async function recordPayment(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const parsed = paymentInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "paidOn") throw validationFailed("Enter the payment date.", { field });
    if (field === "method") throw validationFailed("Choose a method.", { field });
    throw validationFailed("Check the payment and try again.", { field });
  }
  const input = parsed.data;
  const invoice = await lockInvoice(tx, context, input.invoiceId, input.rowVersion);
  if (invoice.status !== "verified") throw new AppError("conflict", "Verify the invoice first.");
  const { outstanding } = await invoiceBalance(tx, invoice.id);
  const amount = amountWithin(input.amount, outstanding);
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.payments (organization_id, kind, property_id, contractor_id, paid_on, method, transaction_reference, amount, currency, note, created_by)
    values (${context.organization.id}::uuid, 'payment', ${invoice.property_id}::uuid, ${invoice.contractor_id}::uuid, ${input.paidOn}::date, ${input.method},
      ${input.transactionReference ?? null}, ${centsToDecimal(amount)}::numeric, ${invoice.currency}, ${input.note ?? null}, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await tx.execute(sql`
    insert into finance.payment_allocations (organization_id, payment_id, invoice_id, amount)
    values (${context.organization.id}::uuid, ${id}::uuid, ${invoice.id}::uuid, ${centsToDecimal(amount)}::numeric)`);
  await touch(tx, context, invoice.id);
  await audit(tx, context, "payment.recorded", "payment", id, {
    invoiceId: invoice.id,
    amount: centsToDecimal(amount),
    method: input.method,
    paidOn: input.paidOn,
    outstandingBefore: centsToDecimal(outstanding),
  });
  return { id };
}

const reverseInput = z.object({ paymentId: z.uuid(), note: optionalText(2000) });

/** Reverses a payment (bounced, sent in error) with a reason. The payment stays on record. */
export async function reversePayment(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = reverseInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the reason and try again.");
  const input = parsed.data;
  const found = await tx.execute<{ invoice_id: string }>(sql`
    select pa.invoice_id from finance.payment_allocations pa where pa.payment_id = ${input.paymentId}::uuid order by pa.invoice_id`);
  if (found.rows.length === 0) throw notFoundError();
  // Lock every invoice the payment settled, in a fixed order.
  for (const row of found.rows) await lockInvoice(tx, context, row.invoice_id, null);
  const payment = await tx.execute<{ id: string; kind: string; property_id: string; contractor_id: string; amount: string; currency: string; reversed: boolean }>(sql`
    select p.id, p.kind, p.property_id, p.contractor_id, p.amount::text as amount, p.currency,
      exists (select 1 from finance.payments r where r.reverses_payment_id = p.id) as reversed
    from finance.payments p where p.id = ${input.paymentId}::uuid`);
  const original = payment.rows[0];
  if (!original || original.kind !== "payment") throw notFoundError();
  if (original.reversed) throw new AppError("conflict", "This payment is already reversed.");
  if (!input.note) throw validationFailed("Give the reason.", { field: "note" });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: context.organization.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.payments (organization_id, kind, reverses_payment_id, property_id, contractor_id, paid_on, amount, currency, note, created_by)
    values (${context.organization.id}::uuid, 'reversal', ${original.id}::uuid, ${original.property_id}::uuid, ${original.contractor_id}::uuid, ${today}::date,
      ${original.amount}::numeric, ${original.currency}, ${input.note}, ${context.userId}::uuid)
    returning id`);
  for (const row of found.rows) await touch(tx, context, row.invoice_id);
  await audit(tx, context, "payment.reversed", "payment", original.id, { reversalId: inserted.rows[0]!.id, reason: input.note });
}

const creditInput = z.object({
  invoiceId: z.uuid(),
  rowVersion: z.number().int().positive(),
  externalReference: z.string().trim().min(1).max(100),
  creditDate: z.iso.date(),
  amount: z.string().max(20),
  reason: optionalText(2000),
});

/** Records the contractor's credit note against an invoice. */
export async function recordCredit(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const parsed = creditInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "externalReference") throw validationFailed("Enter the credit number.", { field });
    if (field === "creditDate") throw validationFailed("Enter the credit date.", { field });
    throw validationFailed("Check the credit and try again.", { field });
  }
  const input = parsed.data;
  const invoice = await lockInvoice(tx, context, input.invoiceId, input.rowVersion);
  if (invoice.status === "voided") throw new AppError("conflict", "This invoice is void.");
  const { outstanding } = await invoiceBalance(tx, invoice.id);
  const amount = amountWithin(input.amount, outstanding);
  if (!input.reason) throw validationFailed("Give the reason.", { field: "reason" });
  const duplicate = await tx.execute<{ id: string }>(sql`
    select cn.id from finance.credit_notes cn
    where cn.contractor_id = ${invoice.contractor_id}::uuid and lower(cn.external_reference) = lower(${input.externalReference}) and cn.voided_at is null`);
  if (duplicate.rows.length > 0) throw new AppError("conflict", "This credit number is already recorded.");
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.credit_notes (organization_id, property_id, contractor_id, external_reference, credit_date, amount, currency, reason, created_by)
    values (${context.organization.id}::uuid, ${invoice.property_id}::uuid, ${invoice.contractor_id}::uuid, ${input.externalReference}, ${input.creditDate}::date,
      ${centsToDecimal(amount)}::numeric, ${invoice.currency}, ${input.reason}, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await tx.execute(sql`
    insert into finance.credit_allocations (organization_id, credit_note_id, invoice_id, amount)
    values (${context.organization.id}::uuid, ${id}::uuid, ${invoice.id}::uuid, ${centsToDecimal(amount)}::numeric)`);
  await touch(tx, context, invoice.id);
  await audit(tx, context, "credit.recorded", "credit_note", id, { invoiceId: invoice.id, amount: centsToDecimal(amount), externalReference: input.externalReference });
  return { id };
}

const voidCreditInput = z.object({ creditId: z.uuid(), note: optionalText(2000) });

/** Voids a credit note entered in error; what it settled is owed again. */
export async function voidCredit(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = voidCreditInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the reason and try again.");
  const input = parsed.data;
  const found = await tx.execute<{ invoice_id: string }>(sql`
    select ca.invoice_id from finance.credit_allocations ca where ca.credit_note_id = ${input.creditId}::uuid order by ca.invoice_id`);
  if (found.rows.length === 0) throw notFoundError();
  for (const row of found.rows) await lockInvoice(tx, context, row.invoice_id, null);
  const credit = await tx.execute<{ voided: boolean }>(sql`
    select cn.voided_at is not null as voided from finance.credit_notes cn where cn.id = ${input.creditId}::uuid for update`);
  if (!credit.rows[0]) throw notFoundError();
  if (credit.rows[0].voided) throw new AppError("conflict", "This credit is already void.");
  if (!input.note) throw validationFailed("Give the reason.", { field: "note" });
  await tx.execute(sql`
    update finance.credit_notes set voided_at = now(), voided_by = ${context.userId}::uuid, void_reason = ${input.note} where id = ${input.creditId}::uuid`);
  for (const row of found.rows) await touch(tx, context, row.invoice_id);
  await audit(tx, context, "credit.voided", "credit_note", input.creditId, { reason: input.note });
}
