import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { centsToDecimal, decimalToCents, parseCents } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import { linkedPhotos, photoKey, storePhotos } from "@/modules/documents/photos";
import type { ProcessedPhoto } from "@/server/storage/images";
import { ASSET_CATEGORIES, ASSET_CONDITIONS, ASSET_STATUSES, CLAIM_STATUSES, REPLACEMENT_CONFIDENCES, WARRANTY_COVERAGES, type ASSET_EVENT_TYPES } from "@/modules/assets/schema";

/**
 * Asset register and warranties (spec 10). Staff with asset.view see the
 * assets of the properties their grants cover; asset.manage adds and changes
 * them. Owners see (never change) the assets of the properties they own, in
 * the landlord portal. Tenants never see the register. Every change that
 * matters later (place, condition, status, retirement, warranty, claim,
 * work order link) is written to the asset's history.
 */

export type AssetPortal = "manager" | "landlord";
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];
export type AssetStatus = (typeof ASSET_STATUSES)[number];
export type WarrantyCoverage = (typeof WARRANTY_COVERAGES)[number];
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export type AssetEventType = (typeof ASSET_EVENT_TYPES)[number];
export type ReplacementConfidence = (typeof REPLACEMENT_CONFIDENCES)[number];
export type WarrantyState = "active" | "expiring" | "expired" | "upcoming" | "none";

const EXPIRING_DAYS = 60;
/** How far a forecast estimate may run either way, by confidence; assets without a plan count as low. */
export const CONFIDENCE_SPREAD: Record<ReplacementConfidence, number> = { high: 0.1, medium: 0.25, low: 0.5 };
const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const isUuid = (value: unknown): value is string => typeof value === "string" && z.uuid().safeParse(value).success;
const property = (propertyId: string) => ({ kind: "property" as const, propertyId });

/** Properties whose assets the caller may see in this portal; null when none. */
export function viewScope(context: AccessContext, portal: AssetPortal): "all" | ReadonlySet<string> | null {
  if (portal === "manager") {
    const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "asset.view");
    if (filter.all) return "all";
    return filter.propertyIds.size > 0 ? filter.propertyIds : null;
  }
  const owns = context.grants.some((grant) => grant.relationship === "ownership" && grant.permissions.has("asset.view"));
  return owns && context.ownedPropertyIds.size > 0 ? context.ownedPropertyIds : null;
}

export function scopeCondition(scope: "all" | ReadonlySet<string>, column: SQL): SQL {
  return scope === "all" ? sql`true` : sql`${column} = any(${uuidArray(scope)}::uuid[])`;
}

export function canViewAssets(context: AccessContext, portal: AssetPortal): boolean {
  return viewScope(context, portal) !== null;
}

export function canManageAssetsAt(context: AccessContext, propertyId: string): boolean {
  return accessBasis(context, "asset.manage", property(propertyId)) === "staff";
}

/** Whether the caller may add assets anywhere (the Add Asset button). */
export function canAddAssets(context: AccessContext): boolean {
  return context.grants.some((grant) => grant.relationship === null && grant.permissions.has("asset.manage"));
}

function viewBasis(context: AccessContext, portal: AssetPortal, propertyId: string): boolean {
  const basis = accessBasis(context, "asset.view", property(propertyId));
  return portal === "manager" ? basis === "staff" : basis === "owner";
}

/** Warranty state on a day; "expiring" within 60 days of the end. */
export function warrantyState(warranty: { startsOn: string; endsOn: string } | null, todayIso: string): WarrantyState {
  if (!warranty) return "none";
  if (warranty.endsOn < todayIso) return "expired";
  if (warranty.startsOn > todayIso) return "upcoming";
  const soon = new Date(`${todayIso}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + EXPIRING_DAYS);
  return warranty.endsOn <= soon.toISOString().slice(0, 10) ? "expiring" : "active";
}

/** The calendar year an asset is expected to need replacing, or null when unknown. */
export function replacementYear(installedOn: string | null, expectedLifeYears: number | null): number | null {
  if (!installedOn || !expectedLifeYears) return null;
  return Number(installedOn.slice(0, 4)) + expectedLifeYears;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface AssetListItem {
  id: string;
  reference: string;
  name: string;
  category: AssetCategory;
  propertyId: string;
  propertyName: string;
  unitNumber: string | null;
  location: string | null;
  condition: AssetCondition;
  status: AssetStatus;
  installedOn: string | null;
  replacementYear: number | null;
  warranty: { state: WarrantyState; endsOn: string | null };
}

export interface AssetFilter {
  propertyId?: string;
  category?: string;
  view?: "current" | "retired" | "all";
  q?: string;
}

type ListRow = {
  id: string;
  reference: string;
  name: string;
  category: AssetCategory;
  property_id: string;
  property_name: string;
  unit_number: string | null;
  location: string | null;
  condition: AssetCondition;
  status: AssetStatus;
  installed_on: string | null;
  expected_life_years: number | null;
  planned_year: number | null;
  warranty_starts: string | null;
  warranty_ends: string | null;
};

/** The warranty that matters now: the current one, else the next, else the latest. */
const warrantyJoin = (today: string) => sql`
  left join lateral (
    select w.starts_on::text as starts_on, w.ends_on::text as ends_on from assets.warranties w
    where w.asset_id = a.id
    order by (w.starts_on <= ${today}::date and w.ends_on >= ${today}::date) desc, (w.starts_on > ${today}::date) desc, w.ends_on desc
    limit 1
  ) wa on true`;

/** The latest replacement plan, if any. */
const planJoin = sql`
  left join lateral (
    select rp.planned_year, rp.estimate::text as estimate, rp.confidence, rp.note, rp.created_by, rp.created_at from assets.replacement_plans rp
    where rp.asset_id = a.id order by rp.created_at desc, rp.id desc limit 1
  ) pl on true`;

function toListItem(row: ListRow, today: string): AssetListItem {
  const warranty = row.warranty_starts && row.warranty_ends ? { startsOn: row.warranty_starts, endsOn: row.warranty_ends } : null;
  return {
    id: row.id,
    reference: row.reference,
    name: row.name,
    category: row.category,
    propertyId: row.property_id,
    propertyName: row.property_name,
    unitNumber: row.unit_number,
    location: row.location,
    condition: row.condition,
    status: row.status,
    installedOn: row.installed_on,
    replacementYear: row.planned_year ?? replacementYear(row.installed_on, row.expected_life_years),
    warranty: { state: warrantyState(warranty, today), endsOn: warranty?.endsOn ?? null },
  };
}

const LIST_COLUMNS = sql`
  a.id, a.reference, a.name, a.category, a.property_id, p.name as property_name, u.unit_number, a.location, a.condition, a.status,
  a.installed_on::text as installed_on, a.expected_life_years, pl.planned_year, wa.starts_on as warranty_starts, wa.ends_on as warranty_ends`;

export async function listAssets(tx: Transaction, context: AccessContext, portal: AssetPortal, filter: AssetFilter = {}): Promise<AssetListItem[]> {
  const scope = viewScope(context, portal);
  if (!scope) return [];
  const today = localToday(context.organization.timezone);
  const conditions: SQL[] = [scopeCondition(scope, sql`a.property_id`)];
  if (isUuid(filter.propertyId)) conditions.push(sql`a.property_id = ${filter.propertyId}::uuid`);
  if (filter.category && (ASSET_CATEGORIES as readonly string[]).includes(filter.category)) conditions.push(sql`a.category = ${filter.category}`);
  const view = filter.view ?? "current";
  if (view === "current") conditions.push(sql`a.status <> 'retired'`);
  if (view === "retired") conditions.push(sql`a.status = 'retired'`);
  const q = filter.q?.trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    conditions.push(sql`(a.name ilike ${like} or a.reference ilike ${like} or a.serial_number ilike ${like} or a.model ilike ${like} or a.manufacturer ilike ${like} or a.location ilike ${like})`);
  }
  const result = await tx.execute<ListRow>(sql`
    select ${LIST_COLUMNS}
    from assets.assets a
    join portfolio.properties p on p.id = a.property_id
    left join portfolio.units u on u.id = a.unit_id
    ${planJoin}
    ${warrantyJoin(today)}
    where ${sql.join(conditions, sql` and `)}
    order by p.name, u.unit_number nulls first, a.category, a.name
    limit 500`);
  return result.rows.map((row) => toListItem(row, today));
}

export interface ForecastRow {
  year: number;
  count: number;
  /** Replacement estimates in cents; assets without one are counted but not costed. */
  estimate: number;
  /** The estimate widened by each asset's confidence (CONFIDENCE_SPREAD). */
  low: number;
  high: number;
  unestimated: number;
}

/**
 * Expected replacements by year, current assets only. An asset's plan sets the
 * year and estimate; without one (or without a planned estimate) it is install
 * year + expected life and the asset's replacement cost, at low confidence.
 */
export async function replacementForecast(tx: Transaction, context: AccessContext, portal: AssetPortal, filter: { propertyId?: string } = {}): Promise<ForecastRow[]> {
  const scope = viewScope(context, portal);
  if (!scope) return [];
  const spread = sql.raw(
    `case pl.confidence ${REPLACEMENT_CONFIDENCES.filter((level) => level !== "low").map((level) => `when '${level}' then ${CONFIDENCE_SPREAD[level]}`).join(" ")} else ${CONFIDENCE_SPREAD.low} end`,
  );
  const result = await tx.execute<{ year: number; count: number; estimate: string; low: string; high: string; unestimated: number }>(sql`
    select f.year, count(*)::int as count, coalesce(sum(f.cost), 0)::text as estimate,
      coalesce(round(sum(f.cost * (1 - f.spread)), 2), 0)::text as low, coalesce(round(sum(f.cost * (1 + f.spread)), 2), 0)::text as high,
      count(*) filter (where f.cost is null)::int as unestimated
    from (
      select coalesce(pl.planned_year, extract(year from a.installed_on)::int + a.expected_life_years) as year,
        coalesce(pl.estimate::numeric, a.replacement_cost) as cost, ${spread}::numeric as spread
      from assets.assets a
      ${planJoin}
      where ${scopeCondition(scope, sql`a.property_id`)} ${isUuid(filter.propertyId) ? sql`and a.property_id = ${filter.propertyId}::uuid` : sql``}
        and a.status <> 'retired'
    ) f
    where f.year is not null
    group by f.year order by f.year`);
  return result.rows.map((row) => ({
    year: row.year,
    count: row.count,
    estimate: decimalToCents(row.estimate),
    low: decimalToCents(row.low),
    high: decimalToCents(row.high),
    unestimated: row.unestimated,
  }));
}

export interface WarrantyView {
  id: string;
  provider: string;
  coverage: WarrantyCoverage;
  startsOn: string;
  endsOn: string;
  registrationNumber: string | null;
  terms: string | null;
  state: WarrantyState;
  claims: ClaimView[];
}

export interface ClaimView {
  id: string;
  claimedOn: string;
  status: ClaimStatus;
  amount: number | null;
  note: string | null;
  workOrder: { id: string; reference: string; title: string } | null;
}

export interface AssetEventView {
  id: string;
  eventType: AssetEventType;
  fromValue: string | null;
  toValue: string | null;
  body: string | null;
  actorName: string | null;
  createdAt: Date;
}

export interface ReplacementPlanView {
  year: number;
  estimate: number | null;
  confidence: ReplacementConfidence;
  /** Staff only. */
  note: string | null;
  createdAt: Date;
}

export interface AssetDetail extends AssetListItem {
  unitId: string | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  purchaseCost: number | null;
  installer: string | null;
  expectedLifeYears: number | null;
  replacementCost: number | null;
  currency: string;
  notes: string | null;
  retiredOn: string | null;
  replacedBy: { id: string; reference: string; name: string } | null;
  replaces: { id: string; reference: string; name: string }[];
  rowVersion: number;
  /** The latest replacement plan; replacementYear already follows it. */
  plan: ReplacementPlanView | null;
  warranties: WarrantyView[];
  events: AssetEventView[];
  workOrders: { id: string; reference: string; title: string; status: string; createdAt: Date }[];
  photos: { id: string; width: number | null; height: number | null }[];
  canManage: boolean;
}

export async function getAsset(tx: Transaction, context: AccessContext, portal: AssetPortal, assetId: string): Promise<AssetDetail | null> {
  if (!isUuid(assetId)) return null;
  const today = localToday(context.organization.timezone);
  const found = await tx.execute<
    ListRow & {
      unit_id: string | null;
      manufacturer: string | null;
      model: string | null;
      serial_number: string | null;
      purchase_cost: string | null;
      installer: string | null;
      replacement_cost: string | null;
      currency: string;
      notes: string | null;
      retired_on: string | null;
      replaced_by_id: string | null;
      replaced_by_reference: string | null;
      replaced_by_name: string | null;
      row_version: number;
      plan_estimate: string | null;
      plan_confidence: ReplacementConfidence | null;
      plan_note: string | null;
      plan_created_at: Date | string | null;
    }
  >(sql`
    select ${LIST_COLUMNS}, a.unit_id, a.manufacturer, a.model, a.serial_number, a.purchase_cost::text as purchase_cost, a.installer,
      a.replacement_cost::text as replacement_cost, a.currency, a.notes, a.retired_on::text as retired_on, a.replaced_by_id,
      r.reference as replaced_by_reference, r.name as replaced_by_name, a.row_version,
      pl.estimate as plan_estimate, pl.confidence as plan_confidence, pl.note as plan_note, pl.created_at as plan_created_at
    from assets.assets a
    join portfolio.properties p on p.id = a.property_id
    left join portfolio.units u on u.id = a.unit_id
    left join assets.assets r on r.id = a.replaced_by_id
    ${planJoin}
    ${warrantyJoin(today)}
    where a.id = ${assetId}::uuid`);
  const row = found.rows[0];
  if (!row || !viewBasis(context, portal, row.property_id)) return null;

  const warrantyRows = await tx.execute<{ id: string; provider: string; coverage: WarrantyCoverage; starts_on: string; ends_on: string; registration_number: string | null; terms: string | null }>(sql`
    select w.id, w.provider, w.coverage, w.starts_on::text as starts_on, w.ends_on::text as ends_on, w.registration_number, w.terms
    from assets.warranties w where w.asset_id = ${assetId}::uuid order by w.ends_on desc, w.created_at desc`);
  const claimRows = await tx.execute<{ id: string; warranty_id: string; claimed_on: string; status: ClaimStatus; amount: string | null; note: string | null; work_order_id: string | null; work_order_reference: string | null; work_order_title: string | null }>(sql`
    select c.id, c.warranty_id, c.claimed_on::text as claimed_on, c.status, c.amount::text as amount, c.note, c.work_order_id, wo.reference as work_order_reference, wo.title as work_order_title
    from assets.warranty_claims c
    join assets.warranties w on w.id = c.warranty_id
    left join maintenance.work_orders wo on wo.id = c.work_order_id
    where w.asset_id = ${assetId}::uuid order by c.claimed_on desc, c.created_at desc`);
  const staff = portal === "manager";
  const warranties: WarrantyView[] = warrantyRows.rows.map((item) => ({
    id: item.id,
    provider: item.provider,
    coverage: item.coverage,
    startsOn: item.starts_on,
    endsOn: item.ends_on,
    registrationNumber: item.registration_number,
    terms: item.terms,
    state: warrantyState({ startsOn: item.starts_on, endsOn: item.ends_on }, today),
    claims: claimRows.rows
      .filter((claim) => claim.warranty_id === item.id)
      .map((claim) => ({
        id: claim.id,
        claimedOn: claim.claimed_on,
        status: claim.status,
        amount: claim.amount === null ? null : decimalToCents(claim.amount),
        note: claim.note,
        workOrder: staff && claim.work_order_id && claim.work_order_reference ? { id: claim.work_order_id, reference: claim.work_order_reference, title: claim.work_order_title ?? claim.work_order_reference } : null,
      })),
  }));

  const events = await tx.execute<{ id: string; event_type: AssetEventType; from_value: string | null; to_value: string | null; body: string | null; actor_name: string | null; created_at: Date | string }>(sql`
    select e.id, e.event_type, e.from_value, e.to_value, e.body, up.display_name as actor_name, e.created_at
    from assets.asset_events e left join identity.user_profiles up on up.user_id = e.actor_user_id
    where e.asset_id = ${assetId}::uuid order by e.created_at desc, e.id limit 100`);
  const replaces = await tx.execute<{ id: string; reference: string; name: string }>(sql`
    select a.id, a.reference, a.name from assets.assets a where a.replaced_by_id = ${assetId}::uuid order by a.retired_on desc`);
  // Owners don't see draft work orders anywhere; the history link is staff-only.
  const workOrders = staff
    ? (
        await tx.execute<{ id: string; reference: string; title: string; status: string; created_at: Date | string }>(sql`
          select w.id, w.reference, w.title, w.status, w.created_at from assets.work_order_assets l
          join maintenance.work_orders w on w.id = l.work_order_id
          where l.asset_id = ${assetId}::uuid and l.removed_at is null
          order by w.created_at desc limit 50`)
      ).rows
    : [];

  return {
    ...toListItem(row, today),
    unitId: row.unit_id,
    manufacturer: row.manufacturer,
    model: row.model,
    serialNumber: row.serial_number,
    purchaseCost: row.purchase_cost === null ? null : decimalToCents(row.purchase_cost),
    installer: row.installer,
    expectedLifeYears: row.expected_life_years,
    replacementCost: row.replacement_cost === null ? null : decimalToCents(row.replacement_cost),
    currency: row.currency,
    notes: staff ? row.notes : null,
    retiredOn: row.retired_on,
    replacedBy: row.replaced_by_id && row.replaced_by_reference && row.replaced_by_name ? { id: row.replaced_by_id, reference: row.replaced_by_reference, name: row.replaced_by_name } : null,
    replaces: replaces.rows,
    rowVersion: row.row_version,
    plan:
      row.planned_year !== null && row.plan_confidence && row.plan_created_at
        ? {
            year: row.planned_year,
            estimate: row.plan_estimate === null ? null : decimalToCents(row.plan_estimate),
            confidence: row.plan_confidence,
            note: staff ? row.plan_note : null,
            createdAt: new Date(row.plan_created_at),
          }
        : null,
    warranties,
    events: events.rows.map((event) => ({
      id: event.id,
      eventType: event.event_type,
      fromValue: event.from_value,
      toValue: event.to_value,
      body: staff ? event.body : null,
      actorName: event.actor_name,
      createdAt: new Date(event.created_at),
    })),
    workOrders: workOrders.map((item) => ({ id: item.id, reference: item.reference, title: item.title, status: item.status, createdAt: new Date(item.created_at) })),
    photos: (await linkedPhotos(tx, "assets.asset_files", "asset_id", sql`l.asset_id = ${assetId}::uuid`)).map((photo) => ({ id: photo.id, width: photo.width, height: photo.height })),
    canManage: staff && canManageAssetsAt(context, row.property_id),
  };
}

/** Properties in the caller's asset scope, for the property filter. */
export async function assetProperties(tx: Transaction, context: AccessContext, portal: AssetPortal): Promise<{ id: string; name: string }[]> {
  const scope = viewScope(context, portal);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; name: string }>(sql`
    select p.id, p.name from portfolio.properties p where p.archived_at is null and ${scopeCondition(scope, sql`p.id`)} order by p.name`);
  return result.rows;
}

export interface AssetLocationOption {
  value: string;
  label: string;
  propertyId: string;
}

/** Properties and units where the caller may add or move assets: "p:<id>" or "u:<id>". */
export async function assetLocations(tx: Transaction, context: AccessContext): Promise<AssetLocationOption[]> {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "asset.manage");
  if (!filter.all && filter.propertyIds.size === 0) return [];
  const result = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number
    from portfolio.properties p left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null ${filter.all ? sql`` : sql`and p.id = any(${uuidArray(filter.propertyIds)}::uuid[])`}
    order by p.name, u.unit_number nulls first`);
  const options: AssetLocationOption[] = [];
  const seen = new Set<string>();
  for (const row of result.rows) {
    if (!seen.has(row.property_id)) {
      seen.add(row.property_id);
      options.push({ value: `p:${row.property_id}`, label: row.property_name, propertyId: row.property_id });
    }
    if (row.unit_id) options.push({ value: `u:${row.unit_id}`, label: `${row.property_name} · ${row.unit_number}`, propertyId: row.property_id });
  }
  return options;
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : null));
const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : null))
  .refine((value) => value === null || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))));
/** Blank is null; text that isn't an amount becomes -1 so the pipe rejects it. */
export const optionalMoney = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? (parseCents(value) ?? -1) : null))
  .pipe(z.number().int().nonnegative().nullable());
export const optionalLife = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? Number(value) : null))
  .pipe(z.number().int().min(1).max(100).nullable());

export const assetInput = z.object({
  location: z.string().trim().regex(/^[pu]:[0-9a-f-]{36}$/i),
  spot: optionalText(120),
  category: z.enum(ASSET_CATEGORIES),
  name: z.string().trim().min(1).max(120),
  manufacturer: optionalText(120),
  model: optionalText(120),
  serialNumber: optionalText(120),
  installedOn: optionalDate,
  purchaseCost: optionalMoney,
  installer: optionalText(200),
  condition: z.enum(ASSET_CONDITIONS),
  status: z.enum(["in_service", "out_of_service"]),
  expectedLifeYears: optionalLife,
  replacementCost: optionalMoney,
  notes: optionalText(4000),
});

const ASSET_MESSAGES: Record<string, string> = {
  location: "Choose where it is.",
  category: "Choose a category.",
  name: "Enter a name.",
  installedOn: "Enter a valid install date.",
  purchaseCost: "Enter amounts like 1250.00.",
  replacementCost: "Enter amounts like 1250.00.",
  expectedLifeYears: "Enter a life of 1 to 100 years.",
  condition: "Choose a condition.",
  status: "Choose a status.",
};

function parseAsset(raw: unknown) {
  const parsed = assetInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(ASSET_MESSAGES[field] ?? "Check the asset details.", { field });
  }
  return parsed.data;
}

/** Resolves "p:<id>" / "u:<id>" to a property (and unit) the caller may manage assets at. */
async function resolveLocation(tx: Transaction, context: AccessContext, value: string): Promise<{ propertyId: string; unitId: string | null; label: string }> {
  const [kind, id] = value.split(":") as ["p" | "u", string];
  const found =
    kind === "u"
      ? await tx.execute<{ property_id: string; unit_id: string | null; label: string }>(sql`
          select u.property_id, u.id as unit_id, p.name || ' · ' || u.unit_number as label from portfolio.units u join portfolio.properties p on p.id = u.property_id
          where u.id = ${id}::uuid and u.archived_at is null and p.archived_at is null`)
      : await tx.execute<{ property_id: string; unit_id: string | null; label: string }>(sql`
          select p.id as property_id, null::uuid as unit_id, p.name as label from portfolio.properties p where p.id = ${id}::uuid and p.archived_at is null`);
  const row = found.rows[0];
  if (!row || !canManageAssetsAt(context, row.property_id)) throw validationFailed("Choose where it is.", { field: "location" });
  return { propertyId: row.property_id, unitId: row.unit_id, label: row.label };
}

async function assetEvent(
  tx: Transaction,
  context: AccessContext,
  assetId: string,
  event: { eventType: AssetEventType; fromValue?: string | null; toValue?: string | null; body?: string | null },
): Promise<void> {
  await tx.execute(sql`
    insert into assets.asset_events (organization_id, asset_id, event_type, from_value, to_value, body, actor_user_id)
    values (${context.organization.id}::uuid, ${assetId}::uuid, ${event.eventType}, ${event.fromValue?.slice(0, 300) ?? null}, ${event.toValue?.slice(0, 300) ?? null},
      ${event.body?.slice(0, 2000) ?? null}, ${context.userId}::uuid)`);
}

async function audit(tx: Transaction, context: AccessContext, action: string, resourceId: string, details: Record<string, unknown> = {}): Promise<void> {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType: "asset", resourceId, outcome: "success", details });
}

const money = (cents: number | null) => (cents === null ? null : centsToDecimal(cents));

export async function createAsset(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  if (!canAddAssets(context)) throw forbidden();
  const input = parseAsset(raw);
  const place = await resolveLocation(tx, context, input.location);
  if (input.manufacturer && input.model && (input.expectedLifeYears === null || input.replacementCost === null)) {
    // A blank life or replacement cost comes from the shared model, when there is one.
    const found = await tx.execute<{ expected_life_years: number | null; replacement_cost: string | null }>(sql`
      select m.expected_life_years, m.replacement_cost::text as replacement_cost from assets.asset_models m
      where lower(btrim(m.manufacturer)) = lower(btrim(${input.manufacturer})) and lower(btrim(m.model)) = lower(btrim(${input.model})) limit 1`);
    const shared = found.rows[0];
    if (shared) {
      input.expectedLifeYears ??= shared.expected_life_years;
      if (input.replacementCost === null && shared.replacement_cost !== null) input.replacementCost = decimalToCents(shared.replacement_cost);
    }
  }
  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'AST') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate an asset reference");
  const created = await tx.execute<{ id: string }>(sql`
    insert into assets.assets (organization_id, reference, property_id, unit_id, location, category, name, manufacturer, model, serial_number, installed_on,
      purchase_cost, installer, condition, status, expected_life_years, replacement_cost, currency, notes, created_by, updated_by)
    values (${context.organization.id}::uuid, ${reference}, ${place.propertyId}::uuid, ${place.unitId}::uuid, ${input.spot}, ${input.category}, ${input.name},
      ${input.manufacturer}, ${input.model}, ${input.serialNumber}, ${input.installedOn}::date, ${money(input.purchaseCost)}::numeric, ${input.installer},
      ${input.condition}, ${input.status}, ${input.expectedLifeYears}::int, ${money(input.replacementCost)}::numeric, ${context.organization.currency}, ${input.notes},
      ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = created.rows[0]!.id;
  await assetEvent(tx, context, id, { eventType: "created", toValue: [place.label, input.spot].filter(Boolean).join(" · ") });
  await audit(tx, context, "asset.created", id, { reference });
  return { id, reference };
}

type LockedAsset = {
  id: string;
  property_id: string;
  unit_id: string | null;
  location: string | null;
  condition: AssetCondition;
  status: AssetStatus;
  row_version: number;
  place: string;
};

async function lockAsset(tx: Transaction, context: AccessContext, assetId: string, rowVersion?: number): Promise<LockedAsset> {
  if (!isUuid(assetId)) throw notFoundError();
  const found = await tx.execute<LockedAsset>(sql`
    select a.id, a.property_id, a.unit_id, a.location, a.condition, a.status, a.row_version,
      p.name || coalesce(' · ' || u.unit_number, '') as place
    from assets.assets a join portfolio.properties p on p.id = a.property_id left join portfolio.units u on u.id = a.unit_id
    where a.id = ${assetId}::uuid for update of a`);
  const row = found.rows[0];
  if (!row || accessBasis(context, "asset.view", property(row.property_id)) !== "staff") throw notFoundError();
  if (!canManageAssetsAt(context, row.property_id)) throw forbidden();
  if (rowVersion !== undefined && row.row_version !== rowVersion) throw new AppError("version_conflict", "This asset changed. Refresh the page.");
  return row;
}

export async function updateAsset(tx: Transaction, context: AccessContext, assetId: string, raw: unknown, rowVersion: number): Promise<void> {
  const current = await lockAsset(tx, context, assetId, rowVersion);
  if (current.status === "retired") throw new AppError("conflict", "This asset is retired.");
  const input = parseAsset(raw);
  const place = await resolveLocation(tx, context, input.location);
  // An asset stays at its property; moving between properties is a new asset (history stays with each).
  if (place.propertyId !== current.property_id) throw validationFailed("Assets can't move to another property.", { field: "location" });
  await tx.execute(sql`
    update assets.assets set unit_id = ${place.unitId}::uuid, location = ${input.spot}, category = ${input.category}, name = ${input.name},
      manufacturer = ${input.manufacturer}, model = ${input.model}, serial_number = ${input.serialNumber}, installed_on = ${input.installedOn}::date,
      purchase_cost = ${money(input.purchaseCost)}::numeric, installer = ${input.installer}, condition = ${input.condition}, status = ${input.status},
      expected_life_years = ${input.expectedLifeYears}::int, replacement_cost = ${money(input.replacementCost)}::numeric, notes = ${input.notes},
      updated_by = ${context.userId}::uuid
    where id = ${assetId}::uuid`);
  const from = [current.place, current.location].filter(Boolean).join(" · ");
  const to = [place.label, input.spot].filter(Boolean).join(" · ");
  if (from !== to) await assetEvent(tx, context, assetId, { eventType: "moved", fromValue: from, toValue: to });
  if (current.condition !== input.condition) await assetEvent(tx, context, assetId, { eventType: "condition_changed", fromValue: current.condition, toValue: input.condition });
  if (current.status !== input.status) await assetEvent(tx, context, assetId, { eventType: "status_changed", fromValue: current.status, toValue: input.status });
  if (from === to && current.condition === input.condition && current.status === input.status) await assetEvent(tx, context, assetId, { eventType: "updated" });
  await audit(tx, context, "asset.updated", assetId);
}

const retireInput = z.object({
  assetId: z.uuid(),
  rowVersion: z.number().int(),
  retiredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  replacedById: z
    .string()
    .optional()
    .transform((value) => (value ? value : null))
    .pipe(z.uuid().nullable()),
  note: z.string().trim().min(1).max(2000),
});

/** Retires an asset, optionally naming the asset that replaced it (at the same property). */
export async function retireAsset(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = retireInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "note" ? "Give the reason." : field === "retiredOn" ? "Enter the retirement date." : "Check the details.", { field });
  }
  const input = parsed.data;
  const current = await lockAsset(tx, context, input.assetId, input.rowVersion);
  if (current.status === "retired") throw new AppError("conflict", "This asset is already retired.");
  if (input.retiredOn > localToday(context.organization.timezone)) throw validationFailed("The date can't be in the future.", { field: "retiredOn" });
  let replacement: { reference: string } | null = null;
  if (input.replacedById) {
    if (input.replacedById === input.assetId) throw validationFailed("Choose another asset.", { field: "replacedById" });
    const found = await tx.execute<{ reference: string; property_id: string; status: string }>(sql`
      select reference, property_id, status from assets.assets where id = ${input.replacedById}::uuid`);
    const row = found.rows[0];
    if (!row || row.property_id !== current.property_id || row.status === "retired") throw validationFailed("Choose a current asset at this property.", { field: "replacedById" });
    replacement = { reference: row.reference };
  }
  await tx.execute(sql`
    update assets.assets set status = 'retired', retired_on = ${input.retiredOn}::date, replaced_by_id = ${input.replacedById}::uuid, updated_by = ${context.userId}::uuid
    where id = ${input.assetId}::uuid`);
  await assetEvent(tx, context, input.assetId, { eventType: "retired", fromValue: current.status, toValue: replacement?.reference ?? null, body: input.note });
  await audit(tx, context, "asset.retired", input.assetId, { replacedBy: input.replacedById });
}

/** Other current assets at the same property, for "Replaced By". */
export async function replacementOptions(tx: Transaction, context: AccessContext, assetId: string): Promise<{ id: string; label: string }[]> {
  if (!isUuid(assetId)) return [];
  const result = await tx.execute<{ id: string; reference: string; name: string; property_id: string }>(sql`
    select o.id, o.reference, o.name, o.property_id from assets.assets a join assets.assets o on o.property_id = a.property_id and o.id <> a.id
    where a.id = ${assetId}::uuid and o.status <> 'retired' order by o.created_at desc limit 100`);
  return result.rows.filter((row) => canManageAssetsAt(context, row.property_id)).map((row) => ({ id: row.id, label: `${row.reference} · ${row.name}` }));
}

const planInput = z.object({
  assetId: z.uuid(),
  plannedYear: z.string().trim().regex(/^\d{4}$/).transform(Number),
  estimate: optionalMoney,
  confidence: z.enum(REPLACEMENT_CONFIDENCES),
  note: optionalText(2000),
});

/** Records a new replacement plan (year, estimate, confidence); earlier plans stay as history. Never retires anything. */
export async function planReplacement(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = planInput.safeParse(raw);
  const thisYear = Number(localToday(context.organization.timezone).slice(0, 4));
  const yearMessage = `Enter a year from ${thisYear} to ${thisYear + 50}.`;
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    const messages: Record<string, string> = { plannedYear: yearMessage, estimate: "Enter amounts like 1250.00.", confidence: "Choose a confidence." };
    throw validationFailed(messages[field] ?? "Check the plan.", { field });
  }
  const input = parsed.data;
  if (input.plannedYear < thisYear || input.plannedYear > thisYear + 50) throw validationFailed(yearMessage, { field: "plannedYear" });
  const current = await lockAsset(tx, context, input.assetId);
  if (current.status === "retired") throw new AppError("conflict", "This asset is retired.");
  const previous = await tx.execute<{ planned_year: number }>(sql`
    select planned_year from assets.replacement_plans where asset_id = ${input.assetId}::uuid order by created_at desc, id desc limit 1`);
  await tx.execute(sql`
    insert into assets.replacement_plans (organization_id, asset_id, planned_year, estimate, confidence, note, created_by)
    values (${context.organization.id}::uuid, ${input.assetId}::uuid, ${input.plannedYear}::int, ${money(input.estimate)}::numeric, ${input.confidence}, ${input.note},
      ${context.userId}::uuid)`);
  const fromYear = previous.rows[0]?.planned_year;
  await assetEvent(tx, context, input.assetId, {
    eventType: "replacement_planned",
    fromValue: fromYear === undefined ? null : String(fromYear),
    toValue: String(input.plannedYear),
    body: input.note,
  });
  await audit(tx, context, "asset.replacement_planned", input.assetId, { year: input.plannedYear, confidence: input.confidence });
}

// ---------------------------------------------------------------------------
// Warranties and claims
// ---------------------------------------------------------------------------

const warrantyInput = z.object({
  assetId: z.uuid(),
  provider: z.string().trim().min(1).max(200),
  coverage: z.enum(WARRANTY_COVERAGES),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  registrationNumber: optionalText(120),
  terms: optionalText(4000),
});

export async function addWarranty(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const parsed = warrantyInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    const messages: Record<string, string> = { provider: "Enter the provider.", coverage: "Choose the coverage.", startsOn: "Enter the start date.", endsOn: "Enter the end date." };
    throw validationFailed(messages[field] ?? "Check the warranty details.", { field });
  }
  const input = parsed.data;
  if (input.endsOn < input.startsOn) throw validationFailed("The end date can't be before the start.", { field: "endsOn" });
  await lockAsset(tx, context, input.assetId);
  const created = await tx.execute<{ id: string }>(sql`
    insert into assets.warranties (organization_id, asset_id, provider, coverage, starts_on, ends_on, registration_number, terms, created_by)
    values (${context.organization.id}::uuid, ${input.assetId}::uuid, ${input.provider}, ${input.coverage}, ${input.startsOn}::date, ${input.endsOn}::date,
      ${input.registrationNumber}, ${input.terms}, ${context.userId}::uuid)
    returning id`);
  const id = created.rows[0]!.id;
  await assetEvent(tx, context, input.assetId, { eventType: "warranty_added", toValue: `${input.provider} · ${input.startsOn} to ${input.endsOn}` });
  await audit(tx, context, "asset.warranty_added", input.assetId, { warrantyId: id });
  return { id };
}

const claimInput = z.object({
  warrantyId: z.uuid(),
  claimedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workOrderId: z
    .string()
    .optional()
    .transform((value) => (value ? value : null))
    .pipe(z.uuid().nullable()),
  amount: z.string().optional(),
  note: optionalText(2000),
});

async function warrantyAsset(tx: Transaction, warrantyId: string): Promise<{ asset_id: string; provider: string } | null> {
  const found = await tx.execute<{ asset_id: string; provider: string }>(sql`select asset_id, provider from assets.warranties where id = ${warrantyId}::uuid`);
  return found.rows[0] ?? null;
}

export async function addClaim(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const parsed = claimInput.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error.issues[0]?.path[0] === "claimedOn" ? "Enter the claim date." : "Check the claim details.");
  const input = parsed.data;
  const amount = input.amount ? parseCents(input.amount) : null;
  if (input.amount && amount === null) throw validationFailed("Enter amounts like 1250.00.", { field: "amount" });
  const warranty = await warrantyAsset(tx, input.warrantyId);
  if (!warranty) throw notFoundError();
  const asset = await lockAsset(tx, context, warranty.asset_id);
  if (input.workOrderId) {
    const linked = await tx.execute(sql`
      select 1 from maintenance.work_orders w where w.id = ${input.workOrderId}::uuid and w.property_id = ${asset.property_id}::uuid`);
    if (linked.rows.length === 0) throw validationFailed("Choose a work order at this property.", { field: "workOrderId" });
  }
  const created = await tx.execute<{ id: string }>(sql`
    insert into assets.warranty_claims (organization_id, warranty_id, work_order_id, claimed_on, amount, note, created_by, updated_by)
    values (${context.organization.id}::uuid, ${input.warrantyId}::uuid, ${input.workOrderId}::uuid, ${input.claimedOn}::date, ${money(amount)}::numeric, ${input.note},
      ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = created.rows[0]!.id;
  await assetEvent(tx, context, warranty.asset_id, { eventType: "claim_added", toValue: warranty.provider, body: input.note });
  await audit(tx, context, "asset.claim_added", warranty.asset_id, { claimId: id });
  return { id };
}

const claimUpdate = z.object({ claimId: z.uuid(), status: z.enum(CLAIM_STATUSES), amount: z.string().optional() });

export async function updateClaim(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = claimUpdate.safeParse(raw);
  if (!parsed.success) throw validationFailed("Choose a status.", { field: "status" });
  const input = parsed.data;
  const amount = input.amount ? parseCents(input.amount) : null;
  if (input.amount && amount === null) throw validationFailed("Enter amounts like 1250.00.", { field: "amount" });
  const found = await tx.execute<{ warranty_id: string; status: ClaimStatus }>(sql`select warranty_id, status from assets.warranty_claims where id = ${input.claimId}::uuid`);
  const claim = found.rows[0];
  if (!claim) throw notFoundError();
  const warranty = await warrantyAsset(tx, claim.warranty_id);
  if (!warranty) throw notFoundError();
  await lockAsset(tx, context, warranty.asset_id);
  await tx.execute(sql`
    update assets.warranty_claims set status = ${input.status}, amount = coalesce(${money(amount)}::numeric, amount), updated_by = ${context.userId}::uuid, updated_at = now()
    where id = ${input.claimId}::uuid`);
  if (claim.status !== input.status) await assetEvent(tx, context, warranty.asset_id, { eventType: "claim_updated", fromValue: claim.status, toValue: input.status });
  await audit(tx, context, "asset.claim_updated", warranty.asset_id, { claimId: input.claimId, status: input.status });
}

// ---------------------------------------------------------------------------
// Work order links
// ---------------------------------------------------------------------------

export interface WorkOrderAssetView {
  id: string;
  reference: string;
  name: string;
  location: string;
  warranty: { state: WarrantyState; endsOn: string | null; provider: string | null; coverage: WarrantyCoverage | null };
}

export interface WorkOrderAssets {
  linked: WorkOrderAssetView[];
  options: { id: string; label: string }[];
  canManage: boolean;
}

/** Assets linked to a work order (staff), with the warranty that may cover the work, and those that could be linked. */
export async function workOrderAssets(tx: Transaction, context: AccessContext, workOrder: { id: string; propertyId: string; unitId: string | null }): Promise<WorkOrderAssets | null> {
  if (accessBasis(context, "asset.view", property(workOrder.propertyId)) !== "staff") return null;
  const today = localToday(context.organization.timezone);
  const linked = await tx.execute<{ id: string; reference: string; name: string; place: string; starts_on: string | null; ends_on: string | null; provider: string | null; coverage: WarrantyCoverage | null }>(sql`
    select a.id, a.reference, a.name, concat_ws(' · ', u.unit_number, a.location) as place, wa.starts_on, wa.ends_on, wa.provider, wa.coverage
    from assets.work_order_assets l
    join assets.assets a on a.id = l.asset_id
    left join portfolio.units u on u.id = a.unit_id
    left join lateral (
      select w.starts_on::text as starts_on, w.ends_on::text as ends_on, w.provider, w.coverage from assets.warranties w where w.asset_id = a.id
      order by (w.starts_on <= ${today}::date and w.ends_on >= ${today}::date) desc, w.ends_on desc limit 1
    ) wa on true
    where l.work_order_id = ${workOrder.id}::uuid and l.removed_at is null
    order by a.name`);
  const canManage = canManageAssetsAt(context, workOrder.propertyId);
  const options = canManage
    ? (
        await tx.execute<{ id: string; reference: string; name: string; unit_number: string | null }>(sql`
          select a.id, a.reference, a.name, u.unit_number from assets.assets a left join portfolio.units u on u.id = a.unit_id
          where a.property_id = ${workOrder.propertyId}::uuid and a.status <> 'retired'
            ${workOrder.unitId ? sql`and (a.unit_id is null or a.unit_id = ${workOrder.unitId}::uuid)` : sql``}
            and not exists (select 1 from assets.work_order_assets l where l.work_order_id = ${workOrder.id}::uuid and l.asset_id = a.id and l.removed_at is null)
          order by a.name limit 200`)
      ).rows.map((row) => ({ id: row.id, label: [row.reference, row.name, row.unit_number].filter(Boolean).join(" · ") }))
    : [];
  return {
    linked: linked.rows.map((row) => {
      const warranty = row.starts_on && row.ends_on ? { startsOn: row.starts_on, endsOn: row.ends_on } : null;
      return {
        id: row.id,
        reference: row.reference,
        name: row.name,
        location: row.place,
        warranty: { state: warrantyState(warranty, today), endsOn: row.ends_on, provider: row.provider, coverage: row.coverage },
      };
    }),
    options,
    canManage,
  };
}

export interface CoveringWarranty {
  assetId: string;
  assetName: string;
  state: WarrantyState;
  provider: string;
  coverage: WarrantyCoverage;
  endsOn: string;
}

/**
 * Warranties in force today on the assets linked to some work orders at one
 * property, so whoever approves or pays sees possible coverage first (spec 10).
 * Staff and owners only, like the asset register.
 */
export async function coveringWarranties(tx: Transaction, context: AccessContext, propertyId: string, workOrderIds: string[]): Promise<CoveringWarranty[]> {
  if (workOrderIds.length === 0) return [];
  const basis = accessBasis(context, "asset.view", property(propertyId));
  if (basis !== "staff" && basis !== "owner") return [];
  const today = localToday(context.organization.timezone);
  const ids = sql.join(
    workOrderIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const found = await tx.execute<{ asset_id: string; name: string; provider: string; coverage: WarrantyCoverage; starts_on: string; ends_on: string }>(sql`
    select distinct on (a.id) a.id as asset_id, a.name, w.provider, w.coverage, w.starts_on::text as starts_on, w.ends_on::text as ends_on
    from assets.work_order_assets l
    join assets.assets a on a.id = l.asset_id
    join assets.warranties w on w.asset_id = a.id
    where l.work_order_id in (${ids}) and l.removed_at is null and a.property_id = ${propertyId}::uuid
      and w.starts_on <= ${today}::date and w.ends_on >= ${today}::date
    order by a.id, w.ends_on desc`);
  return found.rows
    .map((row) => ({
      assetId: row.asset_id,
      assetName: row.name,
      state: warrantyState({ startsOn: row.starts_on, endsOn: row.ends_on }, today),
      provider: row.provider,
      coverage: row.coverage,
      endsOn: row.ends_on,
    }))
    .sort((a, b) => a.assetName.localeCompare(b.assetName));
}

const linkInput = z.object({ workOrderId: z.uuid(), assetId: z.uuid() });

async function linkTarget(tx: Transaction, context: AccessContext, raw: unknown) {
  const parsed = linkInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Choose an asset.", { field: "assetId" });
  const { workOrderId, assetId } = parsed.data;
  const found = await tx.execute<{ property_id: string; reference: string; asset_property_id: string | null; asset_status: string | null }>(sql`
    select w.property_id, w.reference, a.property_id as asset_property_id, a.status as asset_status
    from maintenance.work_orders w left join assets.assets a on a.id = ${assetId}::uuid
    where w.id = ${workOrderId}::uuid`);
  const row = found.rows[0];
  if (!row || accessBasis(context, "work_order.view", property(row.property_id)) !== "staff") throw notFoundError();
  if (!canManageAssetsAt(context, row.property_id)) throw forbidden();
  if (row.asset_property_id !== row.property_id) throw validationFailed("Choose an asset at this property.", { field: "assetId" });
  return { workOrderId, assetId, reference: row.reference, assetStatus: row.asset_status };
}

export async function linkAsset(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const target = await linkTarget(tx, context, raw);
  if (target.assetStatus === "retired") throw validationFailed("This asset is retired.", { field: "assetId" });
  const inserted = await tx.execute(sql`
    insert into assets.work_order_assets (organization_id, work_order_id, asset_id, created_by)
    values (${context.organization.id}::uuid, ${target.workOrderId}::uuid, ${target.assetId}::uuid, ${context.userId}::uuid)
    on conflict do nothing`);
  if ((inserted.rowCount ?? 0) === 0) return;
  await assetEvent(tx, context, target.assetId, { eventType: "linked", toValue: target.reference });
  await audit(tx, context, "asset.linked", target.assetId, { workOrderId: target.workOrderId });
}

export async function unlinkAsset(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const target = await linkTarget(tx, context, raw);
  const updated = await tx.execute(sql`
    update assets.work_order_assets set removed_at = now(), removed_by = ${context.userId}::uuid
    where work_order_id = ${target.workOrderId}::uuid and asset_id = ${target.assetId}::uuid and removed_at is null`);
  if ((updated.rowCount ?? 0) === 0) return;
  await assetEvent(tx, context, target.assetId, { eventType: "unlinked", fromValue: target.reference });
  await audit(tx, context, "asset.unlinked", target.assetId, { workOrderId: target.workOrderId });
}

export const MAX_PHOTOS_PER_ASSET = 30;

/** Adds photos to an asset (staff who may manage it). */
export async function addAssetPhotos(tx: Transaction, context: AccessContext, assetId: string, photos: ProcessedPhoto[]): Promise<number> {
  if (photos.length === 0) return 0;
  const asset = await lockAsset(tx, context, assetId);
  const existing = await tx.execute<{ count: number }>(sql`select count(*)::int as count from assets.asset_files where asset_id = ${asset.id}::uuid`);
  if ((existing.rows[0]?.count ?? 0) + photos.length > MAX_PHOTOS_PER_ASSET) throw new AppError("conflict", `Assets can have up to ${MAX_PHOTOS_PER_ASSET} photos.`);
  for (const fileId of await storePhotos(tx, context, photos)) {
    await tx.execute(sql`
      insert into assets.asset_files (organization_id, asset_id, file_id, created_by)
      values (${context.organization.id}::uuid, ${asset.id}::uuid, ${fileId}::uuid, ${context.userId}::uuid)`);
  }
  await audit(tx, context, "asset.photos_added", asset.id, { count: photos.length });
  return photos.length;
}

/** The storage key of an asset photo the caller may see (staff or owner of its property), or null. */
export async function assetPhotoKey(tx: Transaction, context: AccessContext, fileId: string, size: "full" | "thumb"): Promise<string | null> {
  if (!isUuid(fileId)) return null;
  const found = await tx.execute<{ storage_key: string; thumbnail_key: string | null; property_id: string }>(sql`
    select f.storage_key, f.thumbnail_key, a.property_id
    from assets.asset_files l join documents.files f on f.id = l.file_id join assets.assets a on a.id = l.asset_id
    where l.file_id = ${fileId}::uuid`);
  const row = found.rows[0];
  if (!row) return null;
  return viewBasis(context, "manager", row.property_id) || viewBasis(context, "landlord", row.property_id) ? photoKey(row, size) : null;
}
