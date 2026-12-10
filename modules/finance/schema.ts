import { sql } from "drizzle-orm";
import { type AnyPgColumn, check, date, foreignKey, index, integer, jsonb, numeric, pgSchema, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";
import { contractors } from "@/modules/contractors/schema";
import { REQUEST_CATEGORIES, workOrders } from "@/modules/maintenance/schema";
import { properties } from "@/modules/portfolio/schema";

/**
 * Finance (spec 6): quotes, approvals, change orders and invoices; payments
 * and budgets follow. Money is numeric(12,2) in the organization's currency and
 * is never handled as floating point: the service works in whole cents.
 *
 * A quote is one contractor's bid for one work order. Each figure the
 * contractor sends is a new, immutable version, so an approval can point at
 * exactly what was agreed. Declined and expired bids are kept.
 *
 * Authorization (spec 6): work is authorized either by staff within the
 * property's delegated limit, as a documented emergency exception, or by an
 * approval decision from the owner (or an administrator). Every authorization
 * is a row in the insert-only work_authorizations ledger; authorized =
 * the sum of its amounts.
 */
export const finance = pgSchema("finance");

export const QUOTE_STATUSES = ["requested", "received", "selected", "declined"] as const;
export const MONEY_FIELDS = ["labour", "materials", "equipment", "travel", "discount", "tax"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const money = (name: string) => numeric(name, { precision: 12, scale: 2 }).notNull().default("0");

export const quotes = finance.table(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    workOrderId: uuid("work_order_id").notNull(),
    contractorId: uuid("contractor_id").notNull(),
    status: text("status").notNull().default("requested"),
    /** When the quote is wanted by. */
    dueOn: date("due_on"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    requestedBy: uuid("requested_by").references(() => users.id),
    /**
     * The version chosen, once selected. Its foreign key (to one of this
     * quote's own versions) is declared in migration 0018, because the two
     * tables refer to each other.
     */
    selectedVersionId: uuid("selected_version_id"),
    /** Why it was selected or declined. */
    decisionNote: text("decision_note"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => users.id),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("quotes_org_id_key").on(t.organizationId, t.id),
    unique("quotes_org_reference_key").on(t.organizationId, t.reference),
    unique("quotes_work_order_contractor_key").on(t.organizationId, t.workOrderId, t.contractorId),
    uniqueIndex("quotes_one_selected_idx").on(t.organizationId, t.workOrderId).where(sql`${t.status} = 'selected'`),
    foreignKey({ name: "quotes_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    foreignKey({ name: "quotes_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    check("quotes_status_check", sql`${t.status} in (${inList(QUOTE_STATUSES)})`),
    check("quotes_selected_has_version", sql`(${t.status} = 'selected') = (${t.selectedVersionId} is not null)`),
    check("quotes_decision_note_length", sql`${t.decisionNote} is null or char_length(${t.decisionNote}) <= 2000`),
  ],
);

export const quoteVersions = finance.table(
  "quote_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    quoteId: uuid("quote_id").notNull(),
    version: integer("version").notNull(),
    receivedOn: date("received_on").notNull(),
    validUntil: date("valid_until"),
    currency: text("currency").notNull(),
    labour: money("labour"),
    materials: money("materials"),
    equipment: money("equipment"),
    travel: money("travel"),
    discount: money("discount"),
    tax: money("tax"),
    total: numeric("total", { precision: 12, scale: 2 }).notNull(),
    scope: text("scope").notNull(),
    exclusions: text("exclusions"),
    warranty: text("warranty"),
    estimatedStart: date("estimated_start"),
    duration: text("duration"),
    /** The contractor's own quote number. */
    externalReference: text("external_reference"),
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("quote_versions_org_id_key").on(t.organizationId, t.id),
    unique("quote_versions_quote_version_key").on(t.organizationId, t.quoteId, t.version),
    unique("quote_versions_quote_id_key").on(t.organizationId, t.quoteId, t.id),
    index("quote_versions_quote_idx").on(t.organizationId, t.quoteId),
    foreignKey({ name: "quote_versions_quote_fk", columns: [t.organizationId, t.quoteId], foreignColumns: [quotes.organizationId, quotes.id] }),
    check("quote_versions_version_positive", sql`${t.version} > 0`),
    check("quote_versions_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "quote_versions_amounts_check",
      sql`${t.labour} >= 0 and ${t.materials} >= 0 and ${t.equipment} >= 0 and ${t.travel} >= 0 and ${t.discount} >= 0 and ${t.tax} >= 0`,
    ),
    check("quote_versions_total_check", sql`${t.total} = ${t.labour} + ${t.materials} + ${t.equipment} + ${t.travel} - ${t.discount} + ${t.tax} and ${t.total} >= 0`),
    check("quote_versions_validity", sql`${t.validUntil} is null or ${t.validUntil} >= ${t.receivedOn}`),
    check("quote_versions_scope_length", sql`char_length(${t.scope}) between 1 and 4000`),
  ],
);

export const APPROVAL_STATUSES = ["pending", "info_requested", "approved", "declined", "withdrawn"] as const;
export const OPEN_APPROVAL_STATUSES = ["pending", "info_requested"] as const;
export const APPROVAL_ACTIONS = ["requested", "approved", "declined", "info_requested", "responded", "withdrawn"] as const;
export const AUTHORIZATION_KINDS = ["delegated", "approved", "emergency"] as const;
export const CHANGE_ORDER_STATUSES = ["pending", "approved", "declined", "withdrawn"] as const;

const optionalMoney = (name: string) => numeric(name, { precision: 12, scale: 2 });
const noteLength = (column: unknown, max = 2000) => sql`${column} is null or char_length(${column}) <= ${sql.raw(String(max))}`;

/**
 * Approval limits for a property (delegated authority, spec 6). Staff may
 * authorize work up to the delegated limit (the emergency limit for emergency
 * work) without the owner's approval; null means no limit. Above the limit,
 * quotes_required quotes are needed before asking for approval. A property
 * without a row has no limits.
 */
export const approvalPolicies = finance.table(
  "approval_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    delegatedLimit: optionalMoney("delegated_limit"),
    emergencyLimit: optionalMoney("emergency_limit"),
    quotesRequired: integer("quotes_required").notNull().default(1),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("approval_policies_org_id_key").on(t.organizationId, t.id),
    unique("approval_policies_property_key").on(t.organizationId, t.propertyId),
    foreignKey({ name: "approval_policies_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    check("approval_policies_limits_check", sql`(${t.delegatedLimit} is null or ${t.delegatedLimit} >= 0) and (${t.emergencyLimit} is null or ${t.emergencyLimit} >= 0)`),
    check("approval_policies_quotes_check", sql`${t.quotesRequired} between 1 and 5`),
  ],
);

/** A request for the owner's approval of an amount, tied to the exact quote version when there is one. */
/**
 * Additional scope on authorized work (spec 6). Numbered per work order
 * (Change 1, 2, ...). Approved by staff within the delegated limit (counting
 * what is already authorized) or through an approval request; an approved
 * change adds a row to the authorization ledger.
 */
export const changeOrders = finance.table(
  "change_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workOrderId: uuid("work_order_id").notNull(),
    number: integer("number").notNull(),
    scope: text("scope").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    requestedBy: uuid("requested_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("change_orders_org_id_key").on(t.organizationId, t.id),
    unique("change_orders_number_key").on(t.organizationId, t.workOrderId, t.number),
    foreignKey({ name: "change_orders_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    check("change_orders_number_check", sql`${t.number} > 0`),
    check("change_orders_scope_length", sql`char_length(${t.scope}) between 1 and 4000`),
    check("change_orders_amount_check", sql`${t.amount} > 0`),
    check("change_orders_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("change_orders_status_check", sql`${t.status} in (${inList(CHANGE_ORDER_STATUSES)})`),
  ],
);

export const approvalRequests = finance.table(
  "approval_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    workOrderId: uuid("work_order_id").notNull(),
    quoteId: uuid("quote_id"),
    quoteVersionId: uuid("quote_version_id"),
    /** Set when the request is for a change order rather than the base work. */
    changeOrderId: uuid("change_order_id"),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull().default("pending"),
    note: text("note"),
    dueOn: date("due_on"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    requestedBy: uuid("requested_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("approval_requests_org_id_key").on(t.organizationId, t.id),
    unique("approval_requests_org_reference_key").on(t.organizationId, t.reference),
    uniqueIndex("approval_requests_one_open_idx").on(t.organizationId, t.workOrderId).where(sql`${t.status} in ('pending', 'info_requested')`),
    index("approval_requests_status_idx").on(t.organizationId, t.status, t.requestedAt),
    foreignKey({ name: "approval_requests_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    foreignKey({
      name: "approval_requests_quote_version_fk",
      columns: [t.organizationId, t.quoteId, t.quoteVersionId],
      foreignColumns: [quoteVersions.organizationId, quoteVersions.quoteId, quoteVersions.id],
    }),
    foreignKey({ name: "approval_requests_change_order_fk", columns: [t.organizationId, t.changeOrderId], foreignColumns: [changeOrders.organizationId, changeOrders.id] }),
    check("approval_requests_quote_pair", sql`(${t.quoteId} is null) = (${t.quoteVersionId} is null)`),
    check("approval_requests_change_or_quote", sql`${t.changeOrderId} is null or ${t.quoteId} is null`),
    check("approval_requests_amount_check", sql`${t.amount} > 0`),
    check("approval_requests_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("approval_requests_status_check", sql`${t.status} in (${inList(APPROVAL_STATUSES)})`),
    check("approval_requests_note_length", noteLength(t.note)),
  ],
);

/**
 * Every step of an approval, in order: the request, each decision, question,
 * response or withdrawal. Insert-only; a decision records who decided, the
 * approved maximum, conditions and the authority they acted on.
 */
export const approvalDecisions = finance.table(
  "approval_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    approvalRequestId: uuid("approval_request_id").notNull(),
    action: text("action").notNull(),
    approvedAmount: optionalMoney("approved_amount"),
    conditions: text("conditions"),
    note: text("note"),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    authority: jsonb("authority"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("approval_decisions_request_idx").on(t.organizationId, t.approvalRequestId, t.createdAt),
    foreignKey({
      name: "approval_decisions_request_fk",
      columns: [t.organizationId, t.approvalRequestId],
      foreignColumns: [approvalRequests.organizationId, approvalRequests.id],
    }),
    check("approval_decisions_action_check", sql`${t.action} in (${inList(APPROVAL_ACTIONS)})`),
    check("approval_decisions_amount_check", sql`(${t.action} = 'approved') = (${t.approvedAmount} is not null) and (${t.approvedAmount} is null or ${t.approvedAmount} > 0)`),
    check("approval_decisions_conditions_length", noteLength(t.conditions)),
    check("approval_decisions_note_length", noteLength(t.note)),
  ],
);

/** The authorization ledger: what was authorized for a work order, on what authority. Insert-only. */
export const workAuthorizations = finance.table(
  "work_authorizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workOrderId: uuid("work_order_id").notNull(),
    kind: text("kind").notNull(),
    /** Null only for unpriced work authorized where no limit applies. */
    amount: optionalMoney("amount"),
    currency: text("currency").notNull(),
    quoteId: uuid("quote_id"),
    quoteVersionId: uuid("quote_version_id"),
    approvalRequestId: uuid("approval_request_id"),
    changeOrderId: uuid("change_order_id"),
    conditions: text("conditions"),
    /** The documented reason for an emergency exception. */
    note: text("note"),
    authorizedBy: uuid("authorized_by").references(() => users.id),
    authority: jsonb("authority").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("work_authorizations_work_order_idx").on(t.organizationId, t.workOrderId, t.createdAt),
    foreignKey({ name: "work_authorizations_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    foreignKey({
      name: "work_authorizations_quote_version_fk",
      columns: [t.organizationId, t.quoteId, t.quoteVersionId],
      foreignColumns: [quoteVersions.organizationId, quoteVersions.quoteId, quoteVersions.id],
    }),
    foreignKey({
      name: "work_authorizations_approval_fk",
      columns: [t.organizationId, t.approvalRequestId],
      foreignColumns: [approvalRequests.organizationId, approvalRequests.id],
    }),
    foreignKey({
      name: "work_authorizations_change_order_fk",
      columns: [t.organizationId, t.changeOrderId],
      foreignColumns: [changeOrders.organizationId, changeOrders.id],
    }),
    check("work_authorizations_change_or_quote", sql`${t.changeOrderId} is null or ${t.quoteId} is null`),
    check("work_authorizations_kind_check", sql`${t.kind} in (${inList(AUTHORIZATION_KINDS)})`),
    check("work_authorizations_amount_check", sql`${t.amount} is null or ${t.amount} > 0`),
    check("work_authorizations_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("work_authorizations_quote_pair", sql`(${t.quoteId} is null) = (${t.quoteVersionId} is null)`),
    check("work_authorizations_approval_check", sql`(${t.kind} = 'approved') = (${t.approvalRequestId} is not null)`),
    check("work_authorizations_emergency_note", sql`${t.kind} <> 'emergency' or ${t.note} is not null`),
    check("work_authorizations_conditions_length", noteLength(t.conditions)),
    check("work_authorizations_note_length", noteLength(t.note)),
  ],
);

/**
 * Invoices (spec 6): the contractor's actual charge. An invoice belongs to one
 * property and is allocated to its work orders. Lines, allocations and
 * reviews are insert-only; a wrong invoice is voided (with a reason) and
 * recorded again, so posted facts are never rewritten. The contractor's
 * invoice number is unique per contractor among invoices that aren't void.
 */
export const INVOICE_STATUSES = ["received", "verified", "disputed", "voided"] as const;
export const INVOICE_LINE_KINDS = ["labour", "materials", "equipment", "travel", "other"] as const;
export const INVOICE_REVIEW_OUTCOMES = ["verified", "disputed", "voided"] as const;

export const invoices = finance.table(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    propertyId: uuid("property_id").notNull(),
    contractorId: uuid("contractor_id").notNull(),
    /** The contractor's own invoice number. */
    externalReference: text("external_reference").notNull(),
    invoiceDate: date("invoice_date").notNull(),
    dueOn: date("due_on"),
    receivedOn: date("received_on").notNull(),
    currency: text("currency").notNull(),
    subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull(),
    tax: money("tax"),
    total: numeric("total", { precision: 12, scale: 2 }).notNull(),
    status: text("status").notNull().default("received"),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("invoices_org_id_key").on(t.organizationId, t.id),
    unique("invoices_org_reference_key").on(t.organizationId, t.reference),
    uniqueIndex("invoices_contractor_number_idx")
      .on(t.organizationId, t.contractorId, sql`lower(${t.externalReference})`)
      .where(sql`${t.status} <> 'voided'`),
    index("invoices_status_idx").on(t.organizationId, t.status, t.dueOn),
    index("invoices_property_idx").on(t.organizationId, t.propertyId, t.invoiceDate),
    index("invoices_contractor_idx").on(t.organizationId, t.contractorId, t.invoiceDate),
    foreignKey({ name: "invoices_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "invoices_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    check("invoices_external_reference_length", sql`char_length(${t.externalReference}) between 1 and 100`),
    check("invoices_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("invoices_amounts_check", sql`${t.subtotal} >= 0 and ${t.tax} >= 0 and ${t.total} = ${t.subtotal} + ${t.tax} and ${t.total} > 0`),
    check("invoices_due_check", sql`${t.dueOn} is null or ${t.dueOn} >= ${t.invoiceDate}`),
    check("invoices_status_check", sql`${t.status} in (${inList(INVOICE_STATUSES)})`),
  ],
);

export const invoiceLineItems = finance.table(
  "invoice_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    lineNumber: integer("line_number").notNull(),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 10, scale: 2 }).notNull(),
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("invoice_line_items_number_key").on(t.organizationId, t.invoiceId, t.lineNumber),
    foreignKey({ name: "invoice_line_items_invoice_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("invoice_line_items_number_check", sql`${t.lineNumber} > 0`),
    check("invoice_line_items_kind_check", sql`${t.kind} in (${inList(INVOICE_LINE_KINDS)})`),
    check("invoice_line_items_description_length", sql`char_length(${t.description}) between 1 and 500`),
    check("invoice_line_items_amount_check", sql`${t.quantity} > 0 and ${t.unitPrice} >= 0 and ${t.amount} = round(${t.quantity} * ${t.unitPrice}, 2)`),
  ],
);

export const invoiceAllocations = finance.table(
  "invoice_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    workOrderId: uuid("work_order_id").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("invoice_allocations_work_order_key").on(t.organizationId, t.invoiceId, t.workOrderId),
    index("invoice_allocations_work_order_idx").on(t.organizationId, t.workOrderId),
    foreignKey({ name: "invoice_allocations_invoice_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    foreignKey({ name: "invoice_allocations_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    check("invoice_allocations_amount_check", sql`${t.amount} > 0`),
  ],
);

/** Each verification, dispute or void, with the checks as they stood then. */
export const invoiceVerifications = finance.table(
  "invoice_verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    invoiceId: uuid("invoice_id").notNull(),
    outcome: text("outcome").notNull(),
    checks: jsonb("checks").notNull(),
    note: text("note"),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("invoice_verifications_invoice_idx").on(t.organizationId, t.invoiceId, t.createdAt),
    foreignKey({ name: "invoice_verifications_invoice_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("invoice_verifications_outcome_check", sql`${t.outcome} in (${inList(INVOICE_REVIEW_OUTCOMES)})`),
    check("invoice_verifications_note_check", sql`${t.outcome} = 'verified' or ${t.note} is not null`),
    check("invoice_verifications_note_length", noteLength(t.note)),
  ],
);

/**
 * Payments and credits (spec 6). Dwello records payments; it never moves
 * money. A payment to a contractor is allocated to invoices; a mistaken or
 * bounced payment is reversed by a reversal row that points at it, never
 * edited. A credit note from the contractor reduces what is owed on an
 * invoice and can be voided with a reason. Outstanding = invoice total -
 * allocated payments that aren't reversed - allocated credits that aren't void.
 */
export const PAYMENT_METHODS = ["check", "bank_transfer", "card", "cash", "other"] as const;
export const PAYMENT_KINDS = ["payment", "reversal"] as const;

export const payments = finance.table(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind").notNull().default("payment"),
    /** Set on a reversal: the payment it cancels. */
    reversesPaymentId: uuid("reverses_payment_id"),
    propertyId: uuid("property_id").notNull(),
    contractorId: uuid("contractor_id").notNull(),
    paidOn: date("paid_on").notNull(),
    method: text("method"),
    /** Check number, transfer confirmation and so on. */
    transactionReference: text("transaction_reference"),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("payments_org_id_key").on(t.organizationId, t.id),
    uniqueIndex("payments_one_reversal_idx").on(t.organizationId, t.reversesPaymentId).where(sql`${t.reversesPaymentId} is not null`),
    index("payments_property_idx").on(t.organizationId, t.propertyId, t.paidOn),
    index("payments_contractor_idx").on(t.organizationId, t.contractorId, t.paidOn),
    foreignKey({ name: "payments_reverses_fk", columns: [t.organizationId, t.reversesPaymentId], foreignColumns: [t.organizationId, t.id] }),
    foreignKey({ name: "payments_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "payments_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    check("payments_kind_check", sql`${t.kind} in (${inList(PAYMENT_KINDS)})`),
    check("payments_reversal_check", sql`(${t.kind} = 'reversal') = (${t.reversesPaymentId} is not null)`),
    check("payments_method_check", sql`(${t.kind} = 'reversal' and ${t.method} is null) or ${t.method} in (${inList(PAYMENT_METHODS)})`),
    check("payments_reversal_note", sql`${t.kind} <> 'reversal' or ${t.note} is not null`),
    check("payments_amount_check", sql`${t.amount} > 0`),
    check("payments_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("payments_reference_length", sql`${t.transactionReference} is null or char_length(${t.transactionReference}) between 1 and 100`),
    check("payments_note_length", noteLength(t.note)),
  ],
);

export const paymentAllocations = finance.table(
  "payment_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    paymentId: uuid("payment_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("payment_allocations_invoice_key").on(t.organizationId, t.paymentId, t.invoiceId),
    index("payment_allocations_invoice_idx").on(t.organizationId, t.invoiceId),
    foreignKey({ name: "payment_allocations_payment_fk", columns: [t.organizationId, t.paymentId], foreignColumns: [payments.organizationId, payments.id] }),
    foreignKey({ name: "payment_allocations_invoice_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("payment_allocations_amount_check", sql`${t.amount} > 0`),
  ],
);

export const creditNotes = finance.table(
  "credit_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    contractorId: uuid("contractor_id").notNull(),
    /** The contractor's credit note number. */
    externalReference: text("external_reference").notNull(),
    creditDate: date("credit_date").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    reason: text("reason").notNull(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: uuid("voided_by").references((): AnyPgColumn => users.id),
    voidReason: text("void_reason"),
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("credit_notes_org_id_key").on(t.organizationId, t.id),
    uniqueIndex("credit_notes_contractor_number_idx")
      .on(t.organizationId, t.contractorId, sql`lower(${t.externalReference})`)
      .where(sql`${t.voidedAt} is null`),
    foreignKey({ name: "credit_notes_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "credit_notes_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    check("credit_notes_amount_check", sql`${t.amount} > 0`),
    check("credit_notes_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("credit_notes_reference_length", sql`char_length(${t.externalReference}) between 1 and 100`),
    check("credit_notes_reason_length", sql`char_length(${t.reason}) between 1 and 2000`),
    check("credit_notes_void_check", sql`(${t.voidedAt} is null) = (${t.voidReason} is null)`),
    check("credit_notes_void_reason_length", noteLength(t.voidReason)),
  ],
);

export const creditAllocations = finance.table(
  "credit_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    creditNoteId: uuid("credit_note_id").notNull(),
    invoiceId: uuid("invoice_id").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("credit_allocations_invoice_key").on(t.organizationId, t.creditNoteId, t.invoiceId),
    index("credit_allocations_invoice_idx").on(t.organizationId, t.invoiceId),
    foreignKey({ name: "credit_allocations_credit_fk", columns: [t.organizationId, t.creditNoteId], foreignColumns: [creditNotes.organizationId, creditNotes.id] }),
    foreignKey({ name: "credit_allocations_invoice_fk", columns: [t.organizationId, t.invoiceId], foreignColumns: [invoices.organizationId, invoices.id] }),
    check("credit_allocations_amount_check", sql`${t.amount} > 0`),
  ],
);

/**
 * Budgets (spec 6): one per property and period, in the organization's
 * currency, with an amount per maintenance category. Budgets are never edited
 * in place: each change is a new revision (with its own lines and a reason),
 * and current_revision points at the one in force. Spend is never stored here;
 * it is read from invoices and authorizations so nothing is counted twice.
 */
export const budgets = finance.table(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    currency: text("currency").notNull(),
    currentRevision: integer("current_revision").notNull().default(1),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("budgets_org_id_key").on(t.organizationId, t.id),
    index("budgets_property_idx").on(t.organizationId, t.propertyId, t.periodStart),
    foreignKey({ name: "budgets_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    check("budgets_period_check", sql`${t.periodEnd} >= ${t.periodStart}`),
    check("budgets_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("budgets_revision_check", sql`${t.currentRevision} >= 1`),
  ],
);

export const budgetRevisions = finance.table(
  "budget_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    budgetId: uuid("budget_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    total: numeric("total", { precision: 12, scale: 2 }).notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("budget_revisions_number_key").on(t.organizationId, t.budgetId, t.revisionNumber),
    foreignKey({ name: "budget_revisions_budget_fk", columns: [t.organizationId, t.budgetId], foreignColumns: [budgets.organizationId, budgets.id] }),
    check("budget_revisions_number_check", sql`${t.revisionNumber} >= 1`),
    check("budget_revisions_total_check", sql`${t.total} >= 0`),
    check("budget_revisions_note_length", noteLength(t.note)),
  ],
);

export const budgetLines = finance.table(
  "budget_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    budgetId: uuid("budget_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    category: text("category").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("budget_lines_category_key").on(t.organizationId, t.budgetId, t.revisionNumber, t.category),
    foreignKey({
      name: "budget_lines_revision_fk",
      columns: [t.organizationId, t.budgetId, t.revisionNumber],
      foreignColumns: [budgetRevisions.organizationId, budgetRevisions.budgetId, budgetRevisions.revisionNumber],
    }),
    check("budget_lines_category_check", sql`${t.category} in (${inList(REQUEST_CATEGORIES)})`),
    check("budget_lines_amount_check", sql`${t.amount} > 0`),
  ],
);
