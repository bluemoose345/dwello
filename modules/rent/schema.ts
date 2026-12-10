import { sql } from "drizzle-orm";
import { type AnyPgColumn, check, date, foreignKey, index, numeric, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";
import { finance } from "@/modules/finance/schema";
import { properties, units } from "@/modules/portfolio/schema";

export const RENT_SOURCES = ["apartments_com"] as const;

const length = (column: unknown, min: number, max: number) =>
  sql`${column} is null or char_length(${column}) between ${sql.raw(String(min))} and ${sql.raw(String(max))}`;

/**
 * Rent charges and payments imported from the rent platform (Apartments.com).
 * One row per line of its export. dedupe_key makes a re-import of the same
 * line a no-op: the platform's ReferenceID when it has one, otherwise a hash
 * of the line plus its position among identical lines.
 */
export const rentEntries = finance.table(
  "rent_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    source: text("source").notNull().default("apartments_com"),
    entryType: text("entry_type").notNull(),
    memo: text("memo"),
    status: text("status").notNull(),
    initiatedOn: date("initiated_on").notNull(),
    completedOn: date("completed_on"),
    charge: numeric("charge", { precision: 12, scale: 2 }).notNull().default("0"),
    payment: numeric("payment", { precision: 12, scale: 2 }).notNull().default("0"),
    partyName: text("party_name"),
    transactionId: text("transaction_id"),
    referenceId: text("reference_id"),
    dedupeKey: text("dedupe_key").notNull(),
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    unique("rent_entries_dedupe_key").on(t.organizationId, t.source, t.dedupeKey),
    index("rent_entries_unit_idx").on(t.organizationId, t.propertyId, t.unitId, t.initiatedOn),
    foreignKey({ name: "rent_entries_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "rent_entries_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    check("rent_entries_source_check", sql`${t.source} in (${sql.raw(RENT_SOURCES.map((v) => `'${v}'`).join(", "))})`),
    check("rent_entries_amounts_check", sql`${t.charge} >= 0 and ${t.payment} >= 0 and (${t.charge} = 0 or ${t.payment} = 0)`),
    check("rent_entries_type_length", sql`char_length(${t.entryType}) between 1 and 80`),
    check("rent_entries_status_length", sql`char_length(${t.status}) between 1 and 40`),
    check("rent_entries_memo_length", length(t.memo, 1, 500)),
    check("rent_entries_party_length", length(t.partyName, 1, 200)),
    check("rent_entries_transaction_length", length(t.transactionId, 1, 100)),
    check("rent_entries_reference_length", length(t.referenceId, 1, 100)),
    check("rent_entries_key_length", sql`char_length(${t.dedupeKey}) between 1 and 200`),
  ],
);
