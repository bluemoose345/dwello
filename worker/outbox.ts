import { sql } from "drizzle-orm";
import { withWorkerScope } from "../server/db/scope";
import type { Database } from "../server/db/client";
import { HANDLERS, type LeasedEvent } from "./handlers";

const LEASE_SECONDS = 60;

/** Exponential backoff with a cap: 30s, 60s, 120s ... up to 1 hour. */
export function backoffSeconds(attempt: number): number {
  return Math.min(30 * 2 ** Math.max(attempt - 1, 0), 3600);
}

/**
 * Leases up to `limit` ready events (pending, or processing with an expired
 * lease). FOR UPDATE SKIP LOCKED lets several workers run without taking the
 * same event.
 */
export async function leaseEvents(database: Database, limit: number): Promise<LeasedEvent[]> {
  return withWorkerScope(async (tx) => {
    const result = await tx.execute<{
      id: string;
      organization_id: string;
      event_type: string;
      aggregate_type: string;
      aggregate_id: string | null;
      actor_user_id: string | null;
      payload: Record<string, unknown>;
      attempts: number;
      max_attempts: number;
    }>(sql`
      update automation.outbox_events e
      set status = 'processing',
          attempts = e.attempts + 1,
          lease_expires_at = now() + make_interval(secs => ${LEASE_SECONDS})
      where e.id in (
        select id from automation.outbox_events
        where (status = 'pending' and available_at <= now())
           or (status = 'processing' and lease_expires_at < now())
        order by available_at
        limit ${limit}
        for update skip locked
      )
      returning e.id, e.organization_id, e.event_type, e.aggregate_type, e.aggregate_id,
                e.actor_user_id, e.payload, e.attempts, e.max_attempts`);
    return result.rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      eventType: row.event_type,
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      actorUserId: row.actor_user_id,
      payload: row.payload,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
    }));
  }, database);
}

async function markCompleted(database: Database, id: string): Promise<void> {
  await withWorkerScope(
    (tx) =>
      tx.execute(sql`
        update automation.outbox_events
        set status = 'completed', processed_at = now(), lease_expires_at = null, last_error = null
        where id = ${id}`),
    database,
  );
}

async function markFailed(database: Database, event: LeasedEvent, error: unknown): Promise<"retry" | "dead_letter"> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  const outcome = event.attempts >= event.maxAttempts ? "dead_letter" : "retry";
  await withWorkerScope(
    (tx) =>
      tx.execute(sql`
        update automation.outbox_events
        set status = ${outcome === "dead_letter" ? "dead_letter" : "pending"},
            available_at = now() + make_interval(secs => ${backoffSeconds(event.attempts)}),
            lease_expires_at = null,
            last_error = ${message}
        where id = ${event.id}`),
    database,
  );
  return outcome;
}

export interface BatchResult {
  leased: number;
  completed: number;
  retried: number;
  deadLettered: number;
}

/** Leases and handles one batch. Unknown event types are retried, then dead-lettered. */
export async function processBatch(database: Database, limit = 20): Promise<BatchResult> {
  const events = await leaseEvents(database, limit);
  const result: BatchResult = { leased: events.length, completed: 0, retried: 0, deadLettered: 0 };
  for (const event of events) {
    try {
      const handler = HANDLERS[event.eventType];
      if (!handler) throw new Error(`No handler for event type ${event.eventType}`);
      await handler(event, database);
      await markCompleted(database, event.id);
      result.completed += 1;
    } catch (error) {
      const outcome = await markFailed(database, event, error);
      if (outcome === "dead_letter") result.deadLettered += 1;
      else result.retried += 1;
    }
  }
  return result;
}
