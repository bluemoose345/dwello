import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Pool } from "pg";
import type { Database } from "@/server/db/client";
import { withScope, type Transaction } from "@/server/db/scope";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { occupancies, occupancyMembers, propertyOwnerships } from "@/modules/portfolio/schema";
import {
  addClaim,
  addWarranty,
  assetLocations,
  canViewAssets,
  coveringWarranties,
  createAsset,
  getAsset,
  linkAsset,
  listAssets,
  planReplacement,
  replacementForecast,
  replacementYear,
  retireAsset,
  unlinkAsset,
  updateAsset,
  updateClaim,
  warrantyState,
  workOrderAssets,
} from "@/modules/assets/service";
import { TEST_DATABASE_URL, addMember, assignRole, createOrganization, createProperty, createTestDatabase, createUnit, createUser, linkParty, pgErrorCode, uniqueSuffix } from "@/tests/support/db";

const describeDb = TEST_DATABASE_URL ? describe : describe.skip;

describe("asset helpers", () => {
  it("works out warranty states", () => {
    expect(warrantyState(null, "2026-06-01")).toBe("none");
    expect(warrantyState({ startsOn: "2020-01-01", endsOn: "2026-05-31" }, "2026-06-01")).toBe("expired");
    expect(warrantyState({ startsOn: "2026-07-01", endsOn: "2027-06-30" }, "2026-06-01")).toBe("upcoming");
    expect(warrantyState({ startsOn: "2026-01-01", endsOn: "2026-07-15" }, "2026-06-01")).toBe("expiring");
    expect(warrantyState({ startsOn: "2026-01-01", endsOn: "2028-01-01" }, "2026-06-01")).toBe("active");
  });

  it("works out replacement years", () => {
    expect(replacementYear("2015-04-01", 15)).toBe(2030);
    expect(replacementYear(null, 15)).toBeNull();
    expect(replacementYear("2015-04-01", null)).toBeNull();
  });
});

describeDb("assets and warranties", () => {
  let db: Database;
  let pool: Pool;
  const ids = {} as Record<"org" | "other" | "admin" | "pm" | "tech" | "landlord" | "tenant" | "propA" | "propB" | "unitA1" | "unitA2" | "workOrder" | "otherWorkOrder", string>;
  const tag = uniqueSuffix().slice(0, 6).toUpperCase();

  async function context(userId: string, organizationId = ids.org): Promise<AccessContext> {
    const found = await withScope({ userId, organizationId }, (tx) => loadAccessContext(tx, userId, organizationId), db);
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

  async function member(name: string, role: string, scope?: { propertyId: string }, organizationId = ids.org) {
    const userId = await createUser(db, name);
    await assignRole(db, organizationId, await addMember(db, organizationId, userId), role, scope);
    return userId;
  }

  const base = {
    category: "hvac",
    name: "Furnace",
    manufacturer: "Carrier",
    model: "59SC5",
    serialNumber: "SN-1",
    installedOn: "2015-05-01",
    purchaseCost: "4200",
    condition: "good",
    status: "in_service",
    expectedLifeYears: "15",
    replacementCost: "5500.00",
  };

  beforeAll(async () => {
    ({ db, pool } = createTestDatabase());
    ids.org = (await createOrganization(db, "Asset Org")).id;
    ids.other = (await createOrganization(db, "Other Asset Org")).id;
    ids.propA = await createProperty(db, ids.org, "Alpha House");
    ids.propB = await createProperty(db, ids.org, "Bravo House");
    ids.unitA1 = await createUnit(db, ids.org, ids.propA, "1");
    ids.unitA2 = await createUnit(db, ids.org, ids.propA, "2");
    ids.admin = await member("Asset Admin", "org_admin");
    ids.pm = await member("Asset Manager", "property_manager", { propertyId: ids.propA });
    ids.tech = await member("Asset Tech", "technician");
    ids.landlord = await member("Asset Landlord", "landlord");
    await db
      .insert(propertyOwnerships)
      .values({ organizationId: ids.org, propertyId: ids.propA, ownerPartyId: await linkParty(db, ids.org, ids.landlord, "Asset Landlord"), startsOn: "2020-01-01" });
    ids.tenant = await member("Asset Tenant", "tenant");
    const [occupancy] = await db.insert(occupancies).values({ organizationId: ids.org, unitId: ids.unitA1, startsOn: "2024-01-01", status: "active" }).returning({ id: occupancies.id });
    await db.insert(occupancyMembers).values({ organizationId: ids.org, occupancyId: occupancy!.id, partyId: await linkParty(db, ids.org, ids.tenant, "Asset Tenant"), memberType: "primary_tenant" });
    const workOrder = (propertyId: string, n: number) =>
      db.execute<{ id: string }>(sql`
        insert into maintenance.work_orders (organization_id, reference, property_id, unit_id, category, title, description, priority, status)
        values (${ids.org}::uuid, ${`WO-${tag}${n}`}, ${propertyId}::uuid, ${propertyId === ids.propA ? ids.unitA1 : null}::uuid, 'heating_cooling', 'No heat', 'Cold.', 'urgent', 'draft')
        returning id`);
    ids.workOrder = (await workOrder(ids.propA, 1)).rows[0]!.id;
    ids.otherWorkOrder = (await workOrder(ids.propB, 2)).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("limits who sees the register", async () => {
    expect(canViewAssets(await context(ids.admin), "manager")).toBe(true);
    expect(canViewAssets(await context(ids.tech), "manager")).toBe(true);
    expect(canViewAssets(await context(ids.landlord), "landlord")).toBe(true);
    expect(canViewAssets(await context(ids.landlord), "manager")).toBe(false);
    expect(canViewAssets(await context(ids.tenant), "manager")).toBe(false);
    expect(canViewAssets(await context(ids.tenant), "landlord")).toBe(false);
    const pmLocations = await as(ids.pm, (tx, ctx) => assetLocations(tx, ctx));
    expect(pmLocations.map((option) => option.label)).toEqual(["Alpha House", "Alpha House · 1", "Alpha House · 2"]);
    expect(await as(ids.tech, (tx, ctx) => assetLocations(tx, ctx))).toEqual([]);
  });

  it("adds, edits and tracks assets with history", async () => {
    const created = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, location: `u:${ids.unitA1}`, spot: "Basement" }));
    expect(created.reference).toMatch(/^AST-/);
    expect(await failure(as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, location: `p:${ids.propB}` })))).toBe("validation_failed");
    expect(await failure(as(ids.tech, (tx, ctx) => createAsset(tx, ctx, { ...base, location: `p:${ids.propA}` })))).toBe("forbidden");
    expect(await failure(as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, location: `p:${ids.propA}`, purchaseCost: "lots" })))).toBe("validation_failed");

    const detail = await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", created.id));
    expect(detail).toMatchObject({ name: "Furnace", unitNumber: "1", location: "Basement", purchaseCost: 420000, replacementCost: 550000, replacementYear: 2030, canManage: true });

    await as(ids.pm, (tx, ctx) =>
      updateAsset(tx, ctx, created.id, { ...base, location: `u:${ids.unitA2}`, spot: "Closet", condition: "fair", status: "out_of_service" }, detail!.rowVersion),
    );
    expect(await failure(as(ids.pm, (tx, ctx) => updateAsset(tx, ctx, created.id, { ...base, location: `u:${ids.unitA2}` }, detail!.rowVersion)))).toBe("version_conflict");
    const moved = await as(ids.admin, (tx, ctx) => getAsset(tx, ctx, "manager", created.id));
    expect(await failure(as(ids.admin, (tx, ctx) => updateAsset(tx, ctx, created.id, { ...base, location: `p:${ids.propB}` }, moved!.rowVersion)))).toBe("validation_failed");
    expect(moved).toMatchObject({ unitNumber: "2", condition: "fair", status: "out_of_service" });
    expect(moved!.events.map((event) => event.eventType).sort()).toEqual(["condition_changed", "created", "moved", "status_changed"]);
    expect(moved!.events.find((event) => event.eventType === "moved")).toMatchObject({ fromValue: "Alpha House · 1 · Basement", toValue: "Alpha House · 2 · Closet" });

    // Technicians see, but can't change, assets.
    const seen = await as(ids.tech, (tx, ctx) => getAsset(tx, ctx, "manager", created.id));
    expect(seen?.canManage).toBe(false);
    expect(await failure(as(ids.tech, (tx, ctx) => updateAsset(tx, ctx, created.id, { ...base, location: `u:${ids.unitA2}` }, moved!.rowVersion)))).toBe("forbidden");
  });

  it("shows owners their own properties' assets, read-only, and tenants nothing", async () => {
    const atB = await as(ids.admin, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Boiler", location: `p:${ids.propB}` }));
    const ownerList = await as(ids.landlord, (tx, ctx) => listAssets(tx, ctx, "landlord"));
    expect(ownerList.every((item) => item.propertyId === ids.propA)).toBe(true);
    expect(ownerList.length).toBeGreaterThan(0);
    expect(await as(ids.landlord, (tx, ctx) => getAsset(tx, ctx, "landlord", atB.id))).toBeNull();
    const ownerView = await as(ids.landlord, (tx, ctx) => getAsset(tx, ctx, "landlord", ownerList[0]!.id));
    expect(ownerView?.canManage).toBe(false);
    expect(ownerView?.workOrders).toEqual([]);
    expect(await as(ids.landlord, (tx, ctx) => getAsset(tx, ctx, "manager", ownerList[0]!.id))).toBeNull();
    expect(await as(ids.tenant, (tx, ctx) => listAssets(tx, ctx, "manager"))).toEqual([]);
    expect(await as(ids.tenant, (tx, ctx) => getAsset(tx, ctx, "landlord", ownerList[0]!.id))).toBeNull();
    expect((await as(ids.pm, (tx, ctx) => listAssets(tx, ctx, "manager"))).every((item) => item.propertyId === ids.propA)).toBe(true);
    expect((await as(ids.admin, (tx, ctx) => listAssets(tx, ctx, "manager", { q: "boil" }))).map((item) => item.name)).toEqual(["Boiler"]);
  });

  it("records warranties and claims", async () => {
    const asset = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Water Heater", category: "plumbing", location: `u:${ids.unitA1}` }));
    expect(await failure(as(ids.pm, (tx, ctx) => addWarranty(tx, ctx, { assetId: asset.id, provider: "Rheem", coverage: "parts", startsOn: "2026-01-01", endsOn: "2025-01-01" })))).toBe(
      "validation_failed",
    );
    const warranty = await as(ids.pm, (tx, ctx) => addWarranty(tx, ctx, { assetId: asset.id, provider: "Rheem", coverage: "parts_and_labour", startsOn: "2024-01-01", endsOn: "2034-01-01" }));
    expect(await failure(as(ids.pm, (tx, ctx) => addClaim(tx, ctx, { warrantyId: warranty.id, claimedOn: "2026-02-01", workOrderId: ids.otherWorkOrder })))).toBe("validation_failed");
    const claim = await as(ids.pm, (tx, ctx) => addClaim(tx, ctx, { warrantyId: warranty.id, claimedOn: "2026-02-01", workOrderId: ids.workOrder, amount: "180", note: "Leak at the tank." }));
    await as(ids.pm, (tx, ctx) => updateClaim(tx, ctx, { claimId: claim.id, status: "approved" }));
    expect(await failure(as(ids.tech, (tx, ctx) => updateClaim(tx, ctx, { claimId: claim.id, status: "paid" })))).toBe("forbidden");
    const detail = await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", asset.id));
    expect(detail!.warranty.state).toBe("active");
    expect(detail!.warranties[0]!.claims[0]).toMatchObject({ status: "approved", amount: 18000, note: "Leak at the tank." });
    expect(detail!.warranties[0]!.claims[0]!.workOrder?.id).toBe(ids.workOrder);
    expect(detail!.events.map((event) => event.eventType)).toEqual(expect.arrayContaining(["warranty_added", "claim_added", "claim_updated"]));
    // Owners see the claim but not its work order or notes.
    const owner = await as(ids.landlord, (tx, ctx) => getAsset(tx, ctx, "landlord", asset.id));
    expect(owner!.warranties[0]!.claims[0]!.workOrder).toBeNull();
    expect(owner!.events.every((event) => event.body === null)).toBe(true);
  });

  it("links assets to work orders and retires them with a replacement", async () => {
    const old = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Old Range", category: "appliances", location: `u:${ids.unitA1}` }));
    const fresh = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "New Range", category: "appliances", location: `u:${ids.unitA1}`, installedOn: "" }));
    const otherUnit = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Other Range", category: "appliances", location: `u:${ids.unitA2}` }));
    const workOrder = { id: ids.workOrder, propertyId: ids.propA, unitId: ids.unitA1 };
    const before = await as(ids.pm, (tx, ctx) => workOrderAssets(tx, ctx, workOrder));
    expect(before!.options.some((option) => option.id === old.id)).toBe(true);
    expect(before!.options.some((option) => option.id === otherUnit.id)).toBe(false);
    await as(ids.pm, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: old.id }));
    await as(ids.pm, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: old.id }));
    expect(await failure(as(ids.pm, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.otherWorkOrder, assetId: old.id })))).not.toBe("no error");
    expect(await failure(as(ids.tech, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: fresh.id })))).not.toBe("no error");
    const linked = await as(ids.pm, (tx, ctx) => workOrderAssets(tx, ctx, workOrder));
    expect(linked!.linked.map((item) => item.name)).toEqual(["Old Range"]);
    expect(await as(ids.landlord, (tx, ctx) => workOrderAssets(tx, ctx, workOrder))).toBeNull();

    const detail = await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", old.id));
    expect(detail!.workOrders.map((item) => item.id)).toEqual([ids.workOrder]);
    expect(
      await failure(as(ids.pm, (tx, ctx) => retireAsset(tx, ctx, { assetId: old.id, rowVersion: detail!.rowVersion, retiredOn: "2026-01-01", replacedById: otherUnit.id, note: "" }))),
    ).toBe("validation_failed");
    await as(ids.pm, (tx, ctx) => retireAsset(tx, ctx, { assetId: old.id, rowVersion: detail!.rowVersion, retiredOn: "2026-01-01", replacedById: fresh.id, note: "Burner failed." }));
    const retired = await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", old.id));
    expect(retired).toMatchObject({ status: "retired", retiredOn: "2026-01-01", replacedBy: { id: fresh.id } });
    expect((await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", fresh.id)))!.replaces.map((item) => item.id)).toEqual([old.id]);
    expect(await failure(as(ids.pm, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: old.id })))).toBe("validation_failed");
    await as(ids.pm, (tx, ctx) => unlinkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: old.id }));
    expect((await as(ids.pm, (tx, ctx) => workOrderAssets(tx, ctx, workOrder)))!.linked).toEqual([]);
    expect((await as(ids.pm, (tx, ctx) => listAssets(tx, ctx, "manager"))).some((item) => item.id === old.id)).toBe(false);
    expect((await as(ids.pm, (tx, ctx) => listAssets(tx, ctx, "manager", { view: "retired" }))).map((item) => item.id)).toEqual([old.id]);
  });

  it("forecasts replacements by year", async () => {
    const forecast = await as(ids.admin, (tx, ctx) => replacementForecast(tx, ctx, "manager"));
    const row = forecast.find((item) => item.year === 2030);
    expect(row?.count).toBeGreaterThanOrEqual(3);
    expect(row?.estimate).toBe(row!.count * 550000);
    expect(forecast.some((item) => item.year < 2000)).toBe(false);
  });

  it("keeps the database closed to other organizations and to deletes", async () => {
    const otherAdmin = await member("Other Asset Admin", "org_admin", undefined, ids.other);
    const ctx = await context(otherAdmin, ids.other);
    const seen = await withScope({ userId: otherAdmin, organizationId: ids.other }, (tx) => listAssets(tx, ctx, "manager"), db);
    expect(seen).toEqual([]);
    const code = await pgErrorCode(
      withScope({ userId: ids.admin, organizationId: ids.org }, (tx) => tx.execute(sql`delete from assets.assets where organization_id = ${ids.org}::uuid`), db),
    );
    expect(code).toBe("42501");
  });

  it("flags warranties that may cover a work order", async () => {
    const furnace = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Furnace", category: "hvac", location: `u:${ids.unitA1}` }));
    const fan = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Bath Fan", category: "hvac", location: `u:${ids.unitA1}` }));
    await as(ids.pm, (tx, ctx) => addWarranty(tx, ctx, { assetId: furnace.id, provider: "Carrier", coverage: "parts", startsOn: "2020-01-01", endsOn: "2099-01-01" }));
    await as(ids.pm, (tx, ctx) => addWarranty(tx, ctx, { assetId: fan.id, provider: "Broan", coverage: "parts", startsOn: "2010-01-01", endsOn: "2011-01-01" }));
    const covering = (userId: string, workOrderIds = [ids.workOrder]) => as(userId, (tx, ctx) => coveringWarranties(tx, ctx, ids.propA, workOrderIds));
    expect(await covering(ids.pm)).toEqual([]);
    await as(ids.pm, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: furnace.id }));
    await as(ids.pm, (tx, ctx) => linkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: fan.id }));
    const expected = [{ assetId: furnace.id, assetName: "Furnace", state: "active", provider: "Carrier", coverage: "parts", endsOn: "2099-01-01" }];
    expect(await covering(ids.pm)).toEqual(expected);
    expect(await covering(ids.landlord)).toEqual(expected);
    expect(await covering(ids.tenant)).toEqual([]);
    expect(await covering(ids.pm, [])).toEqual([]);
    expect(await covering(ids.pm, [ids.otherWorkOrder])).toEqual([]);
    await as(ids.pm, (tx, ctx) => unlinkAsset(tx, ctx, { workOrderId: ids.workOrder, assetId: furnace.id }));
    expect(await covering(ids.pm)).toEqual([]);
  });

  it("plans replacements, keeps earlier plans as history and forecasts a range", async () => {
    const thisYear = Number(new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: "UTC" }).format(new Date()));
    const heater = await as(ids.pm, (tx, ctx) => createAsset(tx, ctx, { ...base, name: "Water Heater", category: "plumbing", location: `u:${ids.unitA1}` }));
    const plan = (userId: string, fields: Record<string, string>) =>
      as(userId, (tx, ctx) => planReplacement(tx, ctx, { assetId: heater.id, plannedYear: String(thisYear + 7), estimate: "1800", confidence: "high", ...fields }));

    expect(await failure(plan(ids.pm, { plannedYear: String(thisYear - 1) }))).toBe("validation_failed");
    expect(await failure(plan(ids.pm, { plannedYear: "soon" }))).toBe("validation_failed");
    expect(await failure(plan(ids.pm, { estimate: "lots" }))).toBe("validation_failed");
    expect(await failure(plan(ids.pm, { confidence: "certain" }))).toBe("validation_failed");
    expect(await failure(plan(ids.tech, {}))).toBe("forbidden");
    expect(await failure(plan(ids.landlord, {}))).toBe("not_found");
    expect(await failure(plan(ids.tenant, {}))).toBe("not_found");

    await plan(ids.pm, { plannedYear: String(thisYear + 6), estimate: "", confidence: "low" });
    await plan(ids.pm, { note: "Anode rod worn." });
    const detail = await as(ids.pm, (tx, ctx) => getAsset(tx, ctx, "manager", heater.id));
    expect(detail).toMatchObject({ replacementYear: thisYear + 7, plan: { year: thisYear + 7, estimate: 180000, confidence: "high", note: "Anode rod worn." } });
    const planned = detail!.events.filter((event) => event.eventType === "replacement_planned");
    expect(planned.map((event) => [event.fromValue, event.toValue])).toEqual([
      [String(thisYear + 6), String(thisYear + 7)],
      [null, String(thisYear + 6)],
    ]);
    const owner = await as(ids.landlord, (tx, ctx) => getAsset(tx, ctx, "landlord", heater.id));
    expect(owner?.plan).toMatchObject({ year: thisYear + 7, estimate: 180000, confidence: "high", note: null });
    expect((await as(ids.pm, (tx, ctx) => listAssets(tx, ctx, "manager"))).find((item) => item.id === heater.id)?.replacementYear).toBe(thisYear + 7);

    // The plan moves the asset out of 2030 (install year + life) into its planned year, at ±10% for high confidence.
    const forecast = await as(ids.admin, (tx, ctx) => replacementForecast(tx, ctx, "manager"));
    expect(forecast.find((row) => row.year === thisYear + 7)).toMatchObject({ count: 1, estimate: 180000, low: 162000, high: 198000, unestimated: 0 });
    // Assets without a plan count as low confidence (±50%).
    const unplanned = forecast.find((row) => row.year === 2030)!;
    expect(unplanned).toMatchObject({ low: unplanned.estimate / 2, high: (unplanned.estimate * 3) / 2 });

    // Retired assets can't be planned.
    const retiredOn = `${thisYear}-01-01`;
    await as(ids.pm, (tx, ctx) => retireAsset(tx, ctx, { assetId: heater.id, rowVersion: detail!.rowVersion, retiredOn, note: "Replaced early." }));
    expect(await failure(plan(ids.pm, {}))).toBe("conflict");
    expect((await as(ids.admin, (tx, ctx) => replacementForecast(tx, ctx, "manager"))).some((row) => row.year === thisYear + 7)).toBe(false);
  });
});
