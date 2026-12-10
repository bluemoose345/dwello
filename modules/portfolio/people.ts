import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { PermissionCode } from "@/server/authz/catalog";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { phoneDigits, validPhone } from "@/server/format/phone";
import { parties, PARTY_TYPES } from "@/modules/identity/schema";
import { occupancies, occupancyMembers, propertyOwnerships, properties, units } from "@/modules/portfolio/schema";

/**
 * Owners and tenants of one property, managed by staff on the property page.
 * An owner may own many properties. A tenant normally lives in one place, but
 * a move can overlap: adding someone who already rents elsewhere returns a
 * warning the person confirms.
 */

export interface PersonView {
  partyId: string;
  name: string;
  email: string | null;
  phone: string | null;
}

export interface OwnerView extends PersonView {
  ownershipId: string;
  startsOn: string;
}

export interface TenantView extends PersonView {
  memberId: string;
  occupancyId: string;
  unitId: string;
  unitNumber: string;
  movedIn: string;
  movesOut: string | null;
}

export interface PartyOption {
  id: string;
  name: string;
}

export interface PropertyPeople {
  owners: OwnerView[];
  tenants: TenantView[];
  parties: PartyOption[];
  units: { id: string; unitNumber: string }[];
  today: string;
  canChangeOwner: boolean;
  canManageTenants: boolean;
  canAddParty: boolean;
}

export type PeopleChangeResult = { ok: true } | { ok: false; error: AppError; overlap?: string[] };

const NAME_MAX = 200;

function today(context: AccessContext) {
  return sql`(now() at time zone ${context.organization.timezone})::date`;
}

function staffAt(context: AccessContext, permission: PermissionCode, propertyId: string): boolean {
  return accessBasis(context, permission, { kind: "property", propertyId }) === "staff";
}

/** Properties where the caller holds the permission through a staff role, or null for all of them. */
function staffProperties(context: AccessContext, permission: PermissionCode): string[] | null {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, permission);
  return filter.all ? null : [...filter.propertyIds];
}

const isUuid = (value: string | null | undefined): value is string => z.uuid().safeParse(value).success;

async function propertyExists(tx: Transaction, propertyId: string): Promise<boolean> {
  if (!isUuid(propertyId)) return false;
  const [row] = await tx.select({ id: properties.id }).from(properties).where(eq(properties.id, propertyId));
  return Boolean(row);
}

/** People and companies the caller may pick: all of them for workspace-wide staff, else those tied to their properties. */
async function choosableParties(tx: Transaction, context: AccessContext): Promise<PartyOption[]> {
  const scope = staffProperties(context, "party.view");
  if (scope !== null && scope.length === 0) return [];
  const within =
    scope === null
      ? sql`true`
      : sql`(exists (select 1 from portfolio.property_ownerships po where po.owner_party_id = p.id and po.property_id in (${sql.join(
          scope.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}))
        or exists (select 1 from portfolio.occupancy_members om join portfolio.occupancies o on o.id = om.occupancy_id
          join portfolio.units u on u.id = o.unit_id
          where om.party_id = p.id and u.property_id in (${sql.join(
            scope.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})))`;
  const result = await tx.execute<{ id: string; display_name: string }>(sql`
    select p.id, p.display_name from identity.parties p
    where p.archived_at is null and ${within}
    order by lower(p.display_name), p.id
  `);
  return result.rows.map((row) => ({ id: row.id, name: row.display_name }));
}

/** Current owners and current or upcoming tenants of a property. Staff only; null when the caller can't see it. */
export async function propertyPeople(tx: Transaction, context: AccessContext, propertyId: string): Promise<PropertyPeople | null> {
  if (!isUuid(propertyId)) return null;
  if (!staffAt(context, "property.view", propertyId)) return null;
  const day = today(context);

  type OwnerRow = { ownership_id: string; party_id: string; display_name: string; email: string | null; phone: string | null; starts_on: string };
  const ownerRows = await tx.execute<OwnerRow>(sql`
    select po.id as ownership_id, p.id as party_id, p.display_name, p.email, p.phone, po.starts_on::text as starts_on
    from portfolio.property_ownerships po
    join identity.parties p on p.id = po.owner_party_id
    where po.property_id = ${propertyId} and po.starts_on <= ${day} and (po.ends_on is null or po.ends_on > ${day})
    order by po.starts_on, lower(p.display_name)
  `);

  const canSeeTenants = staffAt(context, "occupancy.view", propertyId);
  type TenantRow = {
    member_id: string;
    occupancy_id: string;
    unit_id: string;
    unit_number: string;
    party_id: string;
    display_name: string;
    email: string | null;
    phone: string | null;
    moved_in: string;
    moves_out: string | null;
  };
  const tenantRows = canSeeTenants
    ? await tx.execute<TenantRow>(sql`
        select om.id as member_id, o.id as occupancy_id, u.id as unit_id, u.unit_number, p.id as party_id, p.display_name, p.email, p.phone,
          coalesce(om.starts_on, o.starts_on)::text as moved_in,
          (case when om.ends_on is null then o.ends_on when o.ends_on is null then om.ends_on else least(om.ends_on, o.ends_on) end)::text as moves_out
        from portfolio.occupancy_members om
        join portfolio.occupancies o on o.id = om.occupancy_id
        join portfolio.units u on u.id = o.unit_id
        join identity.parties p on p.id = om.party_id
        where u.property_id = ${propertyId} and u.archived_at is null
          and o.status in ('active', 'pending')
          and (o.ends_on is null or o.ends_on > ${day})
          and (om.ends_on is null or om.ends_on > ${day})
        order by u.unit_number, coalesce(om.starts_on, o.starts_on), lower(p.display_name)
      `)
    : { rows: [] as TenantRow[] };

  const unitRows = await tx.execute<{ id: string; unit_number: string }>(sql`
    select id, unit_number from portfolio.units where property_id = ${propertyId} and archived_at is null order by unit_number
  `);
  const todayText = (await tx.execute<{ today: string }>(sql`select ${day}::text as today`)).rows[0]!.today;

  const canChangeOwner = staffAt(context, "property.edit", propertyId);
  const canManageTenants = staffAt(context, "occupancy.manage", propertyId);
  return {
    owners: ownerRows.rows.map((row) => ({
      ownershipId: row.ownership_id,
      partyId: row.party_id,
      name: row.display_name,
      email: row.email,
      phone: row.phone,
      startsOn: row.starts_on,
    })),
    tenants: tenantRows.rows.map((row) => ({
      memberId: row.member_id,
      occupancyId: row.occupancy_id,
      unitId: row.unit_id,
      unitNumber: row.unit_number,
      partyId: row.party_id,
      name: row.display_name,
      email: row.email,
      phone: row.phone,
      movedIn: row.moved_in,
      movesOut: row.moves_out,
    })),
    parties: canChangeOwner || canManageTenants ? await choosableParties(tx, context) : [],
    units: unitRows.rows.map((row) => ({ id: row.id, unitNumber: row.unit_number })),
    today: todayText,
    canChangeOwner,
    canManageTenants,
    canAddParty: staffAt(context, "party.manage", propertyId),
  };
}

// ---------------------------------------------------------------------------
// Choosing or adding a person
// ---------------------------------------------------------------------------

const newPartySchema = z.object({
  partyType: z.enum(PARTY_TYPES),
  name: z.string().trim().min(1, "Enter a name.").max(NAME_MAX),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(320)
    .refine((value) => value === "" || z.email().safeParse(value).success, "Enter a valid email address."),
  phone: z.string().trim().max(40).refine(validPhone, "Enter a 10-digit phone number."),
});

export type NewPartyInput = z.input<typeof newPartySchema>;

/** An existing party the caller may pick, or a new one they may add. */
async function resolveParty(
  tx: Transaction,
  context: AccessContext,
  propertyId: string,
  input: { partyId?: string | null; newParty?: NewPartyInput | null },
): Promise<string> {
  if (input.partyId) {
    if (!isUuid(input.partyId)) throw validationFailed("Choose a person or company.", { field: "partyId" });
    const allowed = await choosableParties(tx, context);
    if (!allowed.some((party) => party.id === input.partyId)) throw validationFailed("Choose a person or company.", { field: "partyId" });
    return input.partyId;
  }
  if (!input.newParty) throw validationFailed("Choose a person or company.", { field: "partyId" });
  if (!staffAt(context, "party.manage", propertyId)) throw forbidden("You can't add people.");
  const parsed = newPartySchema.safeParse(input.newParty);
  if (!parsed.success) throw validationFailed(parsed.error.issues[0]?.message ?? "Check the details.", { field: "name" });
  const phone = phoneDigits(parsed.data.phone);
  const [party] = await tx
    .insert(parties)
    .values({
      organizationId: context.organization.id,
      partyType: parsed.data.partyType,
      displayName: parsed.data.name.replace(/\s+/g, " "),
      email: parsed.data.email || null,
      phone: phone || null,
      createdBy: context.userId,
      updatedBy: context.userId,
    })
    .returning({ id: parties.id });
  if (!party) throw new Error("Party insert returned no row.");
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "party.created",
    resourceType: "party",
    resourceId: party.id,
    outcome: "success",
    details: { partyType: parsed.data.partyType },
  });
  return party.id;
}

const dateSchema = z.iso.date("Enter a date.");

function parseDate(value: string, field: string): string {
  const parsed = dateSchema.safeParse(value);
  if (!parsed.success) throw validationFailed("Enter a date.", { field });
  return parsed.data;
}

async function run(change: () => Promise<PeopleChangeResult>): Promise<PeopleChangeResult> {
  try {
    return await change();
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { ok: false, error };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Owner
// ---------------------------------------------------------------------------

export interface ChangeOwnerInput {
  propertyId: string;
  partyId?: string | null;
  newParty?: NewPartyInput | null;
  startsOn: string;
}

/**
 * Makes one party the owner from a date. Owners current on that date end
 * there; an ownership that starts on that very date is replaced (a correction).
 */
export async function changeOwner(tx: Transaction, context: AccessContext, input: ChangeOwnerInput): Promise<PeopleChangeResult> {
  return run(async () => {
    if (!(await propertyExists(tx, input.propertyId))) throw notFoundError("Property not found.");
    if (!staffAt(context, "property.edit", input.propertyId)) throw forbidden("You can't change this property's owner.");
    const startsOn = parseDate(input.startsOn, "startsOn");

    const later = await tx.execute<{ starts_on: string }>(sql`
      select starts_on::text from portfolio.property_ownerships
      where property_id = ${input.propertyId} and starts_on > ${startsOn}::date
      order by starts_on limit 1
    `);
    if (later.rows[0]) throw validationFailed(`Pick a date on or after ${later.rows[0].starts_on}.`, { field: "startsOn" });

    const partyId = await resolveParty(tx, context, input.propertyId, input);
    const current = await tx.execute<{ id: string; owner_party_id: string; starts_on: string }>(sql`
      select id, owner_party_id, starts_on::text from portfolio.property_ownerships
      where property_id = ${input.propertyId} and starts_on <= ${startsOn}::date and (ends_on is null or ends_on > ${startsOn}::date)
      for update
    `);
    if (current.rows.length === 1 && current.rows[0]!.owner_party_id === partyId) throw validationFailed("Already the owner.", { field: "partyId" });

    const ended: string[] = [];
    let ownershipId: string | null = null;
    for (const row of current.rows) {
      if (row.starts_on === startsOn && ownershipId === null && row.owner_party_id !== partyId) {
        // Same start date: the earlier entry was wrong, so it becomes this owner.
        await tx
          .update(propertyOwnerships)
          .set({ ownerPartyId: partyId, updatedBy: context.userId })
          .where(eq(propertyOwnerships.id, row.id));
        ownershipId = row.id;
      } else if (row.starts_on === startsOn) {
        // A second same-day owner (or the chosen owner itself) can't end on its first day.
        if (row.owner_party_id !== partyId) throw validationFailed("Pick a later date.", { field: "startsOn" });
        ownershipId = row.id;
      } else {
        await tx
          .update(propertyOwnerships)
          .set({ endsOn: startsOn, updatedBy: context.userId })
          .where(eq(propertyOwnerships.id, row.id));
        ended.push(row.id);
      }
    }
    if (ownershipId === null) {
      const [created] = await tx
        .insert(propertyOwnerships)
        .values({
          organizationId: context.organization.id,
          propertyId: input.propertyId,
          ownerPartyId: partyId,
          startsOn,
          createdBy: context.userId,
          updatedBy: context.userId,
        })
        .returning({ id: propertyOwnerships.id });
      ownershipId = created!.id;
    }

    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "property.owner_changed",
      resourceType: "property",
      resourceId: input.propertyId,
      outcome: "success",
      details: { ownershipId, ownerPartyId: partyId, startsOn, endedOwnershipIds: ended },
    });
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------

export interface AddTenantInput {
  propertyId: string;
  unitId: string;
  partyId?: string | null;
  newParty?: NewPartyInput | null;
  startsOn: string;
  /** Set once the person has seen the warning that this tenant rents somewhere else. */
  confirmOverlap?: boolean;
}

/** Where else this party is a current or upcoming tenant from the given date on. */
async function otherTenancies(tx: Transaction, partyId: string, from: string): Promise<{ unitId: string; place: string }[]> {
  const result = await tx.execute<{ unit_id: string; place: string }>(sql`
    select u.id as unit_id, coalesce(nullif(p.address_line1, ''), p.name) || ', ' || u.unit_number as place
    from portfolio.occupancy_members om
    join portfolio.occupancies o on o.id = om.occupancy_id
    join portfolio.units u on u.id = o.unit_id
    join portfolio.properties p on p.id = u.property_id
    where om.party_id = ${partyId}
      and o.status in ('active', 'pending')
      and (o.ends_on is null or o.ends_on > ${from}::date)
      and (om.ends_on is null or om.ends_on > ${from}::date)
    order by place
  `);
  return result.rows.map((row) => ({ unitId: row.unit_id, place: row.place }));
}

/**
 * Adds a tenant to a unit from a move-in date: into the unit's tenancy on that
 * date, or a new tenancy when the unit is empty then. A party who rents
 * elsewhere needs confirmOverlap.
 */
export async function addTenant(tx: Transaction, context: AccessContext, input: AddTenantInput): Promise<PeopleChangeResult> {
  return run(async () => {
    if (!(await propertyExists(tx, input.propertyId))) throw notFoundError("Property not found.");
    if (!staffAt(context, "occupancy.manage", input.propertyId)) throw forbidden("You can't change tenants here.");
    const startsOn = parseDate(input.startsOn, "startsOn");
    if (!isUuid(input.unitId)) throw validationFailed("Choose a unit.", { field: "unitId" });
    if (input.partyId && !isUuid(input.partyId)) throw validationFailed("Choose a person or company.", { field: "partyId" });
    const [unit] = await tx
      .select({ id: units.id, archivedAt: units.archivedAt })
      .from(units)
      .where(and(eq(units.id, input.unitId), eq(units.propertyId, input.propertyId)));
    if (!unit || unit.archivedAt) throw validationFailed("Choose a unit.", { field: "unitId" });

    if (input.partyId) {
      const tenancies = await otherTenancies(tx, input.partyId, startsOn);
      const elsewhere = tenancies.filter((tenancy) => tenancy.unitId !== unit.id);
      if (tenancies.some((tenancy) => tenancy.unitId === unit.id)) throw validationFailed("Already a tenant here.", { field: "partyId" });
      if (elsewhere.length > 0 && !input.confirmOverlap) {
        return { ok: false, error: validationFailed("Also a tenant elsewhere.", { field: "partyId" }), overlap: elsewhere.map((tenancy) => tenancy.place) };
      }
    }
    const partyId = await resolveParty(tx, context, input.propertyId, input);

    const covering = await tx.execute<{ id: string; starts_on: string }>(sql`
      select id, starts_on::text from portfolio.occupancies
      where unit_id = ${unit.id} and status <> 'cancelled'
        and daterange(starts_on, ends_on, '[)') @> ${startsOn}::date
      for update
    `);
    let occupancyId: string;
    let memberId: string;
    if (covering.rows[0]) {
      occupancyId = covering.rows[0].id;
      const [member] = await tx
        .insert(occupancyMembers)
        .values({
          organizationId: context.organization.id,
          occupancyId,
          partyId,
          memberType: "tenant",
          isPrimaryContact: false,
          startsOn: startsOn > covering.rows[0].starts_on ? startsOn : null,
          createdBy: context.userId,
          updatedBy: context.userId,
        })
        .returning({ id: occupancyMembers.id });
      memberId = member!.id;
    } else {
      const next = await tx.execute<{ starts_on: string }>(sql`
        select starts_on::text from portfolio.occupancies
        where unit_id = ${unit.id} and status <> 'cancelled' and starts_on > ${startsOn}::date
        order by starts_on limit 1
      `);
      const [occupancy] = await tx
        .insert(occupancies)
        .values({
          organizationId: context.organization.id,
          unitId: unit.id,
          startsOn,
          // Ends where an already booked later tenancy begins.
          endsOn: next.rows[0]?.starts_on ?? null,
          status: "active",
          createdBy: context.userId,
          updatedBy: context.userId,
        })
        .returning({ id: occupancies.id });
      occupancyId = occupancy!.id;
      const [member] = await tx
        .insert(occupancyMembers)
        .values({
          organizationId: context.organization.id,
          occupancyId,
          partyId,
          memberType: "primary_tenant",
          isPrimaryContact: true,
          createdBy: context.userId,
          updatedBy: context.userId,
        })
        .returning({ id: occupancyMembers.id });
      memberId = member!.id;
    }

    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "occupancy.tenant_added",
      resourceType: "occupancy",
      resourceId: occupancyId,
      outcome: "success",
      details: { memberId, partyId, unitId: unit.id, startsOn, overlapConfirmed: Boolean(input.confirmOverlap) },
    });
    return { ok: true };
  });
}

export interface MoveOutInput {
  propertyId: string;
  memberId: string;
  endsOn: string;
}

/**
 * Ends one tenant's stay on a move-out date (the first day they no longer
 * live there). The last tenant moving out ends the tenancy itself.
 */
export async function moveOut(tx: Transaction, context: AccessContext, input: MoveOutInput): Promise<PeopleChangeResult> {
  return run(async () => {
    if (!isUuid(input.propertyId) || !isUuid(input.memberId)) throw notFoundError("Tenant not found.");
    if (!staffAt(context, "occupancy.manage", input.propertyId)) throw forbidden("You can't change tenants here.");
    const endsOn = parseDate(input.endsOn, "endsOn");
    const found = await tx.execute<{
      occupancy_id: string;
      occupancy_starts: string;
      occupancy_ends: string | null;
      member_starts: string | null;
      is_primary_contact: boolean;
      status: string;
    }>(sql`
      select o.id as occupancy_id, o.starts_on::text as occupancy_starts, o.ends_on::text as occupancy_ends,
        om.starts_on::text as member_starts, om.is_primary_contact, o.status
      from portfolio.occupancy_members om
      join portfolio.occupancies o on o.id = om.occupancy_id
      join portfolio.units u on u.id = o.unit_id
      where om.id = ${input.memberId} and u.property_id = ${input.propertyId}
      for update of o, om
    `);
    const row = found.rows[0];
    if (!row || row.status === "cancelled") throw notFoundError("Tenant not found.");
    const movedIn = row.member_starts ?? row.occupancy_starts;
    if (endsOn <= movedIn) throw validationFailed("Pick a date after the move-in.", { field: "endsOn" });
    if (row.occupancy_ends !== null && endsOn > row.occupancy_ends) throw validationFailed(`Pick a date by ${row.occupancy_ends}.`, { field: "endsOn" });

    const staying = await tx.execute<{ id: string }>(sql`
      select id from portfolio.occupancy_members
      where occupancy_id = ${row.occupancy_id} and id <> ${input.memberId}
        and (ends_on is null or ends_on > ${endsOn}::date)
      order by (member_type = 'primary_tenant') desc, created_at
    `);
    const lastOne = staying.rows.length === 0;
    if (lastOne) {
      const ended = (await tx.execute<{ ended: boolean }>(sql`select ${endsOn}::date <= ${today(context)} as ended`)).rows[0]!.ended;
      await tx
        .update(occupancies)
        .set({ endsOn, status: ended ? "ended" : row.status === "pending" ? "pending" : "active", updatedBy: context.userId })
        .where(eq(occupancies.id, row.occupancy_id));
    } else {
      await tx.update(occupancyMembers).set({ endsOn, isPrimaryContact: false, updatedBy: context.userId }).where(eq(occupancyMembers.id, input.memberId));
      if (row.is_primary_contact) {
        await tx.update(occupancyMembers).set({ isPrimaryContact: true, updatedBy: context.userId }).where(eq(occupancyMembers.id, staying.rows[0]!.id));
      }
    }

    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "occupancy.tenant_moved_out",
      resourceType: "occupancy",
      resourceId: row.occupancy_id,
      outcome: "success",
      details: { memberId: input.memberId, endsOn, tenancyEnded: lastOne },
    });
    return { ok: true };
  });
}
