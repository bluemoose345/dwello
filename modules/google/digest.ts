import { sql } from "drizzle-orm";
import type { Database } from "@/server/db/client";
import { withSchedulerScope, withScope } from "@/server/db/scope";
import { GMAIL_SEND_SCOPE } from "@/server/google/api";
import { sendAsUser } from "@/modules/google/mail";
import { activeWorkspaces, googleDeps, publicAppUrl, type GoogleDeps } from "@/modules/google/service";
import { notificationPath, type NotificationResource } from "@/modules/notifications/service";
import type { Portal } from "@/server/authz/catalog";

/**
 * Daily Email (spec 10): once a day, a person who turned it on gets their new
 * unread notifications in one email, sent from their own Gmail to that same
 * Gmail address. Nobody else is ever emailed by it. Each workspace is read in
 * that person's own scope, so it holds exactly what their bell holds.
 */

const MAX_ITEMS = 50;
/** On the first run, or after a long gap, only the last day is sent. */
const WINDOW_HOURS = 24;

export type DigestOutcome = "sent" | "empty" | "skipped" | "failed";

type Item = { workspace: string; title: string; detail: string | null; link: string | null };

/** Turns the daily email on or off for the person's own connection. */
export async function setEmailDigest(userId: string, enabled: boolean, database?: Database): Promise<boolean> {
  const result = await withScope(
    { userId },
    (tx) =>
      tx.execute(sql`
        update identity.google_connections set email_digest = ${enabled}, digest_sent_at = case when ${enabled} then coalesce(digest_sent_at, now()) else digest_sent_at end
        where user_id = ${userId}::uuid and status = 'active' and ${GMAIL_SEND_SCOPE} = any(scopes)`),
    database,
  );
  return (result.rowCount ?? 0) > 0;
}

async function unread(userId: string, since: Date, database?: Database): Promise<Item[]> {
  const appUrl = publicAppUrl();
  const items: Item[] = [];
  for (const workspace of await activeWorkspaces(userId, database)) {
    const rows = await withScope(
      { userId, organizationId: workspace.organizationId },
      (tx) =>
        tx.execute<{ slug: string; name: string; portal: Portal; title: string; detail: string | null; resource_type: NotificationResource; resource_id: string }>(sql`
          select o.slug, o.name, n.portal, n.title, n.detail, n.resource_type, n.resource_id
          from messaging.notifications n join identity.organizations o on o.id = n.organization_id
          where n.organization_id = ${workspace.organizationId}::uuid and n.recipient_user_id = ${userId}::uuid
            and n.read_at is null and n.created_at > ${since.toISOString()}::timestamptz
          order by n.created_at, n.id
          limit ${MAX_ITEMS}`),
      database,
      "snapshot",
    );
    for (const row of rows.rows) {
      const path = notificationPath(row.slug, { portal: row.portal, resourceType: row.resource_type, resourceId: row.resource_id });
      items.push({ workspace: row.name, title: row.title, detail: row.detail, link: appUrl ? `${appUrl}${path}` : null });
    }
  }
  return items.slice(0, MAX_ITEMS);
}

export function digestText(items: Item[]): { subject: string; text: string } {
  const lines: string[] = [];
  let workspace = "";
  for (const item of items) {
    if (item.workspace !== workspace) {
      if (workspace) lines.push("");
      workspace = item.workspace;
      lines.push(workspace, "");
    }
    lines.push(`- ${item.title}`);
    if (item.detail) lines.push(`  ${item.detail}`);
    if (item.link) lines.push(`  ${item.link}`);
  }
  const count = items.length;
  return { subject: `Dwello: ${count} New ${count === 1 ? "Notification" : "Notifications"}`, text: lines.join("\n") };
}

/** Sends one person's daily email when they have anything new and unread. */
export async function sendDigest(userId: string, deps: GoogleDeps | null = googleDeps(), database?: Database, now: Date = new Date()): Promise<DigestOutcome> {
  const found = await withScope(
    { userId },
    (tx) =>
      tx.execute<{ google_email: string; email_digest: boolean; status: string; scopes: string[]; digest_sent_at: Date | string | null; display_name: string | null }>(sql`
        select g.google_email, g.email_digest, g.status, g.scopes, g.digest_sent_at, p.display_name
        from identity.google_connections g left join identity.user_profiles p on p.user_id = g.user_id
        where g.user_id = ${userId}::uuid`),
    database,
  );
  const row = found.rows[0];
  if (!deps || !row || !row.email_digest || row.status !== "active" || !row.scopes.includes(GMAIL_SEND_SCOPE)) return "skipped";

  const floor = new Date(now.getTime() - WINDOW_HOURS * 3_600_000);
  const last = row.digest_sent_at === null ? floor : new Date(row.digest_sent_at);
  const items = await unread(userId, last > floor ? last : floor, database);
  const stamp = () => withScope({ userId }, (tx) => tx.execute(sql`update identity.google_connections set digest_sent_at = ${now.toISOString()}::timestamptz where user_id = ${userId}::uuid`), database);
  if (items.length === 0) {
    await stamp();
    return "empty";
  }
  const { subject, text } = digestText(items);
  const sent = await sendAsUser(userId, { to: row.google_email, toName: row.display_name, subject, text }, deps, database);
  if (!sent.ok) return "failed";
  await stamp();
  return "sent";
}

/** The daily run: everyone who turned the daily email on, each with their own access. */
export async function sendDigests(deps: GoogleDeps | null = googleDeps(), database?: Database, now: Date = new Date()): Promise<{ users: number; sent: number; failed: number }> {
  if (!deps) return { users: 0, sent: 0, failed: 0 };
  const users = await withSchedulerScope(async (tx) => {
    const found = await tx.execute<{ user_id: string }>(sql`select user_id from automation.email_digest_users()`);
    return found.rows.map((row) => row.user_id);
  }, database);
  let sent = 0;
  let failed = 0;
  for (const userId of users) {
    try {
      const outcome = await sendDigest(userId, deps, database, now);
      if (outcome === "sent") sent += 1;
      if (outcome === "failed") failed += 1;
    } catch (error) {
      failed += 1;
      console.error("google: daily email failed for a person", { error: error instanceof Error ? error.message : "unknown" });
    }
  }
  return { users: users.length, sent, failed };
}
