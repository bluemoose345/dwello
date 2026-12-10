import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, withSchedulerScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { CALENDAR_SCOPE, GMAIL_SEND_SCOPE, GoogleAccessRevoked, GoogleError, type CalendarEventBody, type ConnectedAccount } from "@/server/google/api";
import { writeWorkspaceBackup } from "@/server/backup/export";
import { occupancies, occupancyMembers } from "@/modules/portfolio/schema";
import { addContact, createContractor } from "@/modules/contractors/service";
import { createRequest } from "@/modules/maintenance/requests";
import { createWorkOrder } from "@/modules/maintenance/work-orders";
import { appointmentsForWorkOrder, rescheduleAppointment, scheduleAppointment } from "@/modules/maintenance/appointments";
import { cancelInspection, createTemplate, getInspection, scheduleInspection } from "@/modules/inspections/service";
import { createSchedule } from "@/modules/preventive/service";
import { connectGoogle, disconnectGoogle, googleConnection, syncCalendar, syncCalendars, type GoogleDeps } from "@/modules/google/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

/** An in-memory Google: calendars of events, plus what was revoked. */
function fakeGoogle() {
  const state = {
    calendars: new Map<string, Map<string, CalendarEventBody>>(),
    revoked: [] as string[],
    refreshError: null as Error | null,
    count: 0,
  };
  const deps: GoogleDeps = {
    refresh: async (token) => {
      if (state.refreshError) throw state.refreshError;
      return `access:${token}`;
    },
    revoke: async (token) => {
      state.revoked.push(token);
    },
    createCalendar: async () => {
      state.count += 1;
      const id = `calendar-${state.count}`;
      state.calendars.set(id, new Map());
      return id;
    },
    deleteCalendar: async (_token, calendarId) => {
      state.calendars.delete(calendarId);
    },
    putEvent: async (_token, calendarId, eventId, body) => {
      const calendar = state.calendars.get(calendarId);
      if (!calendar) throw new GoogleError(404, "notFound");
      calendar.set(eventId, body);
    },
    deleteEvent: async (_token, calendarId, eventId) => {
      state.calendars.get(calendarId)?.delete(eventId);
    },
    sendMail: async () => "sent",
  };
  return { state, deps };
}

const shift = (days: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const value = new Date(`${today}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

describeDb("google connections and calendar sync", () => {
  let db: Database;
  let pool: Pool;
  const google = fakeGoogle();
  const ids = {} as Record<"org" | "admin" | "pm" | "tenant" | "propA" | "propB" | "unitA1" | "contractor" | "workOrder" | "visit" | "inspection", string>;
  let savedKey: string | undefined;

  async function context(userId: string): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!found) throw new Error("expected access context");
    return found;
  }

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>): Promise<T> {
    const ctx = await context(userId);
    return withScope({ userId, organizationId: ids.org }, (tx) => run(tx, ctx), db);
  }

  const account = (userId: string, scopes = [GMAIL_SEND_SCOPE, CALENDAR_SCOPE]): ConnectedAccount => ({
    refreshToken: `refresh-${userId}`,
    accessToken: `access-${userId}`,
    scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...scopes],
    subject: `google-${userId}`,
    email: `${userId.slice(0, 8)}@gmail.example`,
  });

  async function calendarOf(userId: string) {
    const row = await withScope({ userId }, (tx) => tx.execute<{ calendar_id: string | null }>(sql`select calendar_id from identity.google_connections`), db);
    const calendarId = row.rows[0]?.calendar_id;
    return calendarId ? google.state.calendars.get(calendarId) : undefined;
  }

  const summaries = async (userId: string) => [...((await calendarOf(userId))?.values() ?? [])].map((event) => event.summary).sort();

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  beforeAll(async () => {
    savedKey = process.env.GOOGLE_TOKEN_KEY;
    process.env.GOOGLE_TOKEN_KEY = randomBytes(32).toString("hex");
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Calendar Org")).id;
    await db.execute(sql`update identity.organizations set timezone = 'America/New_York' where id = ${ids.org}::uuid`);
    ids.propA = await createProperty(db, ids.org, "Calendar Place");
    ids.propB = await createProperty(db, ids.org, "Other Place");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Cal Admin", "org_admin");
    ids.pm = await member("Cal Manager", "property_manager", { propertyId: ids.propB });
    ids.tenant = await member("Cal Tenant", "tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: await linkParty(db, ids.org, ids.tenant, "Cal Tenant"), memberType: "primary_tenant" });

    ids.contractor = (await as(ids.admin, (tx, ctx) => createContractor(tx, ctx, { name: "Calendar Plumbing", trades: ["plumbing"] }))).id;
    await as(ids.admin, (tx, ctx) => addContact(tx, ctx, { contractorId: ids.contractor, name: "Pat Pipes", role: "technician" }));
    const request = await as(ids.tenant, (tx, ctx) => createRequest(tx, ctx, { category: "plumbing", title: "Slow Drain", description: "Slow.", priority: "normal", unitId: ids.unitA1 }));
    ids.workOrder = (
      await as(ids.admin, (tx, ctx) =>
        createWorkOrder(tx, ctx, { category: "plumbing", title: "Clear Drain", description: "Snake it.", priority: "normal", propertyId: ids.propA, unitId: ids.unitA1, contractorId: ids.contractor, requestId: request.id }),
      )
    ).id;
    ids.visit = (await as(ids.admin, (tx, ctx) => scheduleAppointment(tx, ctx, { workOrderId: ids.workOrder, date: shift(5), startTime: "09:00", endTime: "11:00" }))).id;
    const templateId = (await as(ids.admin, (tx, ctx) => createTemplate(tx, ctx, { name: "Move In", inspectionType: "move_in", checklist: "Kitchen:\nSink" }))).id;
    ids.inspection = (await as(ids.admin, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `u:${ids.unitA1}`, scheduledOn: shift(10) }))).id;
    await as(ids.admin, (tx, ctx) =>
      createSchedule(tx, ctx, {
        location: `p:${ids.propA}`,
        name: "Furnace Service",
        category: "heating_cooling",
        priority: "normal",
        recurrence: "interval",
        intervalCount: "1",
        intervalUnit: "year",
        seasonMonths: [],
        startsOn: shift(20),
        endsOn: "",
        leadDays: "14",
        contractorId: "",
        estimate: "180",
        autoWorkOrder: false,
        checklist: "",
      }),
    );
  });

  afterAll(async () => {
    process.env.GOOGLE_TOKEN_KEY = savedKey;
    await pool?.end();
  });

  it("stores each person's token encrypted, visible only to them", async () => {
    await connectGoogle(ids.admin, account(ids.admin), google.deps, db);
    const view = await googleConnection(ids.admin, db);
    expect(view).toMatchObject({ status: "active", canSendEmail: true, hasCalendar: true, syncedAt: null });

    const raw = await db.execute<{ refresh_token: Buffer }>(sql`select refresh_token from identity.google_connections where user_id = ${ids.admin}::uuid`);
    expect(raw.rows[0]!.refresh_token.includes(Buffer.from(`refresh-${ids.admin}`))).toBe(false);

    // Nobody else's session sees the row, not even in the same workspace.
    const seen = await withScope({ userId: ids.pm, organizationId: ids.org }, (tx) => tx.execute(sql`select user_id from identity.google_connections`), db);
    expect(seen.rows).toHaveLength(0);
    expect(await googleConnection(ids.pm, db)).toBeNull();
    const audit = await db.execute<{ action: string }>(sql`select action from audit.audit_logs where organization_id = ${ids.org}::uuid and actor_user_id = ${ids.admin}::uuid and action like 'google.%'`);
    expect(audit.rows.map((row) => row.action)).toEqual(["google.connected"]);
  });

  it("fills the calendar with what each person can see", async () => {
    const result = await syncCalendar(ids.admin, google.deps, db);
    expect(result).toMatchObject({ status: "synced", created: 3 });
    expect(await summaries(ids.admin)).toEqual(["Inspection: Move In", "Service: Furnace Service", "Visit: Clear Drain"]);
    const visit = [...(await calendarOf(ids.admin))!.values()].find((event) => event.summary === "Visit: Clear Drain")!;
    expect(visit.start).toMatchObject({ timeZone: "America/New_York" });
    expect(visit.description).toContain("Calendar Plumbing");
    expect(visit.location).toBe("1 Test St, Testville");
    expect(visit.description).toContain("Calendar Place · 1");
    expect(JSON.stringify(visit)).not.toContain("180");

    // A manager of another property sees none of it; the tenant sees their own visit (inspections only once done).
    await connectGoogle(ids.pm, account(ids.pm), google.deps, db);
    await syncCalendar(ids.pm, google.deps, db);
    expect(await summaries(ids.pm)).toEqual([]);
    await connectGoogle(ids.tenant, account(ids.tenant), google.deps, db);
    await syncCalendar(ids.tenant, google.deps, db);
    expect(await summaries(ids.tenant)).toEqual(["Visit: Slow Drain"]);

    // Nothing changed: nothing sent.
    expect(await syncCalendar(ids.admin, google.deps, db)).toMatchObject({ status: "synced", created: 0, updated: 0, deleted: 0 });
  });

  it("moves rescheduled visits and removes cancelled inspections", async () => {
    const [visit] = await as(ids.admin, (tx, ctx) => appointmentsForWorkOrder(tx, ctx, { id: ids.workOrder, propertyId: ids.propA }));
    await as(ids.admin, (tx, ctx) => rescheduleAppointment(tx, ctx, { appointmentId: ids.visit, rowVersion: visit!.rowVersion, date: shift(6), startTime: "13:00", endTime: "15:00" }));
    const inspection = await as(ids.admin, (tx, ctx) => getInspection(tx, ctx, "manager", ids.inspection));
    await as(ids.admin, (tx, ctx) => cancelInspection(tx, ctx, ids.inspection, inspection!.rowVersion));

    // The scheduler finds everyone connected in the workspace and syncs each as themselves.
    const users = await withSchedulerScope((tx) => tx.execute<{ user_id: string }>(sql`select user_id from automation.calendar_sync_users(${ids.org}::uuid)`), db);
    expect(users.rows.map((row) => row.user_id).sort()).toEqual([ids.admin, ids.pm, ids.tenant].sort());
    expect(await syncCalendars({ organizationId: ids.org }, google.deps, db)).toEqual({ users: 3, failed: 0 });

    expect(await summaries(ids.admin)).toEqual(["Service: Furnace Service", "Visit: Clear Drain"]);
    expect(await summaries(ids.tenant)).toEqual(["Visit: Slow Drain"]);
    const moved = [...(await calendarOf(ids.admin))!.values()].find((event) => event.summary === "Visit: Clear Drain")!;
    expect(new Date((moved.start as { dateTime: string }).dateTime).getTime()).toBeGreaterThan(visit!.startsAt.getTime());
  });

  it("makes a new calendar when the person deleted it", async () => {
    const before = await calendarOf(ids.admin);
    const id = [...google.state.calendars.entries()].find(([, calendar]) => calendar === before)![0];
    google.state.calendars.delete(id);
    // Force a change so the sync talks to Google.
    await db.execute(sql`update identity.google_calendar_events set content_hash = 'stale' where user_id = ${ids.admin}::uuid`);
    expect(await syncCalendar(ids.admin, google.deps, db)).toMatchObject({ status: "synced", created: 2 });
    expect(await summaries(ids.admin)).toEqual(["Service: Furnace Service", "Visit: Clear Drain"]);
  });

  it("marks the connection when Google removed access, and stops syncing it", async () => {
    google.state.refreshError = new GoogleAccessRevoked();
    expect(await syncCalendar(ids.pm, google.deps, db)).toMatchObject({ status: "revoked" });
    google.state.refreshError = null;
    expect(await googleConnection(ids.pm, db)).toMatchObject({ status: "revoked", syncError: "Google access was removed." });
    const users = await withSchedulerScope((tx) => tx.execute<{ user_id: string }>(sql`select user_id from automation.calendar_sync_users(null)`), db);
    expect(users.rows.map((row) => row.user_id)).not.toContain(ids.pm);
    // Connecting again restores it.
    await connectGoogle(ids.pm, account(ids.pm), google.deps, db);
    expect(await googleConnection(ids.pm, db)).toMatchObject({ status: "active", syncError: null });
  });

  it("keeps a backup free of anyone's Google connection", async () => {
    const manifest = await writeWorkspaceBackup(await context(ids.admin), () => undefined, db);
    expect(manifest.tables.map((table) => table.name).filter((name) => name.includes("google"))).toEqual([]);
  });

  it("disconnecting deletes the calendar, revokes access and forgets the token", async () => {
    const calendar = await calendarOf(ids.admin);
    expect(calendar).toBeDefined();
    await disconnectGoogle(ids.admin, google.deps, db);
    expect(google.state.revoked).toContain(`refresh-${ids.admin}`);
    expect([...google.state.calendars.values()]).not.toContain(calendar);
    expect(await googleConnection(ids.admin, db)).toBeNull();
    const left = await db.execute(sql`select 1 from identity.google_calendar_events where user_id = ${ids.admin}::uuid`);
    expect(left.rows).toHaveLength(0);
    const audit = await db.execute<{ action: string }>(sql`select action from audit.audit_logs where organization_id = ${ids.org}::uuid and actor_user_id = ${ids.admin}::uuid and action like 'google.%' order by occurred_at`);
    expect(audit.rows.map((row) => row.action)).toEqual(["google.connected", "google.disconnected"]);
  });
});
