import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { propertyOwnerships } from "@/modules/portfolio/schema";
import { createAsset } from "@/modules/assets/service";
import { addInterval } from "@/modules/preventive/recurrence";
import { remindMember } from "@/modules/automation/service";
import {
  canViewPreventive,
  closeOccurrence,
  createOccurrenceWorkOrder,
  createSchedule,
  dueOccurrences,
  generateOccurrences,
  getSchedule,
  listSchedules,
  setScheduleStatus,
  updateSchedule,
} from "@/modules/preventive/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty, pgErrorCode } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describeDb("preventive maintenance", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "tech" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "asset", string>;

  async function context(userId: string): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!found) throw new Error("expected access context");
    return found;
  }

  async function as<T>(userId: string, run: (tx: Transaction, context: AccessContext) => Promise<T>): Promise<T> {
    const ctx = await context(userId);
    return withScope({ userId, organizationId: ids.org }, (tx) => run(tx, ctx), db);
  }

  async function failure(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
    return "no error";
  }

  async function member(name: string, role: string, scope?: { propertyId: string }) {
    const userId = await createUser(db, name);
    await assignRole(db, ids.org, await addMember(db, ids.org, userId), role, scope);
    return userId;
  }

  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const shift = (days: number) => {
    const value = new Date(`${today()}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  };

  const base = () => ({
    location: `p:${ids.propA}`,
    name: "Furnace Service",
    category: "heating_cooling",
    priority: "normal",
    recurrence: "interval",
    intervalCount: "1",
    intervalUnit: "year",
    seasonMonths: [] as string[],
    startsOn: shift(5),
    endsOn: "",
    leadDays: "14",
    contractorId: "",
    estimate: "180",
    autoWorkOrder: false,
    checklist: "Replace filter\nCheck burners",
  });

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Preventive Org")).id;
    await db.execute(sql`update identity.organizations set timezone = 'America/New_York' where id = ${ids.org}::uuid`);
    ids.propA = await createProperty(db, ids.org, "Alpha Place");
    ids.propB = await createProperty(db, ids.org, "Bravo Place");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Plan Admin", "org_admin");
    ids.pm = await member("Plan Manager", "property_manager", { propertyId: ids.propA });
    ids.tech = await member("Plan Tech", "technician");
    ids.landlord = await member("Plan Landlord", "landlord");
    ids.tenant = await member("Plan Tenant", "tenant");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Plan Landlord"), startsOn: "2020-01-01" });
    ids.asset = (await as(ids.admin, (tx, ctx) => createAsset(tx, ctx, { location: `u:${ids.unitA1}`, category: "hvac", name: "Furnace", condition: "good", status: "in_service" }))).id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("limits who sees and changes schedules", async () => {
    expect(canViewPreventive(await context(ids.tech), "manager")).toBe(true);
    expect(canViewPreventive(await context(ids.landlord), "landlord")).toBe(true);
    expect(canViewPreventive(await context(ids.tenant), "manager")).toBe(false);
    expect(await failure(as(ids.tech, (tx, ctx) => createSchedule(tx, ctx, base())))).toBe("forbidden");
    expect(await failure(as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), location: `p:${ids.propB}` })))).toBe("validation_failed");
    expect(await failure(as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), recurrence: "seasonal" })))).toBe("validation_failed");
    expect(await failure(as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), estimate: "lots" })))).toBe("validation_failed");
  });

  it("creates each due date once, with a work order when asked", async () => {
    const plain = await as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), location: `u:${ids.unitA1}`, assetId: ids.asset }));
    const auto = await as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), name: "Gutter Cleaning", category: "exterior", autoWorkOrder: true, startsOn: shift(-2) }));
    const later = await as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), name: "Roof Check", category: "roofing", startsOn: shift(60) }));

    expect(await as(ids.pm, (tx, ctx) => generateOccurrences(tx, ctx))).toBe(2);
    expect(await as(ids.pm, (tx, ctx) => generateOccurrences(tx, ctx))).toBe(0);
    expect(await as(ids.admin, (tx, ctx) => generateOccurrences(tx, ctx))).toBe(0);

    const due = await as(ids.pm, (tx, ctx) => dueOccurrences(tx, ctx, "manager"));
    expect(due.map((item) => item.name)).toEqual(["Gutter Cleaning", "Furnace Service"]);
    const gutters = due[0]!;
    expect(gutters.state).toBe("in_progress");
    expect(gutters.workOrder?.status).toBe("draft");
    const job = (await db.execute<{ title: string; description: string; target_date: string }>(sql`
      select title, description, target_date::text as target_date from maintenance.work_orders where id = ${gutters.workOrder!.id}::uuid`)).rows[0]!;
    expect(job).toEqual({ title: "Gutter Cleaning", description: "Replace filter\nCheck burners", target_date: shift(-2) });

    // The furnace one is created by hand; the asset is linked to its work order.
    const furnace = due[1]!;
    expect(furnace.state).toBe("open");
    const created = await as(ids.pm, (tx, ctx) => createOccurrenceWorkOrder(tx, ctx, furnace.id));
    expect(await failure(as(ids.pm, (tx, ctx) => createOccurrenceWorkOrder(tx, ctx, furnace.id)))).toBe("conflict");
    const linked = await db.execute(sql`select 1 from assets.work_order_assets where work_order_id = ${created.id}::uuid and asset_id = ${ids.asset}::uuid`);
    expect(linked.rows).toHaveLength(1);

    const list = await as(ids.pm, (tx, ctx) => listSchedules(tx, ctx, "manager"));
    expect(list.find((item) => item.id === later.id)?.nextDueOn).toBe(shift(60));
    expect(list.find((item) => item.id === plain.id)?.nextDueOn).toBe(shift(5));
    const asset = await as(ids.pm, (tx, ctx) => listSchedules(tx, ctx, "manager", { assetId: ids.asset }));
    expect(asset.map((item) => item.id)).toEqual([plain.id]);

    // Completing the work order completes the occurrence; the next one is a year on.
    await db.execute(sql`update maintenance.work_orders set status = 'closed', completed_at = now() where id = ${created.id}::uuid`);
    const detail = await as(ids.pm, (tx, ctx) => getSchedule(tx, ctx, "manager", plain.id));
    expect(detail!.occurrences[0]!.state).toBe("done");
    expect(detail!.nextDueOn).toBe(addInterval(shift(5), 1, "year", Number(shift(5).slice(8))));
    expect((await as(ids.pm, (tx, ctx) => dueOccurrences(tx, ctx, "manager"))).map((item) => item.name)).toEqual(["Gutter Cleaning"]);
    expect(auto.id).toBeTruthy();
  });

  it("marks done, skips, pauses and ends", async () => {
    const schedule = await as(ids.pm, (tx, ctx) =>
      createSchedule(tx, ctx, { ...base(), name: "Smoke Alarms", category: "fire_safety", recurrence: "after_completion", intervalCount: "6", intervalUnit: "month", startsOn: shift(0) }),
    );
    await as(ids.pm, (tx, ctx) => generateOccurrences(tx, ctx));
    let detail = await as(ids.pm, (tx, ctx) => getSchedule(tx, ctx, "manager", schedule.id));
    const first = detail!.occurrences[0]!;
    expect(await failure(as(ids.tech, (tx, ctx) => closeOccurrence(tx, ctx, { occurrenceId: first.id, action: "done" })))).toBe("forbidden");
    await as(ids.pm, (tx, ctx) => closeOccurrence(tx, ctx, { occurrenceId: first.id, action: "done", note: "All twelve tested." }));
    detail = await as(ids.pm, (tx, ctx) => getSchedule(tx, ctx, "manager", schedule.id));
    expect(detail!.occurrences[0]).toMatchObject({ state: "done", closedOn: shift(0), note: "All twelve tested." });
    expect(detail!.nextDueOn).toBe(addInterval(shift(0), 6, "month"));

    await as(ids.pm, (tx, ctx) => setScheduleStatus(tx, ctx, schedule.id, "pause", detail!.rowVersion));
    expect(await failure(as(ids.pm, (tx, ctx) => setScheduleStatus(tx, ctx, schedule.id, "pause", detail!.rowVersion)))).toBe("version_conflict");
    detail = await as(ids.pm, (tx, ctx) => getSchedule(tx, ctx, "manager", schedule.id));
    expect(detail).toMatchObject({ status: "paused", nextDueOn: null });
    await as(ids.pm, (tx, ctx) => setScheduleStatus(tx, ctx, schedule.id, "resume", detail!.rowVersion));
    detail = await as(ids.pm, (tx, ctx) => getSchedule(tx, ctx, "manager", schedule.id));
    await as(ids.pm, (tx, ctx) => updateSchedule(tx, ctx, schedule.id, { ...base(), name: "Smoke Alarm Test", category: "fire_safety", startsOn: shift(0) }, detail!.rowVersion));
    detail = await as(ids.pm, (tx, ctx) => getSchedule(tx, ctx, "manager", schedule.id));
    expect(detail).toMatchObject({ name: "Smoke Alarm Test", recurrence: { recurrence: "interval", intervalUnit: "year" } });
    await as(ids.pm, (tx, ctx) => setScheduleStatus(tx, ctx, schedule.id, "end", detail!.rowVersion));
    expect((await as(ids.pm, (tx, ctx) => listSchedules(tx, ctx, "manager"))).some((item) => item.id === schedule.id)).toBe(false);
    expect((await as(ids.pm, (tx, ctx) => listSchedules(tx, ctx, "manager", { view: "all" }))).some((item) => item.id === schedule.id)).toBe(true);
  });

  it("shows owners their properties read-only and reminds managers", async () => {
    const owner = await as(ids.landlord, (tx, ctx) => listSchedules(tx, ctx, "landlord"));
    expect(owner.length).toBeGreaterThan(0);
    expect(owner.every((item) => item.propertyId === ids.propA)).toBe(true);
    const ownerDue = await as(ids.landlord, (tx, ctx) => dueOccurrences(tx, ctx, "landlord"));
    expect(ownerDue.every((item) => !item.canManage && item.workOrder === null)).toBe(true);
    const detail = await as(ids.landlord, (tx, ctx) => getSchedule(tx, ctx, "landlord", owner[0]!.id));
    expect(detail?.canManage).toBe(false);
    expect(await as(ids.tenant, (tx, ctx) => listSchedules(tx, ctx, "landlord"))).toEqual([]);

    // A due date with no work order reminds whoever manages the property, once.
    const schedule = await as(ids.pm, (tx, ctx) => createSchedule(tx, ctx, { ...base(), name: "Dryer Vent", category: "appliances", startsOn: shift(3) }));
    await as(ids.pm, (tx, ctx) => generateOccurrences(tx, ctx));
    expect(await as(ids.pm, (tx, ctx) => remindMember(tx, ctx))).toBeGreaterThanOrEqual(1);
    expect(await as(ids.pm, (tx, ctx) => remindMember(tx, ctx))).toBe(0);
    const notice = await db.execute<{ title: string; resource_id: string }>(sql`
      select title, resource_id from messaging.notifications where recipient_user_id = ${ids.pm}::uuid and event_type = 'automation.service_due' and resource_id = ${schedule.id}::uuid`);
    expect(notice.rows).toEqual([{ title: "Service Due", resource_id: schedule.id }]);
  });

  it("keeps the runtime role from deleting", async () => {
    const code = await pgErrorCode(withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(sql`delete from preventive.service_occurrences`), db));
    expect(code).toBe("42501");
  });
});
