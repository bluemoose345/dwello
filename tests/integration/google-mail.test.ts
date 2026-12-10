import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { CALENDAR_SCOPE, GMAIL_SEND_SCOPE, GoogleAccessRevoked, type ConnectedAccount } from "@/server/google/api";
import { addContact, createContractor } from "@/modules/contractors/service";
import { createWorkOrder } from "@/modules/maintenance/work-orders";
import { createInvitation, invitationEmail } from "@/modules/identity/invitations";
import { canSendGmail, sendAsUser } from "@/modules/google/mail";
import { connectGoogle, googleConnection, type GoogleDeps } from "@/modules/google/service";
import { logWorkOrderEmail, workOrderEmailDraft } from "@/modules/maintenance/work-order-email";
import { listContactLog } from "@/modules/messaging/contact-log";
import { dailyEmailEnabled, sendDigest, sendDigests, setEmailDigest } from "@/modules/google/digest";
import { withSchedulerScope } from "@/server/db/scope";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

/** Decodes a raw Gmail message into headers and text. */
function decode(raw: string) {
  const message = Buffer.from(raw, "base64url").toString("utf8");
  const [head = "", body = ""] = message.split("\r\n\r\n");
  const headers = Object.fromEntries(
    head
      .replace(/\r\n /gu, " ")
      .split("\r\n")
      .map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]),
  );
  const words = (value: string) =>
    value
      .replace(/\?=\s+=\?UTF-8\?B\?/gu, "?==?UTF-8?B?")
      .replace(/=\?UTF-8\?B\?([^?]+)\?=/gu, (_match, encoded: string) => Buffer.from(encoded, "base64").toString("utf8"));
  return { headers, subject: words(headers.subject ?? ""), from: words(headers.from ?? ""), to: words(headers.to ?? ""), text: Buffer.from(body.replace(/\r\n/gu, ""), "base64").toString("utf8") };
}

describeDb("sending email from a person's own Gmail", () => {
  let db: Database;
  let pool: Pool;
  let savedKey: string | undefined;
  let savedUrl: string | undefined;
  const sent: { token: string; raw: string }[] = [];
  let refreshError: Error | null = null;
  const deps: GoogleDeps = {
    refresh: async (token) => {
      if (refreshError) throw refreshError;
      return `access:${token}`;
    },
    revoke: async () => undefined,
    createCalendar: async () => "calendar",
    deleteCalendar: async () => undefined,
    putEvent: async () => undefined,
    deleteEvent: async () => undefined,
    sendMail: async (token, raw) => {
      sent.push({ token, raw });
      return "id";
    },
  };
  const ids = {} as Record<"org" | "admin" | "pm" | "other" | "propA" | "propB" | "unit" | "contractor" | "workOrder", string>;

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>): Promise<T> {
    const ctx = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!ctx) throw new Error("expected access context");
    return withScope({ userId, organizationId: ids.org }, (tx) => run(tx, ctx), db);
  }

  const account = (userId: string, scopes = [GMAIL_SEND_SCOPE, CALENDAR_SCOPE]): ConnectedAccount => ({
    refreshToken: `refresh-${userId}`,
    accessToken: `access-${userId}`,
    scopes: ["openid", "email", ...scopes],
    subject: `google-${userId}`,
    email: `sender-${userId.slice(0, 6)}@gmail.example`,
  });

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  beforeAll(async () => {
    savedKey = process.env.GOOGLE_TOKEN_KEY;
    savedUrl = process.env.NEXT_PUBLIC_APP_URL;
    process.env.GOOGLE_TOKEN_KEY = randomBytes(32).toString("hex");
    process.env.NEXT_PUBLIC_APP_URL = "https://dwello.example";
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Mail Org")).id;
    ids.propA = await createProperty(db, ids.org, "Mail Place");
    ids.propB = await createProperty(db, ids.org, "Far Place");
    ids.unit = await createUnit(db, ids.org, ids.propA, "2");
    ids.admin = await member("Mia Müller", "org_admin");
    ids.pm = await member("Far Manager", "property_manager", { propertyId: ids.propB });
    ids.other = await member("No Gmail", "org_admin");
    ids.contractor = (await as(ids.admin, (tx, ctx) => createContractor(tx, ctx, { name: "Mail Plumbing", trades: ["plumbing"], email: "office@plumbing.example" }))).id;
    await as(ids.admin, (tx, ctx) => addContact(tx, ctx, { contractorId: ids.contractor, name: "Pat Pipes", role: "technician", email: "pat@plumbing.example" }));
    ids.workOrder = (
      await as(ids.admin, (tx, ctx) =>
        createWorkOrder(tx, ctx, { category: "plumbing", title: "Fix Leak", description: "Under the sink.", priority: "normal", propertyId: ids.propA, unitId: ids.unit, contractorId: ids.contractor }),
      )
    ).id;
    await connectGoogle(ids.admin, account(ids.admin), deps, db);
    await connectGoogle(ids.pm, account(ids.pm), deps, db);
    await connectGoogle(ids.other, account(ids.other, [CALENDAR_SCOPE]), deps, db);
  });

  afterAll(async () => {
    process.env.GOOGLE_TOKEN_KEY = savedKey;
    if (savedUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = savedUrl;
    await pool?.end();
  });

  it("sends from the person's own address, with encoded headers", async () => {
    expect(await canSendGmail(ids.admin, deps, db)).toBe(true);
    expect(await canSendGmail(ids.other, deps, db)).toBe(false);
    expect(await canSendGmail(ids.admin, null, db)).toBe(false);

    const outcome = await sendAsUser(ids.admin, { to: "zoe@example.com", toName: "Zoë\r\nBcc: evil@example.com", subject: "Façade\r\nBcc: evil@example.com", text: "Line one\nLine two" }, deps, db);
    expect(outcome).toEqual({ ok: true });
    const message = decode(sent.at(-1)!.raw);
    expect(sent.at(-1)!.token).toBe(`access:refresh-${ids.admin}`);
    expect(message.from).toBe(`Mia Müller <sender-${ids.admin.slice(0, 6)}@gmail.example>`);
    expect(message.subject).toBe("Façade Bcc: evil@example.com");
    expect(Object.keys(message.headers)).not.toContain("bcc");
    expect(message.text).toBe("Line one\r\nLine two");

    // Without Gmail granted, or with a bad address, nothing is sent.
    const before = sent.length;
    expect(await sendAsUser(ids.other, { to: "a@example.com", subject: "Hi", text: "Hi" }, deps, db)).toEqual({ ok: false, error: "Connect Gmail first." });
    expect(await sendAsUser(ids.admin, { to: "not an address", subject: "Hi", text: "Hi" }, deps, db)).toMatchObject({ ok: false });
    expect(sent.length).toBe(before);
  });

  it("emails an invitation only with the link's own token, to the invited address", async () => {
    const created = await as(ids.admin, (tx, ctx) => createInvitation(tx, ctx, { email: "new.person@example.com", displayName: "New Person", roleKey: "property_manager", scope: "organization" }));
    if (!created.ok) throw new Error(created.error.message);
    const built = await as(ids.admin, (tx, ctx) => invitationEmail(tx, ctx, { invitationId: created.invitationId, token: created.token, origin: "https://dwello.example" }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.email.to).toBe("new.person@example.com");
    expect(built.email.subject).toBe("Join Mail Org on Dwellorz");
    expect(built.email.text).toContain(`https://dwello.example/invite/${created.token}`);
    expect(built.email.text).toContain("Mia Müller invited you to Mail Org on Dwellorz as Property Manager.");

    // Another invitation's token, or a made-up one, is refused.
    const other = await as(ids.admin, (tx, ctx) => createInvitation(tx, ctx, { email: "other.person@example.com", roleKey: "auditor", scope: "organization" }));
    if (!other.ok) throw new Error(other.error.message);
    await expect(as(ids.admin, (tx, ctx) => invitationEmail(tx, ctx, { invitationId: created.invitationId, token: other.token, origin: "https://x" }))).rejects.toMatchObject({ status: 404 });
    await expect(as(ids.admin, (tx, ctx) => invitationEmail(tx, ctx, { invitationId: created.invitationId, token: "x".repeat(43), origin: "https://x" }))).rejects.toMatchObject({ status: 404 });
    // Someone who can't invite gets nothing.
    const denied = await as(ids.pm, (tx, ctx) => invitationEmail(tx, ctx, { invitationId: created.invitationId, token: created.token, origin: "https://x" }));
    expect(denied.ok).toBe(false);
  });

  it("drafts contractor email for staff of the property only, and logs what was sent", async () => {
    const draft = await as(ids.admin, (tx, ctx) => workOrderEmailDraft(tx, ctx, ids.workOrder));
    expect(draft).toMatchObject({ to: "office@plumbing.example", toName: "Mail Plumbing" });
    expect(draft!.subject).toMatch(/^WO-\d+: Fix Leak$/u);
    expect(draft!.text).toContain("1 Test St, Testville");
    expect(draft!.text).toContain("Unit 2");
    expect(await as(ids.pm, (tx, ctx) => workOrderEmailDraft(tx, ctx, ids.workOrder))).toBeNull();

    await as(ids.admin, (tx, ctx) => logWorkOrderEmail(tx, ctx, draft!, { subject: draft!.subject, text: "See you Tuesday." }));
    const log = await as(ids.admin, (tx, ctx) => listContactLog(tx, ctx, { target: { kind: "work_order", id: ids.workOrder } }));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ contactName: "Mail Plumbing", channel: "email", direction: "outbound" });
    expect(log[0]!.summary).toContain("See you Tuesday.");
  });

  it("sends the daily email only to the person who turned it on, from and to their own Gmail", async () => {
    const notify = (userId: string, title: string, ago: string, read = false) =>
      db.execute(sql`
        insert into messaging.notifications (organization_id, recipient_user_id, portal, event_type, title, detail, resource_type, resource_id, created_at, read_at)
        values (${ids.org}::uuid, ${userId}::uuid, 'manager', 'work_order.assigned', ${title}, 'Mail Place', 'work_order', ${ids.workOrder}::uuid,
          now() - ${ago}::interval, ${read ? sql`now()` : sql`null`})`);
    const mailDeps = { google: deps, resend: null };
    // The sweep covers every workspace; other test files' people stay out of it.
    await db.execute(sql`update identity.email_settings set daily_email = false`);
    expect(await sendDigest(ids.admin, mailDeps, db)).toBe("skipped");
    expect(await setEmailDigest(ids.admin, true, db, mailDeps)).toBe(true);
    expect(await setEmailDigest(ids.other, true, db, mailDeps)).toBe(false);
    expect(await dailyEmailEnabled(ids.admin, db)).toBe(true);
    expect(await dailyEmailEnabled(ids.other, db)).toBe(false);
    const users = await withSchedulerScope((tx) => tx.execute<{ user_id: string }>(sql`select user_id from automation.email_digest_users()`), db);
    expect(users.rows.map((row) => row.user_id)).toEqual([ids.admin]);

    // Turning it on starts the clock: nothing older is sent.
    await db.execute(sql`update identity.email_settings set daily_email_sent_at = now() - interval '1 hour' where user_id = ${ids.admin}::uuid`);
    await notify(ids.admin, "Too Old", "2 hours");
    await notify(ids.admin, "Already Read", "5 minutes", true);
    await notify(ids.admin, "Work Order Assigned", "5 minutes");
    await notify(ids.pm, "Someone Else's", "5 minutes");
    const before = sent.length;
    expect(await sendDigests(mailDeps, db)).toEqual({ users: 1, sent: 1, failed: 0 });
    expect(sent.length).toBe(before + 1);
    const message = decode(sent.at(-1)!.raw);
    expect(message.to).toBe(`Mia Müller <sender-${ids.admin.slice(0, 6)}@gmail.example>`);
    expect(message.subject).toBe("Dwellorz: 1 New Notification");
    expect(message.text).toContain("Work Order Assigned");
    expect(message.text).toContain(`https://dwello.example/o/`);
    expect(message.text).not.toContain("Too Old");
    expect(message.text).not.toContain("Already Read");
    expect(message.text).not.toContain("Someone Else");

    // Nothing new: nothing sent. Off: skipped.
    expect(await sendDigest(ids.admin, mailDeps, db)).toBe("empty");
    expect(await setEmailDigest(ids.admin, false, db, mailDeps)).toBe(true);
    expect(await sendDigest(ids.admin, mailDeps, db)).toBe("skipped");
    expect(sent.length).toBe(before + 1);
  });

  it("marks the connection when Google removed access", async () => {
    refreshError = new GoogleAccessRevoked();
    const outcome = await sendAsUser(ids.pm, { to: "a@example.com", subject: "Hi", text: "Hi" }, deps, db);
    refreshError = null;
    expect(outcome).toEqual({ ok: false, error: "Google access was removed. Reconnect Google." });
    expect(await googleConnection(ids.pm, db)).toMatchObject({ status: "revoked" });
    expect(await canSendGmail(ids.pm, deps, db)).toBe(false);
  });
});
