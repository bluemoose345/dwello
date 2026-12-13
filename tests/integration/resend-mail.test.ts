import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withSchedulerScope } from "@/server/db/scope";
import { resendConfig } from "@/server/email/resend";
import { canSendEmail, emailRoute, sendEmail, sendTestEmail, type EmailDeps } from "@/modules/email/outgoing";
import { dailyEmailEnabled, sendDigest, setEmailDigest } from "@/modules/google/digest";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createTestDatabase, createUser } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

type Sent = { url: string; headers: Record<string, string>; body: { from: string; to: string[]; reply_to?: string; subject: string; text: string } };

describeDb("email through Resend for people without Google", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin", string>;
  const sent: Sent[] = [];
  let status = 200;
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(status === 200 ? { id: "email_1" } : { message: "nope" }), { status });
  }) as typeof fetch;
  const deps: EmailDeps = { google: null, resend: { apiKey: "re_test_key", from: "mail@dwello.example" }, fetch: fakeFetch };
  const off: EmailDeps = { google: null, resend: null };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Resend Org")).id;
    ids.admin = await createUser(db, "Rae Resend");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
  });

  afterEach(() => {
    status = 200;
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("is off until a key and a sending address are set", () => {
    const saved = { key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM };
    try {
      delete process.env.RESEND_API_KEY;
      process.env.EMAIL_FROM = "mail@dwello.example";
      expect(resendConfig()).toBeNull();
      process.env.RESEND_API_KEY = "re_x";
      process.env.EMAIL_FROM = "not an address";
      expect(resendConfig()).toBeNull();
      process.env.EMAIL_FROM = " Mail@Dwello.Example ";
      expect(resendConfig()).toEqual({ apiKey: "re_x", from: "mail@dwello.example" });
    } finally {
      if (saved.key === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = saved.key;
      if (saved.from === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = saved.from;
    }
  });

  it("sends as 'Name via Dwellorz' with replies to the person, only to the given address", async () => {
    expect(await canSendEmail(ids.admin, off, db)).toBe(false);
    expect(await sendEmail(ids.admin, { to: "x@example.com", subject: "Hi", text: "Hi" }, off, db)).toEqual({ ok: false, error: "Email isn't set up." });
    expect(await emailRoute(ids.admin, deps, db)).toBe("dwello");

    const outcome = await sendEmail(ids.admin, { to: "pat@plumbing.example", toName: "Pat \"Pipes\" Lee", subject: "WO-000001:\r\nBcc: evil@example.com", text: "See you Tuesday." }, deps, db);
    expect(outcome).toEqual({ ok: true });
    const message = sent.at(-1)!;
    expect(message.url).toBe("https://api.resend.com/emails");
    expect(message.headers.Authorization).toBe("Bearer re_test_key");
    expect(message.body.from).toBe("Rae Resend via Dwellorz <mail@dwello.example>");
    expect(message.body.to).toEqual(["Pat Pipes Lee <pat@plumbing.example>"]);
    expect(message.body.reply_to).toMatch(/^rae\.resend\..+@example\.test$/u);
    expect(message.body.subject).toBe("WO-000001: Bcc: evil@example.com");
    expect(message.body.text).toBe("See you Tuesday.");

    expect(await sendEmail(ids.admin, { to: "not-an-address", subject: "Hi", text: "Hi" }, deps, db)).toEqual({ ok: false, error: "Email address isn't valid." });
    status = 500;
    expect(await sendEmail(ids.admin, { to: "pat@plumbing.example", subject: "Hi", text: "Hi" }, deps, db)).toEqual({ ok: false, error: "Email not sent. Try again." });
  });

  it("sends the daily email to the person's own sign-in address", async () => {
    expect(await setEmailDigest(ids.admin, true, db, off)).toBe(false);
    expect(await setEmailDigest(ids.admin, true, db, deps)).toBe(true);
    expect(await dailyEmailEnabled(ids.admin, db)).toBe(true);
    const users = await withSchedulerScope((tx) => tx.execute<{ user_id: string }>(sql`select user_id from automation.email_digest_users()`), db);
    expect(users.rows.map((row) => row.user_id)).toContain(ids.admin);

    await db.execute(sql`update identity.email_settings set daily_email_sent_at = now() - interval '1 hour' where user_id = ${ids.admin}::uuid`);
    await db.execute(sql`
      insert into messaging.notifications (organization_id, recipient_user_id, portal, event_type, title, resource_type, resource_id)
      values (${ids.org}::uuid, ${ids.admin}::uuid, 'manager', 'test', 'Quote Received', 'work_order', gen_random_uuid())`);
    const before = sent.length;
    expect(await sendDigest(ids.admin, deps, db)).toBe("sent");
    expect(sent.length).toBe(before + 1);
    const message = sent.at(-1)!;
    expect(message.body.to[0]).toBe(`Rae Resend <${message.body.reply_to}>`);
    expect(message.body.subject).toBe("Dwellorz: 1 New Notification");
    expect(message.body.text).toContain("Quote Received");
    expect(await sendDigest(ids.admin, deps, db)).toBe("empty");
    // Without any way to send, nothing goes out.
    expect(await sendDigest(ids.admin, off, db)).toBe("skipped");
    expect(await setEmailDigest(ids.admin, false, db, off)).toBe(true);
    expect(await dailyEmailEnabled(ids.admin, db)).toBe(false);
  });

  it("sends a test email only to the person's own address, once every few minutes", async () => {
    const other = await createUser(db, "Other Person");
    await assignRole(db, ids.org, await addMember(db, ids.org, other), "org_admin");
    expect(await sendTestEmail(ids.admin, ids.org, off, db)).toEqual({ ok: false, error: "Email isn't set up." });

    // A failed send doesn't use up the person's test.
    status = 500;
    expect(await sendTestEmail(ids.admin, ids.org, deps, db)).toEqual({ ok: false, error: "Email not sent. Try again." });
    status = 200;

    const before = sent.length;
    expect(await sendTestEmail(ids.admin, ids.org, deps, db)).toEqual({ ok: true });
    expect(sent.length).toBe(before + 1);
    const message = sent.at(-1)!;
    expect(message.body.to).toEqual([`Rae Resend <${message.body.reply_to}>`]);
    expect(message.body.subject).toBe("Dwellorz Test");

    expect(await sendTestEmail(ids.admin, ids.org, deps, db)).toEqual({ ok: false, error: "Wait a few minutes, then try again." });
    expect(sent.length).toBe(before + 1);
    // Someone else's limit is their own.
    expect(await sendTestEmail(other, ids.org, deps, db)).toEqual({ ok: true });
    expect(sent.at(-1)!.body.to[0]).toContain("Other Person");

    const logged = await db.execute<{ outcome: string }>(sql`
      select outcome from audit.audit_logs where organization_id = ${ids.org}::uuid and actor_user_id = ${ids.admin}::uuid and action = 'email.test_sent' order by occurred_at`);
    expect(logged.rows.map((row) => row.outcome)).toEqual(["failure", "success"]);
  });
});
