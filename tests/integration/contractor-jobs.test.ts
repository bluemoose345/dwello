import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { addContact, createContractor } from "@/modules/contractors/service";
import { createInvitation } from "@/modules/identity/invitations";
import { redeemInvitation } from "@/modules/identity/invitation-acceptance";
import { hashInvitationToken } from "@/modules/identity/invitation-tokens";
import { assignContractor, changeWorkOrderStatus, createWorkOrder, getWorkOrder } from "@/modules/maintenance/work-orders";
import { appointmentsForWorkOrder, rescheduleAppointment, rescheduleRequestCount, scheduleAppointment } from "@/modules/maintenance/appointments";
import { completeJob, getJob, replyToVisit, startJob } from "@/modules/maintenance/jobs";
import { listNotifications, notificationPath } from "@/modules/notifications/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUser, uniqueSuffix } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

describeDb("contractor jobs (visit replies, start and finish, notices both ways)", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "coordinator" | "prop" | "acme" | "rival" | "pat" | "rae", string>;

  async function contextFor(userId: string): Promise<AccessContext> {
    const context = await withScope({ userId, organizationId: ids.org }, (tx) => loadAccessContext(tx, userId, ids.org), db);
    if (!context) throw new Error("expected access context");
    return context;
  }

  async function as<T>(userId: string, fn: (tx: Parameters<Parameters<typeof withScope>[1]>[0], context: AccessContext) => Promise<T>) {
    const context = await contextFor(userId);
    return withScope({ userId, organizationId: ids.org }, (tx) => fn(tx, context), db);
  }

  async function contractorLogin(contactId: string) {
    const address = `tech.${uniqueSuffix()}@example.test`;
    const result = await as(ids.admin, (tx, context) => createInvitation(tx, context, { email: address, roleKey: "contractor", scope: "organization", contactId }));
    if (!result.ok) throw result.error;
    return (await redeemInvitation(hashInvitationToken(result.token)!, { provider: "test", subject: randomUUID(), email: address }, null, db)).userId;
  }

  const titles = async (userId: string) => (await as(userId, (tx, context) => listNotifications(tx, context))).map((notice) => notice.title);
  const job = { category: "plumbing", title: "Fix Leak", description: "Replace the trap.", priority: "normal" };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Contractor Jobs Org")).id;
    ids.prop = await createProperty(db, ids.org, "Daisy Duplex");
    ids.admin = await createUser(db, "Jobs Admin");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.admin), "org_admin");
    ids.coordinator = await createUser(db, "Jobs Coordinator");
    await assignRole(db, ids.org, await addMember(db, ids.org, ids.coordinator), "maintenance_coordinator");
    ids.acme = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Acme Plumbing", trades: ["plumbing"] }))).id;
    ids.rival = (await as(ids.admin, (tx, context) => createContractor(tx, context, { name: "Rival Drains", trades: ["plumbing"] }))).id;
    const pat = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.acme, name: "Pat Plumber", role: "technician" }))).id;
    const rae = (await as(ids.admin, (tx, context) => addContact(tx, context, { contractorId: ids.rival, name: "Rae Rival", role: "technician" }))).id;
    ids.pat = await contractorLogin(pat);
    ids.rae = await contractorLogin(rae);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("confirms a visit or asks for a new time, and staff hear about it", async () => {
    const created = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, propertyId: ids.prop, contractorId: ids.acme }));
    expect(await titles(ids.pat)).toContain("New Job");
    expect(await titles(ids.rae)).not.toContain("New Job");
    const visit = await as(ids.admin, (tx, context) => scheduleAppointment(tx, context, { workOrderId: created.id, date: day(5), startTime: "09:00", endTime: "11:00" }));
    expect(await titles(ids.pat)).toContain("Visit Booked");

    const reply = (userId: string, input: Record<string, unknown>) => as(userId, (tx, context) => replyToVisit(tx, context, { workOrderId: created.id, appointmentId: visit.id, ...input }));
    await expect(reply(ids.pat, { response: "reschedule_requested" })).rejects.toMatchObject({ message: "Give better times." });
    // Another company can't see or answer the visit; staff can't use the contractor action.
    await expect(reply(ids.rae, { response: "confirmed" })).rejects.toMatchObject({ code: "not_found" });
    await expect(reply(ids.admin, { response: "confirmed" })).rejects.toMatchObject({ code: "not_found" });

    await reply(ids.pat, { response: "confirmed" });
    let staffView = await as(ids.admin, (tx, context) => appointmentsForWorkOrder(tx, context, { id: created.id, propertyId: ids.prop }));
    expect(staffView[0]).toMatchObject({ contractorResponse: "confirmed", contractorNote: null });
    expect(await titles(ids.coordinator)).toContain("Contractor Confirmed");
    expect(await titles(ids.pat)).not.toContain("Contractor Confirmed");
    expect((await as(ids.pat, (tx, context) => getJob(tx, context, created.id)))!.visits[0]).toMatchObject({ response: "confirmed", canRespond: true });

    await reply(ids.pat, { response: "reschedule_requested", note: "Mornings next week." });
    staffView = await as(ids.admin, (tx, context) => appointmentsForWorkOrder(tx, context, { id: created.id, propertyId: ids.prop }));
    expect(staffView[0]).toMatchObject({ contractorResponse: "reschedule_requested", contractorNote: "Mornings next week." });
    expect(await titles(ids.coordinator)).toContain("Contractor Needs New Time");
    expect(await as(ids.coordinator, (tx, context) => rescheduleRequestCount(tx, context))).toBeGreaterThan(0);

    // Moving the visit clears the reply and tells the contractor.
    await as(ids.admin, (tx, context) => rescheduleAppointment(tx, context, { appointmentId: visit.id, rowVersion: staffView[0]!.rowVersion, date: day(7), startTime: "08:00", endTime: "10:00" }));
    staffView = await as(ids.admin, (tx, context) => appointmentsForWorkOrder(tx, context, { id: created.id, propertyId: ids.prop }));
    expect(staffView[0]).toMatchObject({ contractorResponse: "pending" });
    expect(await titles(ids.pat)).toContain("Visit Moved");

    const notices = await as(ids.pat, (tx, context) => listNotifications(tx, context));
    expect(notices.every((notice) => notice.portal === "contractor" && notice.resourceId === created.id)).toBe(true);
    expect(notificationPath("acme", { portal: "contractor", resourceType: "work_order", resourceId: created.id })).toBe(`/o/acme/contractor/jobs/${created.id}`);
  });

  it("starts and completes a job with a note, and staff hear about it", async () => {
    const created = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, title: "Fix Drain", propertyId: ids.prop, contractorId: ids.acme }));
    let detail = (await as(ids.pat, (tx, context) => getJob(tx, context, created.id)))!;
    expect(detail).toMatchObject({ status: "assigned", canStart: true, canComplete: false });

    // Another company and stale versions are refused.
    await expect(as(ids.rae, (tx, context) => startJob(tx, context, { workOrderId: created.id, rowVersion: detail.rowVersion }))).rejects.toMatchObject({ code: "not_found" });
    await expect(as(ids.pat, (tx, context) => completeJob(tx, context, { workOrderId: created.id, rowVersion: detail.rowVersion, note: "Done." }))).rejects.toMatchObject({
      message: "Start the job first.",
    });
    await as(ids.pat, (tx, context) => startJob(tx, context, { workOrderId: created.id, rowVersion: detail.rowVersion }));
    await expect(as(ids.pat, (tx, context) => startJob(tx, context, { workOrderId: created.id, rowVersion: detail.rowVersion }))).rejects.toMatchObject({ code: "version_conflict" });
    expect(await titles(ids.coordinator)).toContain("Work Started");

    detail = (await as(ids.pat, (tx, context) => getJob(tx, context, created.id)))!;
    expect(detail).toMatchObject({ status: "in_progress", canStart: false, canComplete: true });
    await expect(as(ids.pat, (tx, context) => completeJob(tx, context, { workOrderId: created.id, rowVersion: detail.rowVersion }))).rejects.toMatchObject({
      message: "Describe the work done.",
    });
    await as(ids.pat, (tx, context) => completeJob(tx, context, { workOrderId: created.id, rowVersion: detail.rowVersion, note: "Replaced the trap and tested." }));
    expect(await titles(ids.coordinator)).toContain("Work Completed");

    const staff = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, created.id)))!;
    expect(staff.status).toBe("completed");
    expect(staff.events).toEqual(expect.arrayContaining([expect.objectContaining({ toValue: "completed", body: "Replaced the trap and tested." })]));
    detail = (await as(ids.pat, (tx, context) => getJob(tx, context, created.id)))!;
    expect(detail).toMatchObject({ status: "completed", canStart: false, canComplete: false });

    // Reopening tells the contractor, who can start again.
    await as(ids.admin, (tx, context) => changeWorkOrderStatus(tx, context, { workOrderId: created.id, status: "reopened", rowVersion: staff.rowVersion }));
    expect(await titles(ids.pat)).toContain("Job Reopened");
    expect((await as(ids.pat, (tx, context) => getJob(tx, context, created.id)))!.canStart).toBe(true);
  });

  it("drops a job, its visits and its notices when the contractor changes", async () => {
    const created = await as(ids.admin, (tx, context) => createWorkOrder(tx, context, { ...job, title: "Swap Contractor", propertyId: ids.prop, contractorId: ids.acme }));
    const before = (await as(ids.admin, (tx, context) => getWorkOrder(tx, context, created.id)))!;
    await as(ids.admin, (tx, context) => assignContractor(tx, context, { workOrderId: created.id, contractorId: ids.rival, rowVersion: before.rowVersion }));
    expect(await as(ids.pat, (tx, context) => getJob(tx, context, created.id))).toBeNull();
    expect(await as(ids.rae, (tx, context) => getJob(tx, context, created.id))).not.toBeNull();
    await expect(as(ids.pat, (tx, context) => startJob(tx, context, { workOrderId: created.id, rowVersion: before.rowVersion + 1 }))).rejects.toMatchObject({ code: "not_found" });
  });
});
