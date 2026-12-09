import { and, asc, count, eq, gt, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import {
  accessBasis,
  can,
  propertyFilter,
  unitFilter,
  type AccessBasis,
  type AccessContext,
} from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import { enqueueEvent } from "@/server/outbox/enqueue";
import type { Transaction } from "@/server/db/scope";
import { forbidden, validationFailed } from "@/server/http/errors";
import { occupancies, properties, propertyTypes, units } from "@/modules/portfolio/schema";
import type { CreatePropertyInput } from "@/modules/portfolio/validation";

/**
 * Portfolio service: properties and units. Every function takes the caller's
 * AccessContext and a transaction opened by withScope(), so RLS has already
 * limited rows to the organization; these functions add role, scope and
 * relationship checks and return only the fields the caller may see.
 */

// ---------------------------------------------------------------------------
// Views (field restrictions by access basis)
// ---------------------------------------------------------------------------

export interface PropertyAddress {
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  region: string | null;
  postalCode: string | null;
  countryCode: string;
}

/** What a tenant sees: their building's name and address only. */
export interface OccupantPropertyView extends PropertyAddress {
  basis: "occupant";
  id: string;
  name: string;
}

export interface PropertyView extends PropertyAddress {
  basis: "staff" | "owner";
  id: string;
  reference: string;
  name: string;
  propertyTypeCode: string;
  propertyTypeLabel: string;
  status: string;
  timezone: string | null;
  yearBuilt: number | null;
  floorArea: string | null;
  areaUnit: string | null;
  unitCount: number;
  rowVersion: number;
}

export type AnyPropertyView = PropertyView | OccupantPropertyView;

// Named in full: Drizzle would render ${properties.id} as a bare "id" here,
// which inside this subquery means the unit's own id.
const unitCountSql = sql<number>`(
  select count(*)::int from ${units} u
  where u.property_id = "portfolio"."properties"."id" and u.archived_at is null
)`.as("unit_count");

const propertyColumns = {
  id: properties.id,
  reference: properties.reference,
  name: properties.name,
  propertyTypeCode: properties.propertyTypeCode,
  propertyTypeLabel: propertyTypes.label,
  addressLine1: properties.addressLine1,
  addressLine2: properties.addressLine2,
  city: properties.city,
  region: properties.region,
  postalCode: properties.postalCode,
  countryCode: properties.countryCode,
  status: properties.status,
  timezone: properties.timezone,
  yearBuilt: properties.yearBuilt,
  floorArea: properties.floorArea,
  areaUnit: properties.areaUnit,
  rowVersion: properties.rowVersion,
  unitCount: unitCountSql,
};

function propertyQuery(tx: Transaction) {
  return tx
    .select(propertyColumns)
    .from(properties)
    .innerJoin(propertyTypes, eq(propertyTypes.code, properties.propertyTypeCode));
}

type PropertyRow = Awaited<ReturnType<typeof propertyQuery>>[number];

function toView(row: PropertyRow, basis: AccessBasis): AnyPropertyView {
  const address: PropertyAddress = {
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    region: row.region,
    postalCode: row.postalCode,
    countryCode: row.countryCode,
  };
  if (basis === "occupant") {
    return { basis, id: row.id, name: row.name, ...address };
  }
  return {
    basis,
    id: row.id,
    reference: row.reference,
    name: row.name,
    propertyTypeCode: row.propertyTypeCode,
    propertyTypeLabel: row.propertyTypeLabel,
    status: row.status,
    timezone: row.timezone,
    yearBuilt: row.yearBuilt,
    floorArea: row.floorArea,
    areaUnit: row.areaUnit,
    unitCount: Number(row.unitCount ?? 0),
    rowVersion: row.rowVersion,
    ...address,
  };
}

function today(context: AccessContext): SQL {
  return sql`(now() at time zone ${context.organization.timezone})::date`;
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

export interface PropertyPage {
  items: AnyPropertyView[];
  nextCursor: string | null;
}

export async function listProperties(
  tx: Transaction,
  context: AccessContext,
  options: { limit: number; after?: string },
): Promise<PropertyPage> {
  const filter = propertyFilter(context, "property.view");
  if (!filter.all && filter.propertyIds.size === 0) return { items: [], nextCursor: null };

  const rows = await propertyQuery(tx)
    .where(
      and(
        isNull(properties.archivedAt),
        filter.all ? undefined : inArray(properties.id, [...filter.propertyIds]),
        options.after ? gt(properties.reference, options.after) : undefined,
      ),
    )
    .orderBy(asc(properties.reference))
    .limit(options.limit + 1);

  const page = rows.slice(0, options.limit);
  const items: AnyPropertyView[] = [];
  for (const row of page) {
    const basis = accessBasis(context, "property.view", { kind: "property", propertyId: row.id });
    if (basis) items.push(toView(row, basis));
  }
  const last = page.at(-1);
  return { items, nextCursor: rows.length > options.limit && last ? last.reference : null };
}

export async function getProperty(
  tx: Transaction,
  context: AccessContext,
  propertyId: string,
): Promise<AnyPropertyView | null> {
  const basis = accessBasis(context, "property.view", { kind: "property", propertyId });
  if (!basis) return null;
  const [row] = await propertyQuery(tx).where(and(eq(properties.id, propertyId), isNull(properties.archivedAt)));
  return row ? toView(row, basis) : null;
}

export async function createProperty(
  tx: Transaction,
  context: AccessContext,
  input: CreatePropertyInput,
  meta: { correlationId?: string } = {},
): Promise<PropertyView> {
  if (!can(context, "property.create")) throw forbidden();

  const [type] = await tx
    .select({ code: propertyTypes.code })
    .from(propertyTypes)
    .where(eq(propertyTypes.code, input.propertyTypeCode));
  if (!type) throw validationFailed("Unknown property type.", { field: "propertyTypeCode" });

  const organizationId = context.organization.id;
  const referenceResult = await tx.execute<{ reference: string }>(
    sql`select reference.next_reference(${organizationId}::uuid, 'PROP') as reference`,
  );
  const reference = referenceResult.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate a property reference");

  const [created] = await tx
    .insert(properties)
    .values({
      organizationId,
      reference,
      name: input.name,
      propertyTypeCode: input.propertyTypeCode,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2 ?? null,
      city: input.city,
      region: input.region ?? null,
      postalCode: input.postalCode ?? null,
      countryCode: input.countryCode,
      timezone: input.timezone ?? null,
      yearBuilt: input.yearBuilt ?? null,
      floorArea: input.floorArea === undefined ? null : input.floorArea.toFixed(2),
      areaUnit: input.areaUnit ?? null,
      description: input.description ?? null,
      createdBy: context.userId,
      updatedBy: context.userId,
    })
    .returning({ id: properties.id });
  if (!created) throw new Error("Property insert returned no row");

  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "property.created",
    resourceType: "property",
    resourceId: created.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: { reference, name: input.name },
  });
  await enqueueEvent(tx, {
    organizationId,
    eventType: "portfolio.property.created",
    aggregateType: "property",
    aggregateId: created.id,
    actorUserId: context.userId,
    payload: { reference },
  });

  const view = await getProperty(tx, context, created.id);
  if (!view || view.basis === "occupant") throw new Error("Created property is not visible to its creator");
  return view;
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

export interface UnitView {
  id: string;
  propertyId: string;
  unitNumber: string;
  bedrooms: number | null;
  bathrooms: string | null;
  operationalStatus: string;
  /** Only staff and owners learn whether a unit is let. */
  occupied?: boolean;
}

export async function listUnits(
  tx: Transaction,
  context: AccessContext,
  propertyId: string,
): Promise<UnitView[] | null> {
  const basis = accessBasis(context, "unit.view", { kind: "property", propertyId });
  if (!basis) return null;
  const filter = unitFilter(context, "unit.view", propertyId);
  if (!filter.all && filter.unitIds.size === 0) return [];

  // Drizzle renders ${units.id} as a bare "id" inside a select list, which in
  // this subquery would mean the occupancy's own id. Name the column in full.
  const currentOccupancy = sql<boolean>`exists (
    select 1 from ${occupancies} o
    where o.unit_id = "portfolio"."units"."id"
      and o.status = 'active'
      and o.starts_on <= ${today(context)}
      and (o.ends_on is null or o.ends_on > ${today(context)})
  )`;

  const rows = await tx
    .select({
      id: units.id,
      propertyId: units.propertyId,
      unitNumber: units.unitNumber,
      bedrooms: units.bedrooms,
      bathrooms: units.bathrooms,
      operationalStatus: units.operationalStatus,
      occupied: currentOccupancy,
    })
    .from(units)
    .where(
      and(
        eq(units.propertyId, propertyId),
        isNull(units.archivedAt),
        filter.all ? undefined : inArray(units.id, [...filter.unitIds]),
      ),
    )
    .orderBy(asc(units.unitNumber));

  return rows.map(({ occupied, ...unit }) => (basis === "occupant" ? unit : { ...unit, occupied: Boolean(occupied) }));
}

// ---------------------------------------------------------------------------
// Dashboard summary
// ---------------------------------------------------------------------------

export interface PortfolioSummary {
  properties: number;
  units: number;
  occupiedUnits: number;
  vacantUnits: number;
}

export async function portfolioSummary(tx: Transaction, context: AccessContext): Promise<PortfolioSummary> {
  const filter = propertyFilter(context, "property.view");
  const empty = { properties: 0, units: 0, occupiedUnits: 0, vacantUnits: 0 };
  if (!filter.all && filter.propertyIds.size === 0) return empty;
  const propertyScope = filter.all ? undefined : inArray(properties.id, [...filter.propertyIds]);

  const [propertyCount] = await tx
    .select({ value: count() })
    .from(properties)
    .where(and(isNull(properties.archivedAt), propertyScope));

  const day = today(context);
  const [unitCounts] = await tx
    .select({
      total: count(units.id),
      occupied: sql<number>`count(distinct ${occupancies.unitId})::int`,
    })
    .from(units)
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .leftJoin(
      occupancies,
      and(
        eq(occupancies.unitId, units.id),
        eq(occupancies.status, "active"),
        lte(occupancies.startsOn, day),
        or(isNull(occupancies.endsOn), gt(occupancies.endsOn, day)),
      ),
    )
    .where(and(isNull(units.archivedAt), isNull(properties.archivedAt), propertyScope));

  const total = Number(unitCounts?.total ?? 0);
  const occupied = Number(unitCounts?.occupied ?? 0);
  return {
    properties: Number(propertyCount?.value ?? 0),
    units: total,
    occupiedUnits: occupied,
    vacantUnits: Math.max(total - occupied, 0),
  };
}

/** Property type options for forms (reference data). */
export async function listPropertyTypes(tx: Transaction) {
  return tx.select().from(propertyTypes).orderBy(asc(propertyTypes.sortOrder));
}
