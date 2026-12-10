import { and, eq, inArray, isNull, lte, or, gt, sql } from "drizzle-orm";
import { isPermissionCode, type PermissionCode, type RoleRelationship, type ScopeType } from "@/server/authz/catalog";
import type { AccessContext, Grant } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import {
  organizationMemberships,
  organizations,
  partyUsers,
  rolePermissions,
  roleAssignments,
  roles,
} from "@/modules/identity/schema";
import { occupancies, occupancyMembers, propertyGroupMembers, propertyOwnerships, units } from "@/modules/portfolio/schema";
import { contactUsers, contractorContacts } from "@/modules/contractors/schema";

/**
 * Builds the AccessContext for one user in one organization. Must run inside
 * withScope({ userId, organizationId }) so RLS already restricts every query
 * to that organization and requires an active membership; this function then
 * adds role, scope and relationship facts. Returns null when the user has no
 * active membership (callers respond 404, never revealing the organization).
 */
export async function loadAccessContext(
  tx: Transaction,
  userId: string,
  organizationId: string,
): Promise<AccessContext | null> {
  const [organization] = await tx
    .select({
      id: organizations.id,
      slug: organizations.slug,
      name: organizations.name,
      timezone: organizations.timezone,
      currency: organizations.currency,
    })
    .from(organizations)
    .where(and(eq(organizations.id, organizationId), eq(organizations.status, "active")));
  if (!organization) return null;

  const now = sql`now()`;
  const [membership] = await tx
    .select({ id: organizationMemberships.id })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, organizationId),
        eq(organizationMemberships.userId, userId),
        eq(organizationMemberships.status, "active"),
        lte(organizationMemberships.effectiveFrom, now),
        or(isNull(organizationMemberships.effectiveUntil), gt(organizationMemberships.effectiveUntil, now)),
      ),
    );
  if (!membership) return null;

  const rows = await tx
    .select({
      assignmentId: roleAssignments.id,
      roleKey: roles.key,
      relationship: roles.relationship,
      scopeType: roleAssignments.scopeType,
      propertyId: roleAssignments.propertyId,
      propertyGroupId: roleAssignments.propertyGroupId,
      permissionCode: rolePermissions.permissionCode,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .where(
      and(
        eq(roleAssignments.membershipId, membership.id),
        isNull(roleAssignments.revokedAt),
        lte(roleAssignments.effectiveFrom, now),
        or(isNull(roleAssignments.effectiveUntil), gt(roleAssignments.effectiveUntil, now)),
      ),
    );

  const grantsById = new Map<string, Grant & { permissions: Set<PermissionCode> }>();
  for (const row of rows) {
    // Unknown codes in the database are ignored rather than trusted.
    if (!isPermissionCode(row.permissionCode)) continue;
    let grant = grantsById.get(row.assignmentId);
    if (!grant) {
      grant = {
        assignmentId: row.assignmentId,
        roleKey: row.roleKey,
        relationship: (row.relationship as RoleRelationship | null) ?? null,
        scopeType: row.scopeType as ScopeType,
        propertyId: row.propertyId,
        propertyGroupId: row.propertyGroupId,
        permissions: new Set<PermissionCode>(),
      };
      grantsById.set(row.assignmentId, grant);
    }
    grant.permissions.add(row.permissionCode);
  }
  const grants = [...grantsById.values()];

  const groupIds = [...new Set(grants.map((g) => g.propertyGroupId).filter((id): id is string => id !== null))];
  const groupProperties = new Map<string, Set<string>>();
  if (groupIds.length > 0) {
    const members = await tx
      .select({ groupId: propertyGroupMembers.propertyGroupId, propertyId: propertyGroupMembers.propertyId })
      .from(propertyGroupMembers)
      .where(inArray(propertyGroupMembers.propertyGroupId, groupIds));
    for (const member of members) {
      const set = groupProperties.get(member.groupId) ?? new Set<string>();
      set.add(member.propertyId);
      groupProperties.set(member.groupId, set);
    }
  }

  const ownedPropertyIds = new Set<string>();
  const occupiedUnits = new Map<string, string>();
  const currentOccupancies = new Map<string, string>();
  let partyId: string | null = null;
  const needsOwnership = grants.some((g) => g.relationship === "ownership");
  const needsOccupancy = grants.some((g) => g.relationship === "occupancy");

  if (needsOwnership || needsOccupancy) {
    const [link] = await tx
      .select({ partyId: partyUsers.partyId })
      .from(partyUsers)
      .where(eq(partyUsers.userId, userId));

    if (link) {
      partyId = link.partyId;
      // "Today" in the organization's time zone: dates are calendar dates.
      const today = sql`(now() at time zone ${organization.timezone})::date`;

      if (needsOwnership) {
        const owned = await tx
          .select({ propertyId: propertyOwnerships.propertyId })
          .from(propertyOwnerships)
          .where(
            and(
              eq(propertyOwnerships.ownerPartyId, link.partyId),
              lte(propertyOwnerships.startsOn, today),
              or(isNull(propertyOwnerships.endsOn), gt(propertyOwnerships.endsOn, today)),
            ),
          );
        for (const row of owned) ownedPropertyIds.add(row.propertyId);
      }

      if (needsOccupancy) {
        const occupied = await tx
          .select({ occupancyId: occupancies.id, unitId: units.id, propertyId: units.propertyId })
          .from(occupancyMembers)
          .innerJoin(occupancies, eq(occupancies.id, occupancyMembers.occupancyId))
          .innerJoin(units, eq(units.id, occupancies.unitId))
          .where(
            and(
              eq(occupancyMembers.partyId, link.partyId),
              eq(occupancies.status, "active"),
              lte(occupancies.startsOn, today),
              or(isNull(occupancies.endsOn), gt(occupancies.endsOn, today)),
              or(isNull(occupancyMembers.startsOn), lte(occupancyMembers.startsOn, today)),
              or(isNull(occupancyMembers.endsOn), gt(occupancyMembers.endsOn, today)),
            ),
          );
        for (const row of occupied) {
          occupiedUnits.set(row.unitId, row.propertyId);
          currentOccupancies.set(row.occupancyId, row.unitId);
        }
      }
    }
  }

  // Contractor logins: the company of the linked contact, while the contact is current.
  const contractorIds = new Set<string>();
  let contractorContactId: string | null = null;
  if (grants.some((g) => g.relationship === "contractor")) {
    const [contact] = await tx
      .select({ contactId: contractorContacts.id, contractorId: contractorContacts.contractorId })
      .from(contactUsers)
      .innerJoin(
        contractorContacts,
        and(eq(contractorContacts.organizationId, contactUsers.organizationId), eq(contractorContacts.id, contactUsers.contactId)),
      )
      .where(and(eq(contactUsers.organizationId, organizationId), eq(contactUsers.userId, userId), eq(contractorContacts.active, true)));
    if (contact) {
      contractorContactId = contact.contactId;
      contractorIds.add(contact.contractorId);
    }
  }

  return {
    userId,
    membershipId: membership.id,
    organization,
    grants,
    groupProperties,
    ownedPropertyIds,
    occupiedUnits,
    occupancies: currentOccupancies,
    partyId,
    contractorIds,
    contractorContactId,
  };
}
