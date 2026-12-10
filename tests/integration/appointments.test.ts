import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { auditLogs } from "@/server/audit/schema";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import { appointments } from "@/modules/maintenance/schema";
import { allDayDate, formatWindow } from "@/components/maintenance/format";
import { createContractor, addContact, updateContractor, getContractor } from "@/modules/contractors/service";
import { createRequest, getRequest } from "@/modules/maintenance/requests";
import { assignContractor, changeWorkOrderStatus, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import {
  OverlapError,
  appointmentsForRequest,
  appointmentsForWorkOrder,
  myUpcomingVisits,
  rescheduleAppointment,
  respondToAppointment,
  scheduleAppointment,
  setAppointmentOutcome,
  upcomingAppointments,
} from "@/modules/maintenance/appointments";
import {
  TEST_DATABASE_URL,
  addMember,
  assignRole,
  createOrganization,
  createProperty,
  createTestDatabase,
  createUnit,
  createUser,
  linkParty,
} from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

/** A date a few days ahead, safe in any organization time zone. */
function day(offset: number): string {
  const date = new Date(Date.now() + offset * 86_400_000);
  return date.toISOString().slice(0, 10);
}

describeDb("appointments", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<
    "org" | "admin" | "pm" | "assistant" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "acme" | "acmeContact" | "banned" | "other" | "otherOrg" | "otherAdmin",
    string
  >;

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>, organizationId = ids.org) {
    const context = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
    if (!context) throw new Error("expected access context");
    return withScope({ userId, organizationId }, (tx) => fn(tx, context), db);
  }

  const base = { category: "plumbing", title: "Fix Leak", description: "Replace trap.", priority: "normal" };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Visit Org")).id;
    ids.otherOrg = (await createOrganization(db, "Other Visit Org")).id;
    ids.propA = await createProperty(db, ids.org, "Delta Row");
    ids.propB = await createProperty(db, ids.org, "Echo House");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");

    ids.admin = await createUser(db, "WO Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.pm = await createUser(db, "WO Manager");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.pm), "property_manager", { propertyId: ids.propB });
    ids.assistant = await createUser(db, "WO Assistant");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.assistant), "admin_assistant");
    ids.landlord = await createUser(db, "WO Landlord");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.landlord), "landlord");
    const owner = await linkParty(db, ids.org, ids.landlord, "WO Landlord");
    await db.insert(propertyOwnerships).values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: owner, startsOn: "2020-01-01" });
    ids.tenant = await createUser(db, "WO Tenant");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.tenant), "tenant");
    const tenantParty = await linkParty(db, ids.org, ids.tenant, "WO Tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: tenantParty, memberType: "primary_tenant" });
    ids.otherAdmin = await createUser(db, "Other WO Admin");
    await assignRole(db, ids.otherOrg, await addMember(db, ids.otherOrg, ids.otherAdmin), "org_admin");

    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Delta Plumbing", trades: ["plumbing"], phone: "216-555-0110" }))).id;
    ids.acmeContact = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.acme, name: "Pat Plumber", role: "technician", phone: "216-555-0111" }))).id;
    ids.banned = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Never Again Co" }))).id;
    ids.other = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Golf Drains", trades: ["plumbing"] }))).id;
    const banned = (await as(ids.admin, (tx, context) => getContractor(tx, context, ids.banned)))!;
    await as(ids.admin, (tx, context) => updateContractor(tx, context, ids.banned, { name: "Never Again Co", status: "do_not_use" }, banned.rowVersion));
  });

  afterAll(async () => {
    await pool?.end();
  });

  async function assignedWorkOrder(propertyId = ids.propA, requestId?: string) {
    const { id } = await as(ids.admin, (tx, context) =>
      createWorkOrder(tx, context, { ...base, propertyId, unitId: propertyId === ids.propA ? ids.unitA1 : undefined, contractorId: ids.acme, requestId }),
    );
    return id;
  }
  const status = async (workOrderId: string) => (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrderId)))!.status;
  const visits = (workOrderId: string, propertyId = ids.propA) => as(ids.admin, (tx, context) => appointmentsForWorkOrder(tx, context, { id: workOrderId, propertyId }));

  it("books a visit, moves the job to Scheduled and shows the tenant the window", async () => {
    const request = await as(ids.tenant, (tx, context) => createRequest(tx, context, { category: "plumbing", title: "Slow Drain", description: "Slow.", priority: "normal", unitId: ids.unitA1 }));
    const workOrderId = await assignedWorkOrder(ids.propA, request.id);
    const { id } = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(5), startTime: "09:00", endTime: "12:00" }));
    expect(await status(workOrderId)).toBe("scheduled");
    const [visit] = await visits(workOrderId);
    expect(visit).toMatchObject({ id, status: "scheduled", tenantResponse: "pending", contractorName: "Delta Plumbing", localDate: day(5), localStart: "09:00", localEnd: "12:00" });
    expect(visit!.endsAt.getTime() - visit!.startsAt.getTime()).toBe(3 * 3_600_000);

    const tenantView = await as(ids.tenant, (tx, context) => appointmentsForRequest(tx, context, request.id));
    expect(tenantView).toEqual([expect.objectContaining({ id, contractorName: "Delta Plumbing", canRespond: true })]);
    const ownerView = await as(ids.landlord, (tx, context) => appointmentsForRequest(tx, context, request.id));
    expect(ownerView).toEqual([expect.objectContaining({ id, canRespond: false })]);
    const home = await as(ids.tenant, (tx, context) => myUpcomingVisits(tx, context));
    expect(home.map((item) => item.id)).toContain(id);
    expect(home.find((item) => item.id === id)?.requestTitle).toBe("Slow Drain");

    const tracked = (await as(ids.tenant, (tx, context) => getRequest(tx, context, request.id)))!;
    expect(tracked.status).toBe("in_progress");
  });

  it("checks the window and the work order", async () => {
    const workOrderId = await assignedWorkOrder();
    await expect(
      as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(5), startTime: "12:00", endTime: "09:00" })),
    ).rejects.toMatchObject({ code: "validation_failed", message: "End must be after start." });
    await expect(
      as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(5), startTime: "09:00", endTime: "" })),
    ).rejects.toMatchObject({ code: "validation_failed", message: "Enter an end time." });
    await expect(
      as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: "next tuesday", startTime: "09:00", endTime: "10:00" })),
    ).rejects.toMatchObject({ code: "validation_failed", message: "Enter a date." });
    const draft = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...base, propertyId: ids.propA }));
    await expect(
      as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: draft.id, date: day(5), startTime: "09:00", endTime: "10:00" })),
    ).rejects.toMatchObject({ code: "conflict", message: "Assign a contractor first." });
    await expect(
      as(ids.assistant, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(5), startTime: "09:00", endTime: "10:00" })),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      as(ids.otherAdmin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(5), startTime: "09:00", endTime: "10:00" }), ids.otherOrg),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("records past visits and visits without times, which run all day", async () => {
    const workOrderId = await assignedWorkOrder();
    const past = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(-30), startTime: "08:00", endTime: "16:00", allowOverlap: true }));
    const allDay = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(-29), startTime: "", endTime: "", allowOverlap: true }));
    const list = await visits(workOrderId);
    const timed = list.find((visit) => visit.id === past.id)!;
    expect([timed.localDate, timed.localStart, timed.localEnd]).toEqual([day(-30), "08:00", "16:00"]);
    const whole = list.find((visit) => visit.id === allDay.id)!;
    expect([whole.localDate, whole.localStart, whole.localEnd]).toEqual([day(-29), "", ""]);
    const timezone = await as(ids.admin, async (_tx, context) => context.organization.timezone);
    expect(allDayDate(whole.startsAt, whole.endsAt, timezone)).toBe(day(-29));
    expect(formatWindow(whole.startsAt, whole.endsAt, timezone)).toMatch(/· All Day$/);
    expect(allDayDate(timed.startsAt, timed.endsAt, timezone)).toBeNull();
  });

  it("warns about double booking unless told to book anyway", async () => {
    const first = await assignedWorkOrder();
    const second = await assignedWorkOrder();
    await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: first, date: day(9), startTime: "13:00", endTime: "15:00" }));
    await expect(
      as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: second, date: day(9), startTime: "14:00", endTime: "16:00" })),
    ).rejects.toBeInstanceOf(OverlapError);
    // Back to back is fine.
    await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: second, date: day(9), startTime: "15:00", endTime: "16:00" }));
    const { id } = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: second, date: day(9), startTime: "14:00", endTime: "16:00", allowOverlap: true }));
    const logged = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, "appointment.scheduled")));
    expect(logged[0]?.details).toMatchObject({ overlapAllowed: true });
  });

  it("lets the tenant confirm or ask for another time, and a reschedule asks again", async () => {
    const request = await as(ids.tenant, (tx, context) => createRequest(tx, context, { category: "electrical", title: "Dead Outlet", description: "No power.", priority: "normal", unitId: ids.unitA1 }));
    const workOrderId = await assignedWorkOrder(ids.propA, request.id);
    const { id } = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(6), startTime: "08:00", endTime: "10:00" }));

    await as(ids.tenant, (tx, context) => respondToAppointment(tx, context, { requestId: request.id, appointmentId: id, response: "confirmed" }));
    expect((await visits(workOrderId))[0]?.tenantResponse).toBe("confirmed");
    await as(ids.tenant, (tx, context) => respondToAppointment(tx, context, { requestId: request.id, appointmentId: id, response: "reschedule_requested", note: "Afternoons only" }));
    let [visit] = await visits(workOrderId);
    expect(visit).toMatchObject({ tenantResponse: "reschedule_requested", tenantNote: "Afternoons only" });

    await as(ids.admin, (tx, context) => rescheduleAppointment(tx, context, { appointmentId: id, rowVersion: visit!.rowVersion, date: day(7), startTime: "13:00", endTime: "15:00" }));
    [visit] = await visits(workOrderId);
    expect(visit).toMatchObject({ tenantResponse: "pending", tenantNote: null, localDate: day(7), localStart: "13:00" });
    await expect(
      as(ids.admin, (tx, context) => rescheduleAppointment(tx, context, { appointmentId: id, rowVersion: visit!.rowVersion - 1, date: day(7), startTime: "13:00", endTime: "15:00" })),
    ).rejects.toMatchObject({ code: "version_conflict" });
  });

  it("refuses replies from anyone but the tenant of the linked request", async () => {
    const request = await as(ids.tenant, (tx, context) => createRequest(tx, context, { category: "other", title: "Loose Rail", description: "Wobbles.", priority: "low", unitId: ids.unitA1 }));
    const unrelated = await as(ids.tenant, (tx, context) => createRequest(tx, context, { category: "other", title: "Other Thing", description: "x", priority: "low", unitId: ids.unitA1 }));
    const workOrderId = await assignedWorkOrder(ids.propA, request.id);
    const { id } = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(8), startTime: "08:00", endTime: "09:00" }));
    await expect(
      as(ids.landlord, (tx, context) => respondToAppointment(tx, context, { requestId: request.id, appointmentId: id, response: "confirmed" })),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      as(ids.tenant, (tx, context) => respondToAppointment(tx, context, { requestId: unrelated.id, appointmentId: id, response: "confirmed" })),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      as(ids.otherAdmin, (tx, context) => respondToAppointment(tx, context, { requestId: request.id, appointmentId: id, response: "confirmed" }), ids.otherOrg),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await as(ids.tenant, (tx, context) => appointmentsForRequest(tx, context, unrelated.id))).toEqual([]);
    expect(await as(ids.assistant, (tx, context) => appointmentsForRequest(tx, context, request.id))).toEqual([]);
  });

  it("cancelling the last visit returns the job to Assigned; a finished visit starts the work", async () => {
    const workOrderId = await assignedWorkOrder();
    const one = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(10), startTime: "08:00", endTime: "09:00" }));
    const two = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(11), startTime: "08:00", endTime: "09:00" }));
    const version = async (id: string) => (await visits(workOrderId)).find((visit) => visit.id === id)!.rowVersion;
    await as(ids.admin, async (tx, context) => setAppointmentOutcome(tx, context, { appointmentId: one.id, outcome: "cancelled", rowVersion: await version(one.id) }));
    expect(await status(workOrderId)).toBe("scheduled");
    await as(ids.admin, async (tx, context) => setAppointmentOutcome(tx, context, { appointmentId: two.id, outcome: "missed", rowVersion: await version(two.id) }));
    expect(await status(workOrderId)).toBe("assigned");
    await expect(
      as(ids.admin, async (tx, context) => setAppointmentOutcome(tx, context, { appointmentId: two.id, outcome: "completed", rowVersion: await version(two.id) })),
    ).rejects.toMatchObject({ code: "conflict", message: "This visit is already closed." });

    const three = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(12), startTime: "08:00", endTime: "09:00" }));
    expect(await status(workOrderId)).toBe("scheduled");
    await as(ids.admin, async (tx, context) => setAppointmentOutcome(tx, context, { appointmentId: three.id, outcome: "completed", rowVersion: await version(three.id) }));
    expect(await status(workOrderId)).toBe("in_progress");
  });

  it("cancelling the job or changing contractor cancels open visits", async () => {
    const workOrderId = await assignedWorkOrder();
    await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(13), startTime: "08:00", endTime: "09:00" }));
    let detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrderId)))!;
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId, contractorId: ids.other, rowVersion: detail.rowVersion }));
    detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrderId)))!;
    expect(detail.status).toBe("assigned");
    expect((await visits(workOrderId)).map((visit) => visit.status)).toEqual(["cancelled"]);

    await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId, date: day(14), startTime: "08:00", endTime: "09:00" }));
    detail = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, workOrderId)))!;
    await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId, status: "cancelled", rowVersion: detail.rowVersion }));
    const rows = await db.select().from(appointments).where(eq(appointments.workOrderId, workOrderId));
    expect(rows.every((row) => row.status === "cancelled")).toBe(true);
  });

  it("shows the agenda only for properties in scope", async () => {
    const onA = await assignedWorkOrder(ids.propA);
    const onB = await assignedWorkOrder(ids.propB);
    const a = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: onA, date: day(20), startTime: "08:00", endTime: "09:00", allowOverlap: true }));
    const b = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: onB, date: day(20), startTime: "10:00", endTime: "11:00", allowOverlap: true }));
    const adminAgenda = (await as(ids.admin, (tx, context) => upcomingAppointments(tx, context))).map((item) => item.id);
    expect(adminAgenda).toEqual(expect.arrayContaining([a.id, b.id]));
    const pmAgenda = (await as(ids.pm, (tx, context) => upcomingAppointments(tx, context))).map((item) => item.id);
    expect(pmAgenda).toContain(b.id);
    expect(pmAgenda).not.toContain(a.id);
    expect(await as(ids.tenant, (tx, context) => upcomingAppointments(tx, context))).toEqual([]);
    expect(await as(ids.landlord, (tx, context) => upcomingAppointments(tx, context))).toEqual([]);
  });
});
