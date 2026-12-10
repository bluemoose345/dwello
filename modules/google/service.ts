import { sql } from "drizzle-orm";
import { recordAudit } from "@/server/audit/record";
import { loadAccessContext } from "@/server/authz/access-context";
import { PORTALS, type Portal } from "@/server/authz/catalog";
import { holdsAnywhere } from "@/server/authz/policy";
import type { Database } from "@/server/db/client";
import { withSchedulerScope, withScope, type Transaction } from "@/server/db/scope";
import { optionalEnv } from "@/server/config/env";
import {
  CALENDAR_SCOPE,
  GMAIL_SEND_SCOPE,
  GoogleAccessRevoked,
  calendarMissing,
  createCalendar,
  deleteCalendar,
  deleteEvent,
  googleClientConfig,
  putEvent,
  refreshAccessToken,
  revokeToken,
  sendMail,
  type CalendarEventBody,
  type ConnectedAccount,
} from "@/server/google/api";
import { decryptToken, encryptToken } from "@/server/google/token-crypto";
import { calendarItems, type CalendarItem, type CalendarSourceType } from "@/modules/google/calendar";
import { APP_NAME } from "@/server/config/brand";

/**
 * Each person's own Google connection (spec 9: calendar integration; spec 10:
 * email). Everything here runs as that person: their connection row is only
 * visible to them (the "self" policy), and the calendar shows only what their
 * own access shows in each workspace. Google calls never happen inside a
 * database transaction.
 */

export const CALENDAR_NAME = APP_NAME;
const DEFAULT_TIME_ZONE = "America/New_York";
/** Google calls per sync; the next sync carries on from where this one stopped. */
const MAX_CALLS = 300;
/** Past events stay on the calendar; their links are forgotten after this long. */
const FORGET_AFTER_DAYS = 400;

export interface GoogleDeps {
  refresh(refreshToken: string): Promise<string>;
  revoke(token: string): Promise<void>;
  createCalendar(accessToken: string, summary: string, timeZone: string): Promise<string>;
  deleteCalendar(accessToken: string, calendarId: string): Promise<void>;
  putEvent(accessToken: string, calendarId: string, eventId: string, body: CalendarEventBody, known: boolean): Promise<void>;
  deleteEvent(accessToken: string, calendarId: string, eventId: string): Promise<void>;
  sendMail(accessToken: string, raw: string): Promise<string>;
}

/** The real Google client, or null when Google isn't set up (client id, secret, token key). */
export function googleDeps(): GoogleDeps | null {
  const config = googleClientConfig();
  if (!config) return null;
  return {
    refresh: (token) => refreshAccessToken(config, token),
    revoke: revokeToken,
    createCalendar,
    deleteCalendar,
    putEvent,
    deleteEvent,
    sendMail,
  };
}

/** Where links in calendar events point; null leaves them out. */
export function publicAppUrl(): string | null {
  const configured = optionalEnv("NEXT_PUBLIC_APP_URL");
  if (configured) return configured.replace(/\/+$/u, "");
  const production = optionalEnv("VERCEL_PROJECT_PRODUCTION_URL");
  return production ? `https://${production}` : null;
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

export interface GoogleConnectionView {
  email: string;
  status: "active" | "revoked";
  canSendEmail: boolean;
  hasCalendar: boolean;
  emailDigest: boolean;
  connectedAt: Date;
  syncedAt: Date | null;
  syncError: string | null;
}

type ConnectionRow = {
  google_subject: string;
  google_email: string;
  scopes: string[];
  refresh_token: Buffer;
  status: "active" | "revoked";
  calendar_id: string | null;
  connected_at: Date | string;
  synced_at: Date | string | null;
  sync_error: string | null;
  email_digest: boolean;
};

async function connectionRow(tx: Transaction, userId: string): Promise<ConnectionRow | null> {
  const result = await tx.execute<ConnectionRow>(sql`
    select google_subject, google_email, scopes, refresh_token, status, calendar_id, connected_at, synced_at, sync_error, email_digest
    from identity.google_connections where user_id = ${userId}::uuid`);
  return result.rows[0] ?? null;
}

const loadRow = (userId: string, database?: Database) => withScope({ userId }, (tx) => connectionRow(tx, userId), database);

export async function googleConnection(userId: string, database?: Database): Promise<GoogleConnectionView | null> {
  const row = await loadRow(userId, database);
  if (!row) return null;
  return {
    email: row.google_email,
    status: row.status,
    canSendEmail: row.scopes.includes(GMAIL_SEND_SCOPE),
    hasCalendar: row.scopes.includes(CALENDAR_SCOPE) && row.calendar_id !== null,
    emailDigest: row.email_digest,
    connectedAt: new Date(row.connected_at),
    syncedAt: row.synced_at === null ? null : new Date(row.synced_at),
    syncError: row.sync_error,
  };
}

/** The person's active workspaces (ids and time zones), in their own scope. */
export async function activeWorkspaces(userId: string, database?: Database): Promise<{ organizationId: string; timezone: string }[]> {
  const result = await withScope(
    { userId },
    (tx) =>
      tx.execute<{ organization_id: string; timezone: string }>(sql`
        select m.organization_id, o.timezone from identity.organization_memberships m join identity.organizations o on o.id = m.organization_id
        where m.user_id = ${userId}::uuid and m.status = 'active' and o.status = 'active'
          and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
        order by o.name, o.id`),
    database,
  );
  return result.rows.map((row) => ({ organizationId: row.organization_id, timezone: row.timezone }));
}

/** Records a connection change in each of the person's workspaces (no addresses or tokens). */
async function auditEverywhere(userId: string, action: string, details: Record<string, unknown>, database?: Database): Promise<void> {
  for (const workspace of await activeWorkspaces(userId, database)) {
    await withScope(
      { userId, organizationId: workspace.organizationId },
      (tx) => recordAudit(tx, { organizationId: workspace.organizationId, actorUserId: userId, action, resourceType: "google_connection", resourceId: userId, outcome: "success", details }),
      database,
    );
  }
}

/** Best effort: removes the Dwello calendar and revokes the grant at Google. */
async function releaseAtGoogle(userId: string, row: ConnectionRow, deps: GoogleDeps): Promise<void> {
  let refreshToken: string;
  try {
    refreshToken = decryptToken(row.refresh_token, userId);
  } catch {
    return;
  }
  if (row.calendar_id && row.status === "active") {
    try {
      await deps.deleteCalendar(await deps.refresh(refreshToken), row.calendar_id);
    } catch (error) {
      console.error("google: calendar not removed", { error: error instanceof Error ? error.message : "unknown" });
    }
  }
  try {
    await deps.revoke(refreshToken);
  } catch (error) {
    console.error("google: token not revoked", { error: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * Saves a newly granted connection. Reconnecting the same Google account
 * keeps its Dwello calendar; switching to another account first removes the
 * old account's calendar and access. Makes the Dwello calendar when Calendar
 * was granted.
 */
export async function connectGoogle(userId: string, account: ConnectedAccount, deps: GoogleDeps, database?: Database): Promise<void> {
  const sealed = encryptToken(account.refreshToken, userId);
  const previous = await loadRow(userId, database);
  const sameAccount = previous?.google_subject === account.subject;
  if (previous && !sameAccount) await releaseAtGoogle(userId, previous, deps);
  const calendarGranted = account.scopes.includes(CALENDAR_SCOPE);
  const keptCalendar = sameAccount && calendarGranted && previous?.status === "active" ? (previous?.calendar_id ?? null) : null;

  await withScope(
    { userId },
    async (tx) => {
      if (previous && !keptCalendar) await tx.execute(sql`delete from identity.google_calendar_events where user_id = ${userId}::uuid`);
      await tx.execute(sql`
        insert into identity.google_connections (user_id, google_subject, google_email, scopes, refresh_token, status, calendar_id, connected_at, synced_at, sync_error)
        values (${userId}::uuid, ${account.subject}, ${account.email}, ${`{${account.scopes.join(",")}}`}::text[], ${sealed}::bytea, 'active', ${keptCalendar}, now(), null, null)
        on conflict (user_id) do update set google_subject = excluded.google_subject, google_email = excluded.google_email, scopes = excluded.scopes,
          refresh_token = excluded.refresh_token, status = 'active', calendar_id = excluded.calendar_id, connected_at = now(), synced_at = null, sync_error = null`);
    },
    database,
  );

  if (calendarGranted && !keptCalendar) {
    const timeZone = (await activeWorkspaces(userId, database))[0]?.timezone ?? DEFAULT_TIME_ZONE;
    const calendarId = await deps.createCalendar(account.accessToken, CALENDAR_NAME, timeZone);
    await withScope({ userId }, (tx) => tx.execute(sql`update identity.google_connections set calendar_id = ${calendarId} where user_id = ${userId}::uuid`), database);
  }
  await auditEverywhere(userId, "google.connected", { email: account.scopes.includes(GMAIL_SEND_SCOPE), calendar: calendarGranted }, database);
}

/** Removes the Dwello calendar, revokes Dwello's access at Google and deletes the stored token. */
export async function disconnectGoogle(userId: string, deps: GoogleDeps | null, database?: Database): Promise<void> {
  const row = await loadRow(userId, database);
  if (!row) return;
  if (deps) await releaseAtGoogle(userId, row, deps);
  await withScope({ userId }, (tx) => tx.execute(sql`delete from identity.google_connections where user_id = ${userId}::uuid`), database);
  await auditEverywhere(userId, "google.disconnected", {}, database);
}

// ---------------------------------------------------------------------------
// Calendar sync
// ---------------------------------------------------------------------------

export interface SyncResult {
  status: "synced" | "skipped" | "failed" | "revoked";
  created: number;
  updated: number;
  deleted: number;
}

type Mapping = {
  organization_id: string;
  source_type: CalendarSourceType;
  source_id: string;
  google_event_id: string;
  content_hash: string;
  starts_at: Date | string;
};

const keyOf = (item: { sourceType: string; sourceId: string }) => `${item.sourceType}:${item.sourceId}`;

function portalsOf(context: NonNullable<Awaited<ReturnType<typeof loadAccessContext>>>): Portal[] {
  return (Object.keys(PORTALS) as Portal[]).filter((portal) => holdsAnywhere(context, PORTALS[portal].permission));
}

/** Calendar items per workspace; null for a workspace that couldn't be read this time (its events are left alone). */
async function desiredItems(userId: string, database?: Database): Promise<{ items: CalendarItem[]; failed: Set<string> }> {
  const appUrl = publicAppUrl();
  const items: CalendarItem[] = [];
  const failed = new Set<string>();
  for (const workspace of await activeWorkspaces(userId, database)) {
    try {
      const found = await withScope(
        { userId, organizationId: workspace.organizationId },
        async (tx) => {
          const context = await loadAccessContext(tx, userId, workspace.organizationId);
          return context ? calendarItems(tx, context, portalsOf(context), appUrl) : [];
        },
        database,
        "snapshot",
      );
      items.push(...found);
    } catch (error) {
      failed.add(workspace.organizationId);
      console.error("google: calendar items not read", { organizationId: workspace.organizationId, error: error instanceof Error ? error.message : "unknown" });
    }
  }
  return { items, failed };
}

async function saveMappings(userId: string, upserts: CalendarItem[], removals: Mapping[], database?: Database): Promise<void> {
  if (upserts.length === 0 && removals.length === 0) return;
  await withScope(
    { userId },
    async (tx) => {
      for (const item of upserts) {
        await tx.execute(sql`
          insert into identity.google_calendar_events (user_id, organization_id, source_type, source_id, google_event_id, content_hash, starts_at, synced_at)
          values (${userId}::uuid, ${item.organizationId}::uuid, ${item.sourceType}, ${item.sourceId}::uuid, ${item.eventId}, ${item.hash}, ${item.startsAt.toISOString()}::timestamptz, now())
          on conflict (user_id, source_type, source_id) do update set google_event_id = excluded.google_event_id, content_hash = excluded.content_hash,
            starts_at = excluded.starts_at, synced_at = now()`);
      }
      for (const mapping of removals) {
        await tx.execute(sql`
          delete from identity.google_calendar_events where user_id = ${userId}::uuid and source_type = ${mapping.source_type} and source_id = ${mapping.source_id}::uuid
            and google_event_id = ${mapping.google_event_id}`);
      }
    },
    database,
  );
}

async function recordSync(userId: string, error: string | null, database?: Database, extra?: (tx: Transaction) => Promise<unknown>): Promise<void> {
  await withScope(
    { userId },
    async (tx) => {
      await extra?.(tx);
      await tx.execute(sql`update identity.google_connections set synced_at = now(), sync_error = ${error} where user_id = ${userId}::uuid`);
    },
    database,
  );
}

/**
 * Brings one person's Dwello calendar in line with what they can see now:
 * adds new items, updates changed ones (a rescheduled visit moves), and
 * removes upcoming events for anything cancelled or no longer visible to
 * them. Events already in the past are left as a record.
 */
export async function syncCalendar(userId: string, deps: GoogleDeps, database?: Database, now: Date = new Date(), retry = true): Promise<SyncResult> {
  const result: SyncResult = { status: "skipped", created: 0, updated: 0, deleted: 0 };
  const row = await loadRow(userId, database);
  if (!row || row.status !== "active" || !row.scopes.includes(CALENDAR_SCOPE)) return result;

  let accessToken: string;
  try {
    let refreshToken: string;
    try {
      refreshToken = decryptToken(row.refresh_token, userId);
    } catch {
      // The token key changed: only connecting again helps.
      throw new GoogleAccessRevoked();
    }
    accessToken = await deps.refresh(refreshToken);
  } catch (error) {
    if (error instanceof GoogleAccessRevoked) {
      await recordSync(userId, "Google access was removed.", database, (tx) =>
        tx.execute(sql`update identity.google_connections set status = 'revoked' where user_id = ${userId}::uuid`),
      );
      return { ...result, status: "revoked" };
    }
    await recordSync(userId, "Google didn't respond.", database);
    return { ...result, status: "failed" };
  }

  let calendarId = row.calendar_id;
  if (!calendarId) {
    const timeZone = (await activeWorkspaces(userId, database))[0]?.timezone ?? DEFAULT_TIME_ZONE;
    calendarId = await deps.createCalendar(accessToken, CALENDAR_NAME, timeZone);
    await withScope({ userId }, (tx) => tx.execute(sql`update identity.google_connections set calendar_id = ${calendarId} where user_id = ${userId}::uuid`), database);
  }

  const { items, failed } = await desiredItems(userId, database);
  const mappings = await withScope(
    { userId },
    (tx) =>
      tx.execute<Mapping>(sql`
        select organization_id, source_type, source_id, google_event_id, content_hash, starts_at from identity.google_calendar_events where user_id = ${userId}::uuid`),
    database,
  );
  const known = new Map(mappings.rows.map((mapping) => [keyOf({ sourceType: mapping.source_type, sourceId: mapping.source_id }), mapping]));
  const wanted = new Set(items.map(keyOf));
  const isPast = (mapping: Mapping) => new Date(mapping.starts_at).getTime() < now.getTime();

  const upserts: CalendarItem[] = [];
  const removals: Mapping[] = [];
  let calls = 0;
  let error: string | null = null;
  try {
    for (const item of items) {
      if (calls >= MAX_CALLS) break;
      const mapping = known.get(keyOf(item));
      if (mapping && mapping.google_event_id === item.eventId && mapping.content_hash === item.hash) continue;
      // A service visit that moved to another date has a new event; an upcoming old one goes.
      if (mapping && mapping.google_event_id !== item.eventId && !isPast(mapping)) {
        await deps.deleteEvent(accessToken, calendarId, mapping.google_event_id);
        calls += 1;
      }
      const same = mapping?.google_event_id === item.eventId;
      await deps.putEvent(accessToken, calendarId, item.eventId, item.body, same);
      calls += 1;
      upserts.push(item);
      if (same) result.updated += 1;
      else result.created += 1;
    }
    for (const mapping of mappings.rows) {
      if (calls >= MAX_CALLS) break;
      if (wanted.has(keyOf({ sourceType: mapping.source_type, sourceId: mapping.source_id }))) continue;
      if (failed.has(mapping.organization_id)) continue;
      if (isPast(mapping)) continue;
      await deps.deleteEvent(accessToken, calendarId, mapping.google_event_id);
      calls += 1;
      removals.push(mapping);
      result.deleted += 1;
    }
  } catch (caught) {
    if (calendarMissing(caught)) {
      // The person deleted the Dwello calendar in Google: start a new one.
      await recordSync(userId, null, database, async (tx) => {
        await tx.execute(sql`delete from identity.google_calendar_events where user_id = ${userId}::uuid`);
        await tx.execute(sql`update identity.google_connections set calendar_id = null where user_id = ${userId}::uuid`);
      });
      return retry ? syncCalendar(userId, deps, database, now, false) : { ...result, status: "failed" };
    }
    error = caught instanceof GoogleAccessRevoked ? "Google access was removed." : "Calendar sync failed.";
    console.error("google: calendar sync stopped", { error: caught instanceof Error ? caught.message : "unknown" });
  }

  await saveMappings(userId, upserts, removals, database);
  await recordSync(userId, error, database, (tx) =>
    tx.execute(sql`
      delete from identity.google_calendar_events where user_id = ${userId}::uuid and starts_at < ${now.toISOString()}::timestamptz - ${FORGET_AFTER_DAYS}::int * interval '1 day'`),
  );
  return { ...result, status: error ? "failed" : "synced" };
}

/** Syncs everyone connected who belongs to the workspace (or everyone, for the daily run), each as themselves. */
export async function syncCalendars(options: { organizationId?: string; now?: Date } = {}, deps: GoogleDeps | null = googleDeps(), database?: Database): Promise<{ users: number; failed: number }> {
  if (!deps) return { users: 0, failed: 0 };
  const users = await withSchedulerScope(async (tx) => {
    const found = await tx.execute<{ user_id: string }>(sql`select user_id from automation.calendar_sync_users(${options.organizationId ?? null}::uuid)`);
    return found.rows.map((row) => row.user_id);
  }, database);
  let failed = 0;
  for (const userId of users) {
    try {
      const outcome = await syncCalendar(userId, deps, database, options.now);
      if (outcome.status === "failed") failed += 1;
    } catch (error) {
      failed += 1;
      console.error("google: calendar sync failed for a person", { error: error instanceof Error ? error.message : "unknown" });
    }
  }
  return { users: users.length, failed };
}
