import { sql } from "drizzle-orm";
import { getDatabase, type Database } from "@/server/db/client";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface ScopeContext {
  /** Verified identity.users id of the person acting. */
  userId: string;
  /** Organization the request operates in; omit for cross-workspace reads such as the workspace switcher. */
  organizationId?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) throw new Error(`Invalid ${label}`);
}

/**
 * Runs fn in a transaction as the NOBYPASSRLS role dwello_app, with the
 * verified user and organization set transaction-locally. Row level security
 * then limits every statement to that organization and requires an active
 * membership. Settings end with the transaction, so a pooled connection never
 * carries one request's context into another.
 *
 * Only call this after the session has been verified server-side; never pass
 * ids taken from the client without resolving them first.
 */
export async function withScope<T>(
  context: ScopeContext,
  fn: (tx: Transaction) => Promise<T>,
  database: Database = getDatabase(),
  /** "snapshot": a read-only, repeatable-read transaction, so every statement sees the same moment (backups). */
  mode: "default" | "snapshot" = "default",
): Promise<T> {
  assertUuid(context.userId, "user id");
  if (context.organizationId) assertUuid(context.organizationId, "organization id");

  return database.transaction(
    async (tx) => {
      await tx.execute(sql`set local role dwello_app`);
      await tx.execute(
        sql`select set_config('app.user_id', ${context.userId}, true), set_config('app.organization_id', ${context.organizationId ?? ""}, true)`,
      );
      return fn(tx);
    },
    mode === "snapshot" ? { isolationLevel: "repeatable read", accessMode: "read only" } : undefined,
  );
}

/**
 * Runs fn as dwello_app with no user context. Only the SECURITY DEFINER
 * sign-in lookup and reference tables are reachable; RLS hides everything else.
 */
export async function withAnonymousScope<T>(
  fn: (tx: Transaction) => Promise<T>,
  database: Database = getDatabase(),
): Promise<T> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role dwello_app`);
    return fn(tx);
  });
}

/**
 * Runs fn as dwello_worker, which may lease outbox events across
 * organizations and nothing else. Handlers must re-enter withScope() with the
 * event's own organization and actor before touching business data.
 */
export async function withWorkerScope<T>(
  fn: (tx: Transaction) => Promise<T>,
  database: Database = getDatabase(),
): Promise<T> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role dwello_worker`);
    return fn(tx);
  });
}

/**
 * Runs fn as dwello_scheduler, which may only call
 * automation.scheduled_members() to find whom a scheduled job runs for. The
 * job must then re-enter withScope() as each member before reading anything.
 */
export async function withSchedulerScope<T>(
  fn: (tx: Transaction) => Promise<T>,
  database: Database = getDatabase(),
): Promise<T> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`set local role dwello_scheduler`);
    return fn(tx);
  });
}
