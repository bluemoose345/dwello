import { sql } from "drizzle-orm";
import { bigint, check, pgSchema, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { organizations } from "@/modules/identity/schema";

/**
 * Organization-scoped human reference numbers (PROP-000001, WO-000042, ...).
 * reference.next_reference() increments atomically; numbers are never reused.
 */
export const reference = pgSchema("reference");

export const REFERENCE_TYPES = ["PROP", "MR", "WO", "QT", "CTR", "AST", "INV", "INS", "APR"] as const;
export type ReferenceType = (typeof REFERENCE_TYPES)[number];

export const referenceNumberSequences = reference.table(
  "reference_number_sequences",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    recordType: text("record_type", { enum: REFERENCE_TYPES }).notNull(),
    nextValue: bigint("next_value", { mode: "number" }).notNull().default(1),
  },
  (t) => [
    primaryKey({ name: "reference_number_sequences_pkey", columns: [t.organizationId, t.recordType] }),
    check(
      "reference_number_sequences_type_check",
      sql`${t.recordType} in ('PROP', 'MR', 'WO', 'QT', 'CTR', 'AST', 'INV', 'INS', 'APR')`,
    ),
    check("reference_number_sequences_positive", sql`${t.nextValue} > 0`),
  ],
);
