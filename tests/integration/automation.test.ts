import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withSchedulerScope, withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { canManageAutomation, canViewAutomation, reminderHistory, ruleSettings, runReminders, saveRuleSettings } from "@/modules/automation/service";
import { AUTOMATION_RULES } from "@/modules/automation/schema";
import { notificationPath } from "@/modules/notifications/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty, pgErrorCode, uniqueSuffix } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("automation reminders", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    | "org"
    | "otherOrg"
    | "admin"
    | "otherAdmin"
    | "pm"
    | "otherPm"
    | "auditor"
    | "landlord"
    | "tenant"
    | "propA"
    | "propB"
    | "unitA1"
    | "contractor"
    | "oldRequest"
    | "newRequest"
    | "requestB"
    | "overdueJob"
    | "quotedJob"
    | "jobB"
    | "quote"
    | "approval"
    | "invoice"
    | "followUp"
    | "visit",
    string
  >;
  const tag = uniqueSuffix().slice(0, 6).toUpperCase();
  let today = "";

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  async function member(name: string, role: string, scope?: { propertyId: string }, organizationId = ids.org) {
    const userId = await createUser(db, name);
    await assignRole(db, organizationId, await addMember(db, organizationId, userId), role, scope);
    return userId;
  }

  async function insert(query: ReturnType<typeof sql>): Promise<string> {
    const result = await db.execute<{ id: string }>(query);
    return result.rows[0]!.id;
  }

  /** Reminders each person got from the sweep, as "title|resource_type|resource_id". */
  async function received(userId: string): Promise<string[]> {
    const result = await db.execute<{ title: string; resource_type: string; resource_id: string; portal: string }>(sql`
      select title, resource_type, resource_id, portal from messaging.notifications
      where organization_id = ${ids.org}::uuid and recipient_user_id = ${userId}::uuid and event_type like 'automation.%'
      order by title collate "C", resource_id`);
    return result.rows.map((row) => `${row.portal}|${row.title}|${row.resource_id}`);
  }

  const run = () => runReminders({ organizationId: ids.org }, db);

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Automation Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Automation Org")).id;
    ids.propA = await createProperty(db, ids.org, "Lima Lane");
    ids.propB = await createProperty(db, ids.org, "Mike Mews");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Automation Admin", "org_admin");
    ids.pm = await member("Automation Manager", "property_manager", { propertyId: ids.propA });
    ids.otherPm = await member("Other Automation Manager", "property_manager", { propertyId: ids.propB });
    ids.auditor = await member("Automation Auditor", "auditor");
    ids.landlord = await member("Automation Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Automation Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await member("Automation Tenant", "tenant");
    const party = await linkParty(db, ids.org, ids.tenant, "Automation Tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: party, memberType: "primary_tenant" });
    ids.otherAdmin = await member("Other Automation Admin", "org_admin", undefined, ids.otherOrg);

    const tz = (await db.execute<{ timezone: string; today: string }>(sql`
      select timezone, (now() at time zone timezone)::date::text as today from identity.organizations where id = ${ids.org}::uuid`)).rows[0]!;
    today = tz.today;
    const day = (offset: number) => sql`${today}::date + ${offset}::int`;

    ids.contractor = await insert(sql`
      insert into contractors.contractors (organization_id, reference, name) values (${ids.org}::uuid, ${`CTR-${tag}`}, 'November Plumbing') returning id`);
    const request = (reference: string, propertyId: string, age: string, occupancyId: string | null) => sql`
      insert into maintenance.requests (organization_id, reference, property_id, unit_id, occupancy_id, source, category, title, description, reported_priority, priority, created_at)
      values (${ids.org}::uuid, ${reference}, ${propertyId}::uuid, ${occupancyId ? ids.unitA1 : null}::uuid, ${occupancyId}::uuid, 'tenant_portal', 'plumbing',
        'Dripping tap', 'It drips.', 'normal', 'normal', now() - ${age}::interval)
      returning id`;
    ids.oldRequest = await insert(request(`MR-${tag}1`, ids.propA, "3 days", occupancy!.id));
    ids.newRequest = await insert(request(`MR-${tag}2`, ids.propA, "1 hour", null));
    ids.requestB = await insert(request(`MR-${tag}3`, ids.propB, "3 days", null));

    const job = (reference: string, propertyId: string, status: string, target: ReturnType<typeof sql>) => sql`
      insert into maintenance.work_orders (organization_id, reference, property_id, category, title, description, priority, status, contractor_id, target_date)
      values (${ids.org}::uuid, ${reference}, ${propertyId}::uuid, 'plumbing', 'Fix the tap', 'Replace the washer.', 'normal', ${status},
        ${status === "assigned" ? ids.contractor : null}::uuid, ${target})
      returning id`;
    ids.overdueJob = await insert(job(`WO-${tag}1`, ids.propA, "assigned", day(-3)));
    ids.quotedJob = await insert(job(`WO-${tag}2`, ids.propA, "awaiting_quote", day(5)));
    ids.jobB = await insert(job(`WO-${tag}3`, ids.propB, "draft", day(-2)));
    await db.execute(sql`
      insert into maintenance.work_order_requests (organization_id, work_order_id, request_id) values (${ids.org}::uuid, ${ids.overdueJob}::uuid, ${ids.oldRequest}::uuid)`);
    ids.visit = await insert(sql`
      insert into maintenance.appointments (organization_id, work_order_id, contractor_id, starts_at, ends_at)
      select ${ids.org}::uuid, ${ids.overdueJob}::uuid, ${ids.contractor}::uuid,
        ((${day(1)}) + time '10:00') at time zone o.timezone, ((${day(1)}) + time '12:00') at time zone o.timezone
      from identity.organizations o where o.id = ${ids.org}::uuid
      returning id`);
    ids.quote = await insert(sql`
      insert into finance.quotes (organization_id, reference, work_order_id, contractor_id, requested_at)
      values (${ids.org}::uuid, ${`QT-${tag}1`}, ${ids.quotedJob}::uuid, ${ids.contractor}::uuid, now() - interval '5 days') returning id`);
    ids.approval = await insert(sql`
      insert into finance.approval_requests (organization_id, reference, work_order_id, amount, currency, requested_at)
      values (${ids.org}::uuid, ${`APR-${tag}1`}, ${ids.quotedJob}::uuid, 500, 'USD', now() - interval '3 days') returning id`);
    ids.invoice = await insert(sql`
      insert into finance.invoices (organization_id, reference, property_id, contractor_id, external_reference, invoice_date, due_on, received_on, currency, subtotal, total, status)
      values (${ids.org}::uuid, ${`INV-${tag}1`}, ${ids.propA}::uuid, ${ids.contractor}::uuid, ${`N-${tag}`}, ${day(-40)}, ${day(-10)}, ${day(-40)}, 'USD', 100, 100, 'verified')
      returning id`);
    ids.followUp = await insert(sql`
      insert into messaging.communication_logs (organization_id, property_id, contact_name, channel, direction, occurred_at, summary, follow_up_on, follow_up_user_id, created_by)
      values (${ids.org}::uuid, ${ids.propA}::uuid, 'Oscar Owens', 'phone', 'inbound', now() - interval '1 day', 'Asked about the tap.', ${day(0)}, ${ids.pm}::uuid, ${ids.admin}::uuid)
      returning id`);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("sends each person only what they may act on, in the right portal", async () => {
    const summary = await run();
    expect(summary.failed).toBe(0);
    expect(summary.members).toBe(6);

    expect(await received(ids.admin)).toEqual(
      [
        `manager|Request Waiting|${ids.oldRequest}`,
        `manager|Request Waiting|${ids.requestB}`,
        `manager|Work Order Overdue|${ids.overdueJob}`,
        `manager|Work Order Overdue|${ids.jobB}`,
        `manager|Quote Overdue|${ids.quotedJob}`,
        `manager|Approval Waiting|${ids.approval}`,
        `manager|Invoice Overdue|${ids.invoice}`,
      ].sort(byTitleThenId),
    );
    expect(await received(ids.pm)).toEqual(
      [
        `manager|Follow Up Due|${ids.followUp}`,
        `manager|Invoice Overdue|${ids.invoice}`,
        `manager|Quote Overdue|${ids.quotedJob}`,
        `manager|Request Waiting|${ids.oldRequest}`,
        `manager|Work Order Overdue|${ids.overdueJob}`,
      ].sort(byTitleThenId),
    );
    expect(await received(ids.otherPm)).toEqual([`manager|Request Waiting|${ids.requestB}`, `manager|Work Order Overdue|${ids.jobB}`].sort(byTitleThenId));
    expect(await received(ids.landlord)).toEqual([`landlord|Approval Waiting|${ids.approval}`]);
    expect(await received(ids.tenant)).toEqual([`tenant|Visit Tomorrow|${ids.oldRequest}`]);
    expect(await received(ids.auditor)).toEqual([]);
    expect(summary.sent).toBe(7 + 5 + 2 + 1 + 1);

    const detail = await db.execute<{ detail: string }>(sql`
      select detail from messaging.notifications where recipient_user_id = ${ids.tenant}::uuid and event_type = 'automation.visit_reminders'`);
    expect(detail.rows[0]!.detail).toMatch(new RegExp(`^MR-${tag}1 · Dripping tap · .+10:00 AM – 12:00 PM$`));
    const actor = await db.execute<{ count: number }>(sql`
      select count(*)::int as count from messaging.notifications where organization_id = ${ids.org}::uuid and event_type like 'automation.%' and actor_user_id is not null`);
    expect(actor.rows[0]!.count).toBe(0);
  });

  it("sends a reminder once, and again only when what it chases changes", async () => {
    expect((await run()).sent).toBe(0);
    await db.execute(sql`update maintenance.work_orders set target_date = ${today}::date - 1 where id = ${ids.overdueJob}::uuid`);
    expect((await run()).sent).toBe(2);
    await db.execute(sql`update maintenance.requests set status = 'reviewing' where id = ${ids.requestB}::uuid`);
    await db.execute(sql`update maintenance.work_orders set target_date = ${today}::date - 1 where id = ${ids.jobB}::uuid`);
    await db.execute(sql`update maintenance.work_orders set status = 'cancelled' where id = ${ids.jobB}::uuid`);
    expect((await run()).sent).toBe(0);
  });

  it("lets administrators turn rules off and change the days", async () => {
    expect(await as(ids.admin, (_tx, context) => Promise.resolve([canViewAutomation(context), canManageAutomation(context)]))).toEqual([true, true]);
    expect(await as(ids.auditor, (_tx, context) => Promise.resolve([canViewAutomation(context), canManageAutomation(context)]))).toEqual([true, false]);
    expect(await as(ids.pm, (_tx, context) => Promise.resolve(canViewAutomation(context)))).toBe(false);
    expect(await as(ids.tenant, (_tx, context) => Promise.resolve(canViewAutomation(context)))).toBe(false);

    const form = (overrides: Record<string, string> = {}) => {
      const values: Record<string, string> = {};
      for (const rule of AUTOMATION_RULES) {
        values[`days_${rule}`] = "1";
        values[`on_${rule}`] = "on";
      }
      return { ...values, ...overrides };
    };
    await expect(as(ids.auditor, (tx, context) => saveRuleSettings(tx, context, form()))).rejects.toMatchObject({ code: "forbidden" });
    await expect(as(ids.admin, (tx, context) => saveRuleSettings(tx, context, form({ days_follow_ups: "61" })))).rejects.toMatchObject({ code: "validation_failed" });

    await as(ids.admin, (tx, context) => saveRuleSettings(tx, context, form({ on_unreviewed_requests: "", days_unreviewed_requests: "0" })));
    const settings = await as(ids.admin, (tx, context) => ruleSettings(tx, context.organization.id));
    expect(settings.find((setting) => setting.rule === "unreviewed_requests")).toEqual({ rule: "unreviewed_requests", enabled: false, days: 0 });
    expect(settings.find((setting) => setting.rule === "overdue_quotes")).toEqual({ rule: "overdue_quotes", enabled: true, days: 1 });

    // Off: the new request isn't chased even with zero days.
    expect((await run()).sent).toBe(0);
    await as(ids.admin, (tx, context) => saveRuleSettings(tx, context, form({ days_unreviewed_requests: "0" })));
    expect((await run()).sent).toBe(2);
    expect(await received(ids.pm)).toContain(`manager|Request Waiting|${ids.newRequest}`);

    const audit = await db.execute<{ count: number }>(sql`
      select count(*)::int as count from audit.audit_logs where organization_id = ${ids.org}::uuid and action = 'automation.rules_updated'`);
    expect(audit.rows[0]!.count).toBe(2);
  });

  it("shows the history to those who may view it", async () => {
    const history = await as(ids.auditor, (tx, context) => reminderHistory(tx, context));
    expect(history.length).toBe(16 + 2 + 2);
    expect(history.map((item) => item.label)).toContain(`WO-${tag}1`);
    expect(history.find((item) => item.rule === "follow_ups")).toMatchObject({ label: "Oscar Owens", recipientName: "Automation Manager" });
    expect(await as(ids.tenant, (tx, context) => reminderHistory(tx, context))).toEqual([]);
    expect(await as(ids.otherAdmin, (tx, context) => reminderHistory(tx, context), ids.otherOrg)).toEqual([]);
  });

  it("keeps organizations apart", async () => {
    const other = await runReminders({ organizationId: ids.otherOrg }, db);
    expect(other).toEqual({ members: 1, generated: 0, sent: 0, failed: 0 });
  });

  it("opens follow-up reminders on the follow-ups list", () => {
    expect(notificationPath("org", { portal: "manager", resourceType: "communication_log", resourceId: ids.followUp })).toBe("/o/org/manager/messages/contacts?view=follow-ups");
  });

  it("gives the scheduler role nothing but the member list", async () => {
    expect(await pgErrorCode(withSchedulerScope((tx) => tx.execute(sql`select id from maintenance.requests limit 1`), db))).toBe("42501");
    expect(await pgErrorCode(withSchedulerScope((tx) => tx.execute(sql`select id from identity.users limit 1`), db))).toBe("42501");
    expect(await pgErrorCode(withSchedulerScope((tx) => tx.execute(sql`insert into automation.reminders (organization_id, rule, resource_id, recipient_user_id, label) values (${ids.org}::uuid, 'follow_ups', ${ids.followUp}::uuid, ${ids.admin}::uuid, 'x')`), db))).toBe("42501");
    expect(await pgErrorCode(as(ids.admin, (tx) => tx.execute(sql`select * from automation.scheduled_members()`)))).toBe("42501");
    const members = await withSchedulerScope((tx) => tx.execute<{ user_id: string }>(sql`select user_id from automation.scheduled_members(${ids.org}::uuid)`), db);
    expect(members.rows.length).toBe(6);
  });
});

function byTitleThenId(a: string, b: string): number {
  const [, titleA, idA] = a.split("|");
  const [, titleB, idB] = b.split("|");
  return titleA! === titleB! ? (idA! < idB! ? -1 : idA! > idB! ? 1 : 0) : titleA! < titleB! ? -1 : 1;
}
