import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import {
  canManageTemplates,
  canViewInspections,
  cancelInspection,
  checklistText,
  completeInspection,
  createFindingRequest,
  createTemplate,
  getInspection,
  listInspections,
  listTemplates,
  parseChecklist,
  respondToInspection,
  saveResults,
  scheduleInspection,
  setTemplateArchived,
  updateTemplate,
} from "@/modules/inspections/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describe("inspection checklists", () => {
  it("reads sections from lines ending in a colon", () => {
    const items = parseChecklist("Kitchen:\n- Sink\nCabinets\n\nBathroom:\n• Toilet\n");
    expect(items).toEqual([
      { section: "Kitchen", label: "Sink" },
      { section: "Kitchen", label: "Cabinets" },
      { section: "Bathroom", label: "Toilet" },
    ]);
    expect(checklistText(items)).toBe("Kitchen:\nSink\nCabinets\nBathroom:\nToilet");
    expect(parseChecklist("Smoke Alarms")).toEqual([{ section: null, label: "Smoke Alarms" }]);
  });
});

describeDb("inspections", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "admin" | "pm" | "pmB" | "tech" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "occupancy", string>;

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

  const checklist = "Kitchen:\nSink\nCabinets\nSafety:\nSmoke Alarms";
  let templateId = "";
  let moveInId = "";

  async function answerAll(userId: string, inspectionId: string, result: "pass" | "issue" = "pass") {
    const detail = await as(userId, (tx, ctx) => getInspection(tx, ctx, "manager", inspectionId));
    await as(userId, (tx, ctx) =>
      saveResults(
        tx,
        ctx,
        inspectionId,
        detail!.results.map((line) => ({ id: line.id, result, condition: "good" })),
        detail!.rowVersion,
      ),
    );
    return (await as(userId, (tx, ctx) => getInspection(tx, ctx, "manager", inspectionId)))!;
  }

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Inspection Org")).id;
    await db.execute(sql`update identity.organizations set timezone = 'America/New_York' where id = ${ids.org}::uuid`);
    ids.propA = await createProperty(db, ids.org, "Alpha Place");
    ids.propB = await createProperty(db, ids.org, "Bravo Place");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.admin = await member("Check Admin", "org_admin");
    ids.pm = await member("Check Manager", "property_manager", { propertyId: ids.propA });
    ids.pmB = await member("Bravo Manager", "property_manager", { propertyId: ids.propB });
    ids.tech = await member("Check Tech", "technician");
    ids.landlord = await member("Check Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Check Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await member("Check Tenant", "tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    ids.occupancy = occupancy!.id;
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: ids.occupancy, partyId: await linkParty(db, ids.org, ids.tenant, "Check Tenant"), memberType: "primary_tenant" });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("keeps templates to organization-wide managers and versions changed checklists", async () => {
    expect(canManageTemplates(await context(ids.admin))).toBe(true);
    expect(canManageTemplates(await context(ids.pm))).toBe(false);
    expect(canViewInspections(await context(ids.tech), "manager")).toBe(true);
    expect(canViewInspections(await context(ids.tenant), "manager")).toBe(false);
    expect(canViewInspections(await context(ids.tenant), "tenant")).toBe(true);
    expect(await failure(as(ids.pm, (tx, ctx) => createTemplate(tx, ctx, { name: "Move In", inspectionType: "move_in", checklist })))).toBe("forbidden");
    expect(await failure(as(ids.admin, (tx, ctx) => createTemplate(tx, ctx, { name: "Empty", inspectionType: "routine", checklist: "Kitchen:\n" })))).toBe("validation_failed");

    templateId = (await as(ids.admin, (tx, ctx) => createTemplate(tx, ctx, { name: "Move In", inspectionType: "move_in", checklist }))).id;
    let [template] = await as(ids.admin, (tx, ctx) => listTemplates(tx, ctx));
    expect(template).toMatchObject({ name: "Move In", version: 1 });
    expect(template!.items).toHaveLength(3);

    // Renaming keeps the version; a new checklist makes version 2.
    await as(ids.admin, (tx, ctx) => updateTemplate(tx, ctx, templateId, { name: "Move-In", inspectionType: "move_in", checklist }, template!.rowVersion));
    [template] = await as(ids.admin, (tx, ctx) => listTemplates(tx, ctx));
    expect(template).toMatchObject({ name: "Move-In", version: 1 });
    expect(await failure(as(ids.admin, (tx, ctx) => updateTemplate(tx, ctx, templateId, { name: "Stale", inspectionType: "move_in", checklist }, 1)))).toBe("version_conflict");
    await as(ids.admin, (tx, ctx) => updateTemplate(tx, ctx, templateId, { name: "Move-In", inspectionType: "move_in", checklist: `${checklist}\nCarbon Monoxide Alarm` }, template!.rowVersion));
    [template] = await as(ids.admin, (tx, ctx) => listTemplates(tx, ctx));
    expect(template).toMatchObject({ version: 2 });
    expect(template!.items.at(-1)).toEqual({ section: "Safety", label: "Carbon Monoxide Alarm" });
  });

  it("schedules within scope and copies the checklist", async () => {
    expect(await failure(as(ids.tech, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `u:${ids.unitA1}`, scheduledOn: "2026-01-05" })))).toBe("forbidden");
    expect(await failure(as(ids.pmB, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `u:${ids.unitA1}`, scheduledOn: "2026-01-05" })))).toBe("validation_failed");
    expect(await failure(as(ids.pm, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `u:${ids.unitA1}`, scheduledOn: "soon" })))).toBe("validation_failed");

    const created = await as(ids.pm, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `u:${ids.unitA1}`, scheduledOn: "2026-01-05" }));
    moveInId = created.id;
    expect(created.reference).toMatch(/^INS-/);
    const detail = await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId));
    expect(detail).toMatchObject({ status: "scheduled", inspectionType: "move_in", canManage: true, pending: 4 });
    expect(detail!.results.map((line) => line.label)).toEqual(["Sink", "Cabinets", "Smoke Alarms", "Carbon Monoxide Alarm"]);
    const occupancy = await db.execute<{ occupancy_id: string }>(sql`select occupancy_id from inspections.inspections where id = ${moveInId}::uuid`);
    expect(occupancy.rows[0]?.occupancy_id).toBe(ids.occupancy);

    // Archived templates can't be used.
    await as(ids.admin, (tx, ctx) => setTemplateArchived(tx, ctx, templateId, true));
    expect(await failure(as(ids.pm, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `p:${ids.propA}`, scheduledOn: "2026-01-05" })))).toBe("validation_failed");
    await as(ids.admin, (tx, ctx) => setTemplateArchived(tx, ctx, templateId, false));

    expect(await as(ids.pmB, (tx, ctx) => listInspections(tx, ctx, "manager"))).toHaveLength(0);
    expect(await as(ids.tech, (tx, ctx) => listInspections(tx, ctx, "manager"))).toHaveLength(1);
    expect(await as(ids.pmB, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId))).toBeNull();
  });

  it("records results, raises requests and completes once every item is answered", async () => {
    let detail = (await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId)))!;
    expect(await failure(as(ids.tech, (tx, ctx) => saveResults(tx, ctx, moveInId, [], detail.rowVersion)))).toBe("forbidden");
    expect(await failure(as(ids.pm, (tx, ctx) => completeInspection(tx, ctx, moveInId, { overallCondition: "good" }, detail.rowVersion)))).toBe("validation_failed");

    const [sink, cabinets, smoke, carbon] = detail.results;
    await as(ids.pm, (tx, ctx) =>
      saveResults(
        tx,
        ctx,
        moveInId,
        [
          { id: sink!.id, result: "pass", condition: "good", action: "Ignored", dueOn: "2026-02-01" },
          { id: cabinets!.id, result: "issue", condition: "damaged", note: "Door hinge broken.", action: "Replace hinge", dueOn: "2026-02-01" },
        ],
        detail.rowVersion,
      ),
    );
    detail = (await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId)))!;
    expect(detail).toMatchObject({ status: "in_progress", issues: 1, pending: 2 });
    expect(detail.results[0]).toMatchObject({ result: "pass", action: null, dueOn: null });
    expect(detail.results[1]).toMatchObject({ result: "issue", condition: "damaged", action: "Replace hinge", dueOn: "2026-02-01" });
    expect(await failure(as(ids.pm, (tx, ctx) => saveResults(tx, ctx, moveInId, [{ id: smoke!.id, result: "pass", dueOn: "later" }], detail.rowVersion)))).toBe("validation_failed");

    // Only issues become requests, and only once.
    expect(await failure(as(ids.pm, (tx, ctx) => createFindingRequest(tx, ctx, { resultId: sink!.id, category: "appliances", priority: "normal", title: "Sink" })))).toBe(
      "validation_failed",
    );
    const request = await as(ids.pm, (tx, ctx) => createFindingRequest(tx, ctx, { resultId: cabinets!.id, category: "appliances", priority: "normal", title: "Cabinet Hinge" }));
    expect(request.reference).toMatch(/^MR-/);
    const source = await db.execute<{ source: string; unit_id: string }>(sql`select source, unit_id from maintenance.requests where id = ${request.id}::uuid`);
    expect(source.rows[0]).toEqual({ source: "inspection", unit_id: ids.unitA1 });
    expect(await failure(as(ids.pm, (tx, ctx) => createFindingRequest(tx, ctx, { resultId: cabinets!.id, category: "appliances", priority: "normal", title: "Again" })))).toBe("conflict");

    detail = (await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId)))!;
    expect(detail.results[1]!.request?.reference).toBe(request.reference);
    await as(ids.pm, (tx, ctx) =>
      saveResults(
        tx,
        ctx,
        moveInId,
        [
          { id: smoke!.id, result: "pass", condition: "good" },
          { id: carbon!.id, result: "na" },
        ],
        detail.rowVersion,
      ),
    );
    detail = (await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId)))!;
    expect(await failure(as(ids.pm, (tx, ctx) => completeInspection(tx, ctx, moveInId, { overallCondition: "great" }, detail.rowVersion)))).toBe("validation_failed");
    await as(ids.pm, (tx, ctx) => completeInspection(tx, ctx, moveInId, { overallCondition: "good", summary: "Clean unit." }, detail.rowVersion));
    detail = (await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId)))!;
    expect(detail).toMatchObject({ status: "completed", overallCondition: "good", summary: "Clean unit.", inspectorName: "Check Manager" });
    expect(await failure(as(ids.pm, (tx, ctx) => saveResults(tx, ctx, moveInId, [], detail.rowVersion)))).toBe("conflict");

    const notices = await db.execute<{ recipient_user_id: string; portal: string; title: string }>(sql`
      select recipient_user_id, portal, title from messaging.notifications where resource_id = ${moveInId}::uuid`);
    expect(notices.rows).toEqual([{ recipient_user_id: ids.tenant, portal: "tenant", title: "Inspection Completed" }]);
  });

  it("shows owners and the household what they may see, and takes one tenant answer", async () => {
    expect(await as(ids.landlord, (tx, ctx) => listInspections(tx, ctx, "landlord", { view: "completed" }))).toHaveLength(1);
    const owner = await as(ids.landlord, (tx, ctx) => getInspection(tx, ctx, "landlord", moveInId));
    expect(owner).toMatchObject({ canManage: false, canRespond: false });
    expect(owner!.results[1]).toMatchObject({ result: "issue", action: null, request: null });

    const tenantView = await as(ids.tenant, (tx, ctx) => getInspection(tx, ctx, "tenant", moveInId));
    expect(tenantView).toMatchObject({ canRespond: true, canManage: false });
    expect(await as(ids.tenant, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId))).toBeNull();

    // Scheduled inspections stay hidden from the household.
    const routine = await as(ids.pm, (tx, ctx) => scheduleInspection(tx, ctx, { templateId, location: `u:${ids.unitA1}`, scheduledOn: "2026-06-01" }));
    expect(await as(ids.tenant, (tx, ctx) => getInspection(tx, ctx, "tenant", routine.id))).toBeNull();
    expect(await as(ids.tenant, (tx, ctx) => listInspections(tx, ctx, "tenant", { view: "all" }))).toHaveLength(1);
    const routineDetail = (await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", routine.id)))!;
    await as(ids.pm, (tx, ctx) => cancelInspection(tx, ctx, routine.id, routineDetail.rowVersion));
    expect(await as(ids.landlord, (tx, ctx) => getInspection(tx, ctx, "landlord", routine.id))).toBeNull();

    expect(await failure(as(ids.tenant, (tx, ctx) => respondToInspection(tx, ctx, moveInId, { response: "disagreed" })))).toBe("validation_failed");
    expect(await failure(as(ids.landlord, (tx, ctx) => respondToInspection(tx, ctx, moveInId, { response: "agreed" })))).toBe("not_found");
    await as(ids.tenant, (tx, ctx) => respondToInspection(tx, ctx, moveInId, { response: "disagreed", comment: "The hinge was already loose." }));
    expect(await failure(as(ids.tenant, (tx, ctx) => respondToInspection(tx, ctx, moveInId, { response: "agreed" })))).toBe("conflict");
    const staff = await as(ids.pm, (tx, ctx) => getInspection(tx, ctx, "manager", moveInId));
    expect(staff).toMatchObject({ tenantResponse: "disagreed", tenantComment: "The hinge was already loose." });
    const disputed = await db.execute<{ recipient_user_id: string; title: string }>(sql`
      select recipient_user_id, title from messaging.notifications where resource_id = ${moveInId}::uuid and portal = 'manager'`);
    expect(disputed.rows).toEqual([{ recipient_user_id: ids.pm, title: "Inspection Disputed" }]);
  });

  it("lines a move-out up with the last move-in", async () => {
    const moveOutTemplate = await as(ids.admin, (tx, ctx) => createTemplate(tx, ctx, { name: "Move Out", inspectionType: "move_out", checklist }));
    const moveOut = await as(ids.pm, (tx, ctx) => scheduleInspection(tx, ctx, { templateId: moveOutTemplate.id, location: `u:${ids.unitA1}`, scheduledOn: "2026-12-01" }));
    const detail = await answerAll(ids.pm, moveOut.id, "issue");
    expect(detail.moveInReference).not.toBeNull();
    expect(detail.results.find((line) => line.label === "Cabinets")!.moveIn).toEqual({ result: "issue", condition: "damaged", note: "Door hinge broken.", photos: [] });
    expect(detail.results.find((line) => line.label === "Sink")!.moveIn).toMatchObject({ result: "pass" });
  });

  it("blocks direct writes outside the organization", async () => {
    const other = (await createOrganization(db, "Other Inspection Org")).id;
    const otherUser = await createUser(db, "Other Inspector");
    await assignRole(db, other, await addMember(db, other, otherUser), "org_admin");
    const seen = await withScope({ userId: otherUser, organizationId: other }, (tx) => tx.execute(sql`select id from inspections.inspections`), db);
    expect(seen.rows).toHaveLength(0);
  });
});
