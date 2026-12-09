import { auditLogs, type AUDIT_OUTCOMES } from "@/server/audit/schema";
import type { Transaction } from "@/server/db/scope";

export interface AuditEntry {
  organizationId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  outcome: (typeof AUDIT_OUTCOMES)[number];
  correlationId?: string | null;
  /** Must already be redacted: no secrets, tokens, entry codes or bank details. */
  details?: Record<string, unknown>;
}

/** Appends an audit entry in the caller's transaction, so it commits or rolls back with the change. */
export async function recordAudit(tx: Transaction, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLogs).values({
    organizationId: entry.organizationId,
    actorUserId: entry.actorUserId,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    outcome: entry.outcome,
    correlationId: entry.correlationId ?? null,
    details: entry.details ?? {},
  });
}
