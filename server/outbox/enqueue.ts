import { outboxEvents } from "@/server/outbox/schema";
import type { Transaction } from "@/server/db/scope";

export interface OutboxEventInput {
  organizationId: string;
  eventType: string;
  aggregateType: string;
  aggregateId?: string | null;
  actorUserId?: string | null;
  payload?: Record<string, unknown>;
  /** Optional idempotency key; a second event with the same key is ignored. */
  dedupeKey?: string | null;
}

/**
 * Saves an event in the same transaction as the business change (transactional
 * outbox). The worker only ever sees committed events.
 */
export async function enqueueEvent(tx: Transaction, event: OutboxEventInput): Promise<void> {
  await tx
    .insert(outboxEvents)
    .values({
      organizationId: event.organizationId,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId ?? null,
      actorUserId: event.actorUserId ?? null,
      payload: event.payload ?? {},
      dedupeKey: event.dedupeKey ?? null,
    })
    .onConflictDoNothing({ target: [outboxEvents.organizationId, outboxEvents.dedupeKey] });
}
