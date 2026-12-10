import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { MONEY_FIELDS, QUOTE_STATUSES } from "@/modules/finance/schema";
import { centsToDecimal, decimalToCents, parseCents } from "@/modules/finance/money";
import { openApproval } from "@/modules/finance/authority";
import { notifyQuoteContractor } from "@/modules/notifications/service";
import { applyWorkOrderStatus, workOrderEvent, type LockedWorkOrder, type WorkOrderStatus } from "@/modules/maintenance/work-orders";

/**
 * Quotes (spec 6). Staff who may manage quotes for the property ask
 * contractors for bids on a work order, record each figure the contractor
 * sends as a new immutable version, compare them and select one with a
 * reason; the others are declined and kept. Landlords may view quotes for
 * properties they own. Tenants and technicians never see quotes.
 *
 * Selecting a quote moves the work order to Awaiting Authorization. The
 * choice can change until the work is authorized (within the delegated limit,
 * or by approval); then the other open quotes are declined and kept.
 */

export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export type MoneyField = (typeof MONEY_FIELDS)[number];

/** Work order statuses in which quotes may be requested, recorded or selected (before the work is authorized). */
export const QUOTABLE_STATUSES: readonly WorkOrderStatus[] = ["draft", "awaiting_quote", "awaiting_authorization"];

export interface QuoteVersionView {
  id: string;
  version: number;
  receivedOn: string;
  validUntil: string | null;
  expired: boolean;
  currency: string;
  amounts: Record<MoneyField, number>;
  total: number;
  scope: string;
  exclusions: string | null;
  warranty: string | null;
  estimatedStart: string | null;
  duration: string | null;
  externalReference: string | null;
  createdByName: string | null;
  createdAt: Date;
}

export interface QuoteView {
  id: string;
  reference: string;
  workOrderId: string;
  contractorId: string;
  contractorName: string;
  status: QuoteStatus;
  dueOn: string | null;
  requestedAt: Date;
  decisionNote: string | null;
  decidedAt: Date | null;
  decidedByName: string | null;
  selectedVersionId: string | null;
  rowVersion: number;
  latest: QuoteVersionView | null;
}

export interface QuoteDetail extends QuoteView {
  versions: QuoteVersionView[];
  workOrder: { id: string; reference: string; title: string; propertyId: string; status: WorkOrderStatus };
  canManage: boolean;
}

/** An amount as it adds to the total: discounts subtract (and zero stays zero). */
export function signed(field: MoneyField, cents: number): number {
  return field === "discount" && cents !== 0 ? -cents : cents;
}

function canView(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "quote.view", { kind: "property", propertyId });
  return basis === "staff" || basis === "owner";
}

export function canManageQuotes(context: AccessContext, propertyId: string): boolean {
  return accessBasis(context, "quote.manage", { kind: "property", propertyId }) === "staff";
}

const versionConflict = () => new AppError("version_conflict", "This quote changed. Refresh the page.");

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

type VersionRow = {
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
  created_by_name: string | null;
  created_at: string | Date;
};

/** Today's date where the organization is, e.g. "2026-12-10" (validity is by calendar day). */
export function localToday(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Columns of finance.quote_versions (alias qv). Amounts come back as text so they never pass through floats. */
const versionColumns = (today: string) => sql`
  qv.id, qv.version, qv.received_on::text as received_on, qv.valid_until::text as valid_until,
  coalesce(qv.valid_until < ${today}::date, false) as expired,
  qv.currency, qv.labour::text as labour, qv.materials::text as materials, qv.equipment::text as equipment,
  qv.travel::text as travel, qv.discount::text as discount, qv.tax::text as tax, qv.total::text as total,
  qv.scope, qv.exclusions, qv.warranty, qv.estimated_start::text as estimated_start, qv.duration,
  qv.external_reference, (select up.display_name from identity.user_profiles up where up.user_id = qv.created_by) as created_by_name,
  qv.created_at`;

function toVersion(row: VersionRow): QuoteVersionView {
  return {
    id: row.id,
    version: Number(row.version),
    receivedOn: row.received_on,
    validUntil: row.valid_until,
    expired: row.expired,
    currency: row.currency,
    amounts: {
      labour: decimalToCents(row.labour),
      materials: decimalToCents(row.materials),
      equipment: decimalToCents(row.equipment),
      travel: decimalToCents(row.travel),
      discount: decimalToCents(row.discount),
      tax: decimalToCents(row.tax),
    },
    total: decimalToCents(row.total),
    scope: row.scope,
    exclusions: row.exclusions,
    warranty: row.warranty,
    estimatedStart: row.estimated_start,
    duration: row.duration,
    externalReference: row.external_reference,
    createdByName: row.created_by_name,
    createdAt: new Date(row.created_at),
  };
}

type QuoteRow = {
  id: string;
  reference: string;
  work_order_id: string;
  contractor_id: string;
  contractor_name: string;
  status: QuoteStatus;
  due_on: string | null;
  requested_at: string | Date;
  decision_note: string | null;
  decided_at: string | Date | null;
  decided_by_name: string | null;
  selected_version_id: string | null;
  row_version: number;
  latest: VersionRow | null;
};

function toQuote(row: QuoteRow): QuoteView {
  return {
    id: row.id,
    reference: row.reference,
    workOrderId: row.work_order_id,
    contractorId: row.contractor_id,
    contractorName: row.contractor_name,
    status: row.status,
    dueOn: row.due_on,
    requestedAt: new Date(row.requested_at),
    decisionNote: row.decision_note,
    decidedAt: row.decided_at ? new Date(row.decided_at) : null,
    decidedByName: row.decided_by_name,
    selectedVersionId: row.selected_version_id,
    rowVersion: Number(row.row_version),
    latest: row.latest ? toVersion(row.latest) : null,
  };
}

function quoteQuery(context: AccessContext, where: ReturnType<typeof sql>) {
  const today = localToday(context.organization.timezone);
  return sql`
    select q.id, q.reference, q.work_order_id, q.contractor_id, c.name as contractor_name, q.status, q.due_on::text as due_on,
      q.requested_at, q.decision_note, q.decided_at, q.selected_version_id, q.row_version,
      (select up.display_name from identity.user_profiles up where up.user_id = q.decided_by) as decided_by_name,
      (select row_to_json(v) from (select ${versionColumns(today)} from finance.quote_versions qv
         where qv.quote_id = q.id order by qv.version desc limit 1) v) as latest
    from finance.quotes q
    join contractors.contractors c on c.id = q.contractor_id
    where ${where}`;
}

/** The quotes on a work order, newest request first, with each one's latest version. */
export async function quotesForWorkOrder(tx: Transaction, context: AccessContext, workOrder: { id: string; propertyId: string }): Promise<QuoteView[]> {
  if (!canView(context, workOrder.propertyId)) return [];
  const result = await tx.execute<QuoteRow>(sql`${quoteQuery(context, sql`q.work_order_id = ${workOrder.id}::uuid`)} order by q.requested_at, q.reference`);
  return result.rows.map(toQuote);
}

/** A work order's quotes for side-by-side comparison; null when the caller may not see them. */
export async function workOrderQuotes(
  tx: Transaction,
  context: AccessContext,
  workOrderId: string,
): Promise<{ workOrder: { id: string; reference: string; title: string; propertyId: string }; quotes: QuoteView[] } | null> {
  if (!z.uuid().safeParse(workOrderId).success) return null;
  const found = await tx.execute<{ id: string; reference: string; title: string; property_id: string }>(sql`
    select w.id, w.reference, w.title, w.property_id from maintenance.work_orders w where w.id = ${workOrderId}::uuid`);
  const row = found.rows[0];
  if (!row || !canView(context, row.property_id)) return null;
  const workOrder = { id: row.id, reference: row.reference, title: row.title, propertyId: row.property_id };
  return { workOrder, quotes: await quotesForWorkOrder(tx, context, workOrder) };
}

export async function getQuote(tx: Transaction, context: AccessContext, quoteId: string): Promise<QuoteDetail | null> {
  if (!z.uuid().safeParse(quoteId).success) return null;
  const found = await tx.execute<{ id: string; reference: string; title: string; property_id: string; status: WorkOrderStatus; authorized: boolean }>(sql`
    select w.id, w.reference, w.title, w.property_id, w.status, w.authorized_at is not null as authorized
    from finance.quotes q join maintenance.work_orders w on w.id = q.work_order_id
    where q.id = ${quoteId}::uuid`);
  const workOrder = found.rows[0];
  if (!workOrder || !canView(context, workOrder.property_id)) return null;
  const result = await tx.execute<QuoteRow>(quoteQuery(context, sql`q.id = ${quoteId}::uuid`));
  const row = result.rows[0];
  if (!row) return null;
  const versions = await tx.execute<VersionRow>(sql`
    select ${versionColumns(localToday(context.organization.timezone))} from finance.quote_versions qv where qv.quote_id = ${quoteId}::uuid order by qv.version desc`);
  return {
    ...toQuote(row),
    versions: versions.rows.map(toVersion),
    workOrder: { id: workOrder.id, reference: workOrder.reference, title: workOrder.title, propertyId: workOrder.property_id, status: workOrder.status },
    canManage: canManageQuotes(context, workOrder.property_id) && QUOTABLE_STATUSES.includes(workOrder.status) && !workOrder.authorized,
  };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

/** Locks a work order whose quotes the caller may manage (not found when they may not see it). */
async function lockWorkOrder(tx: Transaction, context: AccessContext, workOrderId: string): Promise<LockedWorkOrder> {
  if (!z.uuid().safeParse(workOrderId).success) throw notFoundError();
  const result = await tx.execute<{
    id: string;
    property_id: string;
    status: WorkOrderStatus;
    priority: string;
    contractor_id: string | null;
    row_version: number;
    authorized: boolean;
  }>(sql`
    select w.id, w.property_id, w.status, w.priority, w.contractor_id, w.row_version, w.authorized_at is not null as authorized
    from maintenance.work_orders w where w.id = ${workOrderId}::uuid for update`);
  const row = result.rows[0];
  if (!row || (!canView(context, row.property_id) && accessBasis(context, "work_order.view", { kind: "property", propertyId: row.property_id }) !== "staff")) throw notFoundError();
  if (!canManageQuotes(context, row.property_id)) throw forbidden();
  if (!QUOTABLE_STATUSES.includes(row.status) || row.authorized) throw new AppError("conflict", "Quotes can't be changed at this stage.");
  return { id: row.id, propertyId: row.property_id, status: row.status, priority: row.priority, contractorId: row.contractor_id, rowVersion: Number(row.row_version) };
}

/** Locks a quote and its work order (work order first, like every work order change). */
async function lockQuote(tx: Transaction, context: AccessContext, quoteId: string, rowVersion?: number) {
  if (!z.uuid().safeParse(quoteId).success) throw notFoundError();
  const owner = await tx.execute<{ work_order_id: string }>(sql`select q.work_order_id from finance.quotes q where q.id = ${quoteId}::uuid`);
  if (!owner.rows[0]) throw notFoundError();
  const workOrder = await lockWorkOrder(tx, context, owner.rows[0].work_order_id);
  const result = await tx.execute<{ id: string; reference: string; status: QuoteStatus; contractor_name: string; row_version: number }>(sql`
    select q.id, q.reference, q.status, c.name as contractor_name, q.row_version
    from finance.quotes q join contractors.contractors c on c.id = q.contractor_id where q.id = ${quoteId}::uuid for update of q`);
  const quote = result.rows[0];
  if (!quote) throw notFoundError();
  if (rowVersion !== undefined && Number(quote.row_version) !== rowVersion) throw versionConflict();
  return { workOrder, quote };
}

async function audit(tx: Transaction, context: AccessContext, action: string, quoteId: string, details: Record<string, unknown>) {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action,
    resourceType: "quote",
    resourceId: quoteId,
    outcome: "success",
    details,
  });
}

const optionalDate = z.preprocess((value) => (value === "" || value == null ? undefined : value), z.iso.date().optional());
const optionalText = (max: number) => z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(max).optional());

const requestInput = z.object({ workOrderId: z.uuid(), contractorId: z.uuid(), dueOn: optionalDate });

/** Asks a contractor for a quote. A draft work order moves to Awaiting Quote. */
export async function requestQuote(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  const parsed = requestInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "dueOn" ? "Enter a valid date." : "Select a contractor.", { field: field || "contractorId" });
  }
  const input = parsed.data;
  const workOrder = await lockWorkOrder(tx, context, input.workOrderId);
  const contractor = await tx.execute<{ name: string; status: string }>(sql`select c.name, c.status from contractors.contractors c where c.id = ${input.contractorId}::uuid`);
  const found = contractor.rows[0];
  if (!found) throw validationFailed("Select a contractor.", { field: "contractorId" });
  if (found.status !== "active") throw validationFailed("This contractor can't be used.", { field: "contractorId" });
  const existing = await tx.execute(sql`
    select 1 from finance.quotes q where q.work_order_id = ${workOrder.id}::uuid and q.contractor_id = ${input.contractorId}::uuid`);
  if (existing.rows.length > 0) throw new AppError("conflict", "This contractor already has a quote on this work order.");

  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'QT') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate a quote reference");
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.quotes (organization_id, reference, work_order_id, contractor_id, due_on, requested_by, created_by, updated_by)
    values (${context.organization.id}::uuid, ${reference}, ${workOrder.id}::uuid, ${input.contractorId}::uuid, ${input.dueOn ?? null}::date,
      ${context.userId}::uuid, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await workOrderEvent(tx, context, workOrder.id, { eventType: "quote_requested", toValue: found.name });
  await audit(tx, context, "quote.requested", id, { reference, workOrderId: workOrder.id, contractorId: input.contractorId });
  if (workOrder.status === "draft") await applyWorkOrderStatus(tx, context, workOrder, "awaiting_quote");
  await notifyQuoteContractor(tx, context, { eventType: "quote.requested", quoteId: id, title: "Quote Requested" });
  return { id, reference };
}

const versionInput = z.object({
  quoteId: z.uuid(),
  receivedOn: z.iso.date(),
  validUntil: optionalDate,
  scope: z.string().trim().min(1).max(4000),
  exclusions: optionalText(2000),
  warranty: optionalText(500),
  estimatedStart: optionalDate,
  duration: optionalText(100),
  externalReference: optionalText(100),
  amounts: z.record(z.enum(MONEY_FIELDS), z.string().max(20).optional()),
});

const VERSION_MESSAGES: Record<string, string> = {
  receivedOn: "Enter the date it was received.",
  validUntil: "Enter a valid date.",
  scope: "Describe the work quoted.",
  estimatedStart: "Enter a valid date.",
};

export type ParsedQuoteVersion = { input: z.infer<typeof versionInput>; cents: Record<MoneyField, number>; total: number };

/** Checks a quote version's fields and amounts (cents). */
export function parseQuoteVersion(raw: unknown): ParsedQuoteVersion {
  const parsed = versionInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(VERSION_MESSAGES[field] ?? "Check the quote details.", { field });
  }
  const input = parsed.data;
  const cents = {} as Record<MoneyField, number>;
  for (const field of MONEY_FIELDS) {
    const value = parseCents(input.amounts[field]);
    if (value === null) throw validationFailed("Enter amounts like 1250.00.", { field });
    cents[field] = value;
  }
  const total = cents.labour + cents.materials + cents.equipment + cents.travel - cents.discount + cents.tax;
  if (total < 0) throw validationFailed("The discount is more than the quote.", { field: "discount" });
  if (total === 0) throw validationFailed("Enter the quoted amounts.", { field: "labour" });
  if (input.validUntil && input.validUntil < input.receivedOn) throw validationFailed("Valid Until must be on or after the date received.", { field: "validUntil" });
  return { input, cents, total };
}

/** Inserts the next version of a locked, open quote (status Received from then on), with history and audit. */
export async function insertQuoteVersion(
  tx: Transaction,
  context: AccessContext,
  workOrderId: string,
  quote: { id: string; reference: string; status: QuoteStatus; contractor_name: string },
  { input, cents, total }: ParsedQuoteVersion,
): Promise<{ id: string; version: number }> {
  if (quote.status !== "requested" && quote.status !== "received") throw new AppError("conflict", "This quote is closed.");
  const next = await tx.execute<{ version: number }>(sql`
    select coalesce(max(v.version), 0) + 1 as version from finance.quote_versions v where v.quote_id = ${quote.id}::uuid`);
  const version = Number(next.rows[0]!.version);
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.quote_versions (organization_id, quote_id, version, received_on, valid_until, currency,
      labour, materials, equipment, travel, discount, tax, total, scope, exclusions, warranty, estimated_start, duration, external_reference, created_by)
    values (${context.organization.id}::uuid, ${quote.id}::uuid, ${version}, ${input.receivedOn}::date, ${input.validUntil ?? null}::date,
      ${context.organization.currency},
      ${centsToDecimal(cents.labour)}::numeric, ${centsToDecimal(cents.materials)}::numeric, ${centsToDecimal(cents.equipment)}::numeric,
      ${centsToDecimal(cents.travel)}::numeric, ${centsToDecimal(cents.discount)}::numeric, ${centsToDecimal(cents.tax)}::numeric,
      ${centsToDecimal(total)}::numeric, ${input.scope}, ${input.exclusions ?? null}, ${input.warranty ?? null}, ${input.estimatedStart ?? null}::date,
      ${input.duration ?? null}, ${input.externalReference ?? null}, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  if (quote.status === "requested") {
    await tx.execute(sql`update finance.quotes set status = 'received', updated_by = ${context.userId}::uuid where id = ${quote.id}::uuid`);
  }
  await workOrderEvent(tx, context, workOrderId, { eventType: "quote_received", toValue: `${quote.contractor_name} (${quote.reference} v${version})` });
  await audit(tx, context, "quote.version_recorded", quote.id, { version, total: centsToDecimal(total), currency: context.organization.currency });
  return { id, version };
}

/** Records the figures a contractor sent, as the quote's next version. */
export async function recordQuoteVersion(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; version: number }> {
  const parsed = parseQuoteVersion(raw);
  const { workOrder, quote } = await lockQuote(tx, context, parsed.input.quoteId);
  return insertQuoteVersion(tx, context, workOrder.id, quote, parsed);
}

const selectInput = z.object({ quoteId: z.uuid(), versionId: z.uuid(), rowVersion: z.number().int().positive(), note: z.string().trim().min(1).max(2000) });

/**
 * Selects a quote's latest version with the reason. A quote selected earlier
 * on the same work order goes back to Received. The work order moves to
 * Awaiting Authorization. Not while an approval request is open.
 */
export async function selectQuote(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = selectInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "note" ? "Give the reason for choosing it." : "Check the quote and try again.", { field });
  }
  const input = parsed.data;
  const { workOrder, quote } = await lockQuote(tx, context, input.quoteId, input.rowVersion);
  if (quote.status !== "received") throw new AppError("conflict", quote.status === "requested" ? "Record the quote first." : "This quote is closed.");
  if (await openApproval(tx, workOrder.id)) throw new AppError("conflict", "Withdraw the approval request first.");
  const latest = await tx.execute<{ id: string; version: number; total: string; expired: boolean }>(sql`
    select v.id, v.version, v.total,
      coalesce(v.valid_until < ${localToday(context.organization.timezone)}::date, false) as expired
    from finance.quote_versions v where v.quote_id = ${quote.id}::uuid order by v.version desc limit 1`);
  const version = latest.rows[0];
  if (!version) throw new AppError("conflict", "Record the quote first.");
  if (version.id !== input.versionId) throw versionConflict();
  if (version.expired) throw new AppError("conflict", "This quote has expired. Record a new version first.");

  const previous = await tx.execute<{ id: string }>(sql`
    update finance.quotes set status = 'received', selected_version_id = null, decision_note = null, decided_at = null,
      decided_by = null, updated_by = ${context.userId}::uuid
    where work_order_id = ${workOrder.id}::uuid and id <> ${quote.id}::uuid and status = 'selected'
    returning id`);
  await tx.execute(sql`
    update finance.quotes set status = 'selected', selected_version_id = ${version.id}::uuid, decision_note = ${input.note},
      decided_at = now(), decided_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${quote.id}::uuid`);
  await workOrderEvent(tx, context, workOrder.id, { eventType: "quote_selected", toValue: `${quote.contractor_name} (${quote.reference} v${version.version})`, body: input.note });
  await audit(tx, context, "quote.selected", quote.id, { version: Number(version.version), total: version.total, replaced: previous.rows.map((row) => row.id) });
  for (const row of previous.rows) await audit(tx, context, "quote.deselected", row.id, { selected: quote.id });
  if (workOrder.status === "draft" || workOrder.status === "awaiting_quote") await applyWorkOrderStatus(tx, context, workOrder, "awaiting_authorization");
}

const declineInput = z.object({ quoteId: z.uuid(), rowVersion: z.number().int().positive(), note: optionalText(2000) });

/** Declines one quote (kept with the reason). */
export async function declineQuote(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = declineInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the quote and try again.");
  const input = parsed.data;
  const { workOrder, quote } = await lockQuote(tx, context, input.quoteId, input.rowVersion);
  if (quote.status === "declined") throw new AppError("conflict", "This quote is closed.");
  if (quote.status === "selected" && (await openApproval(tx, workOrder.id))) throw new AppError("conflict", "Withdraw the approval request first.");
  await tx.execute(sql`
    update finance.quotes set status = 'declined', selected_version_id = null, decision_note = ${input.note ?? null}, decided_at = now(),
      decided_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${quote.id}::uuid`);
  await workOrderEvent(tx, context, workOrder.id, { eventType: "quote_declined", toValue: `${quote.contractor_name} (${quote.reference})`, body: input.note ?? null });
  await audit(tx, context, "quote.declined", quote.id, { reason: "declined" });
  await notifyQuoteContractor(tx, context, { eventType: "quote.declined", quoteId: quote.id, title: "Quote Declined" });
}
