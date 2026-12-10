import { sql } from "drizzle-orm";
import { type AnyPgColumn, check, date, foreignKey, index, integer, numeric, pgSchema, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";
import { contractors } from "@/modules/contractors/schema";
import { workOrders } from "@/modules/maintenance/schema";

/**
 * Finance (spec 6): quotes now; approvals, change orders, invoices and
 * payments follow. Money is numeric(12,2) in the organization's currency and
 * is never handled as floating point: the service works in whole cents.
 *
 * A quote is one contractor's bid for one work order. Each figure the
 * contractor sends is a new, immutable version, so an approval can point at
 * exactly what was agreed. Declined and expired bids are kept.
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
