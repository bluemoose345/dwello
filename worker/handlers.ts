import { loadAccessContext } from "../server/authz/access-context";
import { withScope } from "../server/db/scope";
import type { Database } from "../server/db/client";

export interface LeasedEvent {
  id: string;
  organizationId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string | null;
  actorUserId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
}

export type EventHandler = (event: LeasedEvent, database: Database) => Promise<void>;

/**
 * Handlers must be idempotent (an event can be delivered more than once) and
 * must re-check authorization at handling time: they run inside withScope()
 * with the event's own organization and actor, never with worker privileges.
 */
async function recheckActor(event: LeasedEvent, database: Database): Promise<boolean> {
  if (!event.actorUserId) return true;
  const actorUserId = event.actorUserId;
  const context = await withScope(
    { userId: actorUserId, organizationId: event.organizationId },
    (tx) => loadAccessContext(tx, actorUserId, event.organizationId),
    database,
  );
  return context !== null;
}

/** Events only feed notifications, which arrive later; until then handlers record and acknowledge them. */
const acknowledge: EventHandler = async (event, database) => {
  const actorStillMember = await recheckActor(event, database);
  console.log(
    JSON.stringify({
      level: "info",
      message: "outbox event handled",
      eventId: event.id,
      eventType: event.eventType,
      actorStillMember,
    }),
  );
};

export const HANDLERS: Record<string, EventHandler> = {
  "portfolio.property.created": acknowledge,
  "identity.role_assignment.granted": acknowledge,
  "identity.role_assignment.revoked": acknowledge,
  "identity.membership.suspended": acknowledge,
  "identity.membership.reactivated": acknowledge,
  "maintenance.request.created": acknowledge,
  "maintenance.request.emergency": acknowledge,
  "maintenance.request.status_changed": acknowledge,
  "maintenance.request.comment_added": acknowledge,
  "maintenance.request.note_added": acknowledge,
  "maintenance.work_order.created": acknowledge,
  "maintenance.work_order.status_changed": acknowledge,
  "maintenance.appointment.scheduled": acknowledge,
  "maintenance.appointment.rescheduled": acknowledge,
  "maintenance.appointment.cancelled": acknowledge,
  "maintenance.appointment.confirmed": acknowledge,
  "maintenance.appointment.reschedule_requested": acknowledge,
  "maintenance.appointment.contractor_confirmed": acknowledge,
  "maintenance.appointment.contractor_reschedule_requested": acknowledge,
  "messaging.message_sent": acknowledge,
};
