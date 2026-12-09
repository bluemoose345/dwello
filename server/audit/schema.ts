import { sql } from "drizzle-orm";
import { check, index, jsonb, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";

/**
 * Append-only audit trail (spec 3, 13.1). Rows can be inserted and read within
 * the caller's organization; a trigger rejects every UPDATE, DELETE and
 * TRUNCATE, including from the table owner.
 */
export const audit = pgSchema("audit");

export const AUDIT_OUTCOMES = ["success", "denied", "failure"] as const;

export const auditLogs = audit.table(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    /** Null for system actions (e.g. worker jobs without a user actor). */
    actorUserId: uuid("actor_user_id").references(() => users.id),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: uuid("resource_id"),
    outcome: text("outcome", { enum: AUDIT_OUTCOMES }).notNull(),
    correlationId: text("correlation_id"),
    /** Redacted, recipient-safe details. Never secrets, tokens or entry codes. */
    details: jsonb("details").notNull().default({}),
  },
  (t) => [
    index("audit_logs_org_time_idx").on(t.organizationId, t.occurredAt.desc()),
    index("audit_logs_resource_idx").on(t.organizationId, t.resourceType, t.resourceId),
    check("audit_logs_outcome_check", sql`${t.outcome} in ('success', 'denied', 'failure')`),
  ],
);
