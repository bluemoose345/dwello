import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgSchema, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";

/**
 * Transactional outbox (spec 13.2). Services insert an event in the same
 * transaction as the business change; the worker leases committed events,
 * retries with backoff and dead-letters after max_attempts.
 */
export const automation = pgSchema("automation");

export const OUTBOX_STATUSES = ["pending", "processing", "completed", "dead_letter"] as const;

export const outboxEvents = automation.table(
  "outbox_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id"),
    /** The user whose authority the handler re-checks; null for system events. */
    actorUserId: uuid("actor_user_id").references(() => users.id),
    payload: jsonb("payload").notNull().default({}),
    /** Optional idempotency key; a duplicate insert is ignored. */
    dedupeKey: text("dedupe_key"),
    status: text("status", { enum: OUTBOX_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(8),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [
    unique("outbox_events_dedupe_key").on(t.organizationId, t.dedupeKey),
    index("outbox_events_ready_idx").on(t.status, t.availableAt),
    check("outbox_events_status_check", sql`${t.status} in ('pending', 'processing', 'completed', 'dead_letter')`),
    check("outbox_events_attempts_range", sql`${t.attempts} >= 0 and ${t.maxAttempts} > 0`),
  ],
);
