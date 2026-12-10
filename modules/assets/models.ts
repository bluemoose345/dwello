import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, holdsAsStaff, ORGANIZATION_TARGET, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { centsToDecimal, decimalToCents } from "@/modules/finance/money";
import { ASSET_CATEGORIES } from "@/modules/assets/schema";
import { optionalLife, optionalMoney, optionalText, scopeCondition, viewScope, type AssetCategory, type AssetCondition, type AssetStatus } from "@/modules/assets/service";

/**
 * Shared model specifications (spec 10). A model is one manufacturer and
 * model number, organization-wide: its specifications, expected life,
 * replacement cost and manuals (documents filed against the model). Assets
 * belong to a model by having the same manufacturer and model text, case and
 * spacing ignored, so nothing on an asset has to be relinked. Staff with
 * asset.view anywhere see the models; organization-wide asset.manage changes
 * them. The assets listed under a model are only those in the viewer's scope.
 */

export interface ModelListItem {
  id: string;
  category: AssetCategory;
  manufacturer: string;
  model: string;
  expectedLifeYears: number | null;
  replacementCost: number | null;
  /** Current assets of this model the viewer can see. */
  assetCount: number;
}

export interface ModelAsset {
  id: string;
  reference: string;
  name: string;
  propertyName: string;
  unitNumber: string | null;
  location: string | null;
  condition: AssetCondition;
  status: AssetStatus;
}

export interface ModelDetail extends ModelListItem {
  specifications: string | null;
  currency: string;
  rowVersion: number;
  assets: ModelAsset[];
  canManage: boolean;
}

const isUuid = (value: unknown): value is string => typeof value === "string" && z.uuid().safeParse(value).success;
const same = (left: SQL, right: SQL) => sql`lower(btrim(${left})) = lower(btrim(${right}))`;
const matchesModel = sql`${same(sql`a.manufacturer`, sql`m.manufacturer`)} and ${same(sql`a.model`, sql`m.model`)}`;

export function canViewModels(context: AccessContext): boolean {
  return holdsAsStaff(context, "asset.view");
}

export function canManageModels(context: AccessContext): boolean {
  return accessBasis(context, "asset.manage", ORGANIZATION_TARGET) === "staff";
}

/** Assets the viewer may see as staff; false when none. */
function staffAssets(context: AccessContext): SQL {
  const scope = viewScope(context, "manager");
  return scope ? scopeCondition(scope, sql`a.property_id`) : sql`false`;
}

type ModelRow = {
  id: string;
  category: AssetCategory;
  manufacturer: string;
  model: string;
  expected_life_years: number | null;
  replacement_cost: string | null;
  asset_count: number;
};

const toListItem = (row: ModelRow): ModelListItem => ({
  id: row.id,
  category: row.category,
  manufacturer: row.manufacturer,
  model: row.model,
  expectedLifeYears: row.expected_life_years,
  replacementCost: row.replacement_cost === null ? null : decimalToCents(row.replacement_cost),
  assetCount: row.asset_count,
});

const modelColumns = (context: AccessContext) => sql`
  m.id, m.category, m.manufacturer, m.model, m.expected_life_years, m.replacement_cost::text as replacement_cost,
  (select count(*)::int from assets.assets a where a.status <> 'retired' and ${matchesModel} and ${staffAssets(context)}) as asset_count`;

export async function listModels(tx: Transaction, context: AccessContext, filter: { category?: string } = {}): Promise<ModelListItem[]> {
  if (!canViewModels(context)) return [];
  const category = filter.category && (ASSET_CATEGORIES as readonly string[]).includes(filter.category) ? filter.category : null;
  const result = await tx.execute<ModelRow>(sql`
    select ${modelColumns(context)}
    from assets.asset_models m
    ${category ? sql`where m.category = ${category}` : sql``}
    order by lower(m.manufacturer), lower(m.model)
    limit 500`);
  return result.rows.map(toListItem);
}

export async function getModel(tx: Transaction, context: AccessContext, modelId: string): Promise<ModelDetail | null> {
  if (!isUuid(modelId) || !canViewModels(context)) return null;
  const found = await tx.execute<ModelRow & { specifications: string | null; currency: string; row_version: number }>(sql`
    select ${modelColumns(context)}, m.specifications, m.currency, m.row_version
    from assets.asset_models m where m.id = ${modelId}::uuid`);
  const row = found.rows[0];
  if (!row) return null;
  const assets = await tx.execute<{
    id: string;
    reference: string;
    name: string;
    property_name: string;
    unit_number: string | null;
    location: string | null;
    condition: AssetCondition;
    status: AssetStatus;
  }>(sql`
    select a.id, a.reference, a.name, p.name as property_name, u.unit_number, a.location, a.condition, a.status
    from assets.asset_models m
    join assets.assets a on ${matchesModel}
    join portfolio.properties p on p.id = a.property_id
    left join portfolio.units u on u.id = a.unit_id
    where m.id = ${modelId}::uuid and a.status <> 'retired' and ${staffAssets(context)}
    order by p.name, u.unit_number nulls first, a.name
    limit 200`);
  return {
    ...toListItem(row),
    specifications: row.specifications,
    currency: row.currency,
    rowVersion: row.row_version,
    assets: assets.rows.map((item) => ({
      id: item.id,
      reference: item.reference,
      name: item.name,
      propertyName: item.property_name,
      unitNumber: item.unit_number,
      location: item.location,
      condition: item.condition,
      status: item.status,
    })),
    canManage: canManageModels(context),
  };
}

/** The model an asset belongs to (same manufacturer and model), for staff. */
export async function modelForAsset(
  tx: Transaction,
  context: AccessContext,
  asset: { manufacturer: string | null; model: string | null },
): Promise<{ id: string; label: string; specifications: string | null } | null> {
  if (!asset.manufacturer || !asset.model || !canViewModels(context)) return null;
  const found = await tx.execute<{ id: string; manufacturer: string; model: string; specifications: string | null }>(sql`
    select m.id, m.manufacturer, m.model, m.specifications from assets.asset_models m
    where ${same(sql`m.manufacturer`, sql`${asset.manufacturer}`)} and ${same(sql`m.model`, sql`${asset.model}`)}
    limit 1`);
  const row = found.rows[0];
  return row ? { id: row.id, label: `${row.manufacturer} ${row.model}`, specifications: row.specifications } : null;
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export const modelInput = z.object({
  category: z.enum(ASSET_CATEGORIES),
  manufacturer: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(120),
  expectedLifeYears: optionalLife,
  replacementCost: optionalMoney,
  specifications: optionalText(4000),
});

const MODEL_MESSAGES: Record<string, string> = {
  category: "Choose a category.",
  manufacturer: "Enter the manufacturer.",
  model: "Enter the model.",
  expectedLifeYears: "Enter a life of 1 to 100 years.",
  replacementCost: "Enter amounts like 1250.00.",
  specifications: "Shorten the specifications.",
};

function parseModel(raw: unknown) {
  const parsed = modelInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(MODEL_MESSAGES[field] ?? "Check the model details.", { field });
  }
  return parsed.data;
}

async function refuseDuplicate(tx: Transaction, input: { manufacturer: string; model: string }, exceptId: string | null): Promise<void> {
  const found = await tx.execute<{ id: string }>(sql`
    select m.id from assets.asset_models m
    where ${same(sql`m.manufacturer`, sql`${input.manufacturer}`)} and ${same(sql`m.model`, sql`${input.model}`)}
      ${exceptId ? sql`and m.id <> ${exceptId}::uuid` : sql``}
    limit 1`);
  if (found.rows[0]) throw validationFailed("This model already exists.", { field: "model" });
}

async function audit(tx: Transaction, context: AccessContext, action: string, resourceId: string, details: Record<string, unknown>): Promise<void> {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType: "asset_model", resourceId, outcome: "success", details });
}

const money = (cents: number | null) => (cents === null ? null : centsToDecimal(cents));

export async function createModel(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  if (!canManageModels(context)) throw forbidden();
  const input = parseModel(raw);
  await refuseDuplicate(tx, input, null);
  const created = await tx.execute<{ id: string }>(sql`
    insert into assets.asset_models (organization_id, category, manufacturer, model, expected_life_years, replacement_cost, currency, specifications, created_by, updated_by)
    values (${context.organization.id}::uuid, ${input.category}, ${input.manufacturer}, ${input.model}, ${input.expectedLifeYears}::int, ${money(input.replacementCost)}::numeric,
      ${context.organization.currency}, ${input.specifications}, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = created.rows[0]!.id;
  await audit(tx, context, "asset_model.created", id, { manufacturer: input.manufacturer, model: input.model });
  return { id };
}

export async function updateModel(tx: Transaction, context: AccessContext, modelId: string, raw: unknown, rowVersion: number): Promise<void> {
  if (!isUuid(modelId)) throw notFoundError();
  if (!canManageModels(context)) {
    if (!canViewModels(context)) throw notFoundError();
    throw forbidden();
  }
  const found = await tx.execute<{ row_version: number }>(sql`select m.row_version from assets.asset_models m where m.id = ${modelId}::uuid for update`);
  const row = found.rows[0];
  if (!row) throw notFoundError();
  if (row.row_version !== rowVersion) throw new AppError("version_conflict", "This model changed. Refresh the page.");
  const input = parseModel(raw);
  await refuseDuplicate(tx, input, modelId);
  await tx.execute(sql`
    update assets.asset_models set category = ${input.category}, manufacturer = ${input.manufacturer}, model = ${input.model},
      expected_life_years = ${input.expectedLifeYears}::int, replacement_cost = ${money(input.replacementCost)}::numeric, specifications = ${input.specifications},
      updated_by = ${context.userId}::uuid
    where id = ${modelId}::uuid`);
  await audit(tx, context, "asset_model.updated", modelId, { manufacturer: input.manufacturer, model: input.model });
}
