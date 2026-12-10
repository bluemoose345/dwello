import type { PermissionCode, RoleRelationship, ScopeType, SystemRoleDefinition } from "@/server/authz/catalog";

/**
 * Pure authorization policy (spec 3). Everything here is deny-by-default:
 * a decision is "allowed" only when an active grant explicitly covers the
 * permission and the target record. No I/O happens in this file, so every rule
 * is unit-tested in tests/unit/policy.test.ts.
 *
 * Authorization = authenticated identity + active membership + role permission
 * + record relationship (+ field restrictions applied by the module's view
 * mappers, and workflow conditions applied by each service).
 */

export interface Grant {
  assignmentId: string;
  roleKey: string;
  relationship: RoleRelationship | null;
  scopeType: ScopeType;
  propertyId: string | null;
  propertyGroupId: string | null;
  permissions: ReadonlySet<PermissionCode>;
}

export interface AccessContext {
  userId: string;
  membershipId: string;
  organization: {
    id: string;
    slug: string;
    name: string;
    timezone: string;
    currency: string;
  };
  /** Active, unrevoked, in-period grants only. */
  grants: readonly Grant[];
  /** Property ids of each property group referenced by a group-scoped grant. */
  groupProperties: ReadonlyMap<string, ReadonlySet<string>>;
  /** Properties currently owned by the party linked to this user. */
  ownedPropertyIds: ReadonlySet<string>;
  /** Units (unit id -> property id) in the user's current occupancies. */
  occupiedUnits: ReadonlyMap<string, string>;
  /** The user's current occupancies (occupancy id -> unit id). Tenants see only these occupancies' requests. */
  occupancies: ReadonlyMap<string, string>;
  /** The party (person or company record) linked to this login, if any. */
  partyId: string | null;
  /** Contractor companies whose jobs a contractor login reaches (the linked contact's company, while the contact is current). */
  contractorIds: ReadonlySet<string>;
  /** The contractor contact linked to this login, if any. */
  contractorContactId: string | null;
}

export type Target =
  | { kind: "organization" }
  | { kind: "property"; propertyId: string }
  | { kind: "unit"; propertyId: string; unitId: string };

export const ORGANIZATION_TARGET: Target = { kind: "organization" };

/** How the caller reaches a record; modules use it to pick which fields to return. */
export type AccessBasis = "staff" | "owner" | "occupant";

function targetPropertyId(target: Target): string | null {
  return target.kind === "organization" ? null : target.propertyId;
}

function grantBasis(context: AccessContext, grant: Grant, target: Target): AccessBasis | null {
  const propertyId = targetPropertyId(target);

  if (grant.relationship === null) {
    switch (grant.scopeType) {
      case "organization":
        return "staff";
      case "property":
        return propertyId !== null && grant.propertyId === propertyId ? "staff" : null;
      case "property_group": {
        if (propertyId === null || grant.propertyGroupId === null) return null;
        return context.groupProperties.get(grant.propertyGroupId)?.has(propertyId) ? "staff" : null;
      }
    }
  }

  if (grant.relationship === "ownership") {
    return propertyId !== null && context.ownedPropertyIds.has(propertyId) ? "owner" : null;
  }

  // Contractor grants never reach properties as such: the contractor portal
  // checks each job against the login's company (holdsAsContractor).
  if (grant.relationship === "contractor") return null;

  // Occupancy: the occupied unit itself, or the property that contains it.
  if (target.kind === "unit") {
    return context.occupiedUnits.get(target.unitId) === target.propertyId ? "occupant" : null;
  }
  if (target.kind === "property") {
    for (const unitPropertyId of context.occupiedUnits.values()) {
      if (unitPropertyId === target.propertyId) return "occupant";
    }
  }
  return null;
}

const BASIS_RANK: Record<AccessBasis, number> = { staff: 3, owner: 2, occupant: 1 };

/**
 * The strongest basis on which the caller holds `permission` for `target`, or
 * null when no grant covers it.
 */
export function accessBasis(context: AccessContext, permission: PermissionCode, target: Target): AccessBasis | null {
  let best: AccessBasis | null = null;
  for (const grant of context.grants) {
    if (!grant.permissions.has(permission)) continue;
    const basis = grantBasis(context, grant, target);
    if (basis && (!best || BASIS_RANK[basis] > BASIS_RANK[best])) best = basis;
  }
  return best;
}

export function can(context: AccessContext, permission: PermissionCode, target: Target = ORGANIZATION_TARGET): boolean {
  return accessBasis(context, permission, target) !== null;
}

/**
 * True when a staff grant (not an ownership or occupancy relationship)
 * includes the permission, at any scope. For organization-wide records such
 * as the contractor directory.
 */
export function holdsAsStaff(context: AccessContext, permission: PermissionCode): boolean {
  return context.grants.some((grant) => grant.relationship === null && grant.permissions.has(permission));
}

/** True when any active grant includes the permission, whatever its scope (e.g. portal entry, list screens). */
export function holdsAnywhere(context: AccessContext, permission: PermissionCode): boolean {
  return context.grants.some((grant) => grant.permissions.has(permission));
}

/**
 * True when a contractor grant includes the permission and the login is
 * linked to a current contractor contact. Contractor screens then limit every
 * record to context.contractorIds.
 */
export function holdsAsContractor(context: AccessContext, permission: PermissionCode): boolean {
  return context.contractorIds.size > 0 && context.grants.some((grant) => grant.relationship === "contractor" && grant.permissions.has(permission));
}

/** Whether a contractor login may act on a record of this contractor company. */
export function actsForContractor(context: AccessContext, permission: PermissionCode, contractorId: string | null): boolean {
  return contractorId !== null && context.contractorIds.has(contractorId) && holdsAsContractor(context, permission);
}

export type PropertyFilter = { all: true } | { all: false; propertyIds: ReadonlySet<string> };

/** Which properties a list query may return for `permission`. Empty set means none. */
export function propertyFilter(context: AccessContext, permission: PermissionCode): PropertyFilter {
  const ids = new Set<string>();
  for (const grant of context.grants) {
    if (!grant.permissions.has(permission)) continue;
    if (grant.relationship === null) {
      if (grant.scopeType === "organization") return { all: true };
      if (grant.scopeType === "property" && grant.propertyId) ids.add(grant.propertyId);
      if (grant.scopeType === "property_group" && grant.propertyGroupId) {
        for (const id of context.groupProperties.get(grant.propertyGroupId) ?? []) ids.add(id);
      }
    } else if (grant.relationship === "ownership") {
      for (const id of context.ownedPropertyIds) ids.add(id);
    } else if (grant.relationship === "occupancy") {
      for (const id of context.occupiedUnits.values()) ids.add(id);
    }
  }
  return { all: false, propertyIds: ids };
}

export type UnitFilter = { all: true } | { all: false; unitIds: ReadonlySet<string> };

/**
 * Which units of a property a list query may return. Staff and owners see all
 * units of a property they can see; occupants see only their own unit.
 */
export function unitFilter(context: AccessContext, permission: PermissionCode, propertyId: string): UnitFilter {
  const basis = accessBasis(context, permission, { kind: "property", propertyId });
  if (basis === "staff" || basis === "owner") return { all: true };
  const ids = new Set<string>();
  if (basis === "occupant") {
    for (const [unitId, unitPropertyId] of context.occupiedUnits) {
      if (unitPropertyId === propertyId) ids.add(unitId);
    }
  }
  return { all: false, unitIds: ids };
}

// ---------------------------------------------------------------------------
// Granting roles: no self-escalation, never beyond the grantor's own authority
// ---------------------------------------------------------------------------

export interface AssignmentScope {
  scopeType: ScopeType;
  propertyId?: string | null;
  propertyGroupId?: string | null;
}

export type AssignDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: "self_assignment" | "scope_not_assignable" | "missing_role_assign" | "exceeds_authority" | "invalid_scope";
    };

/** Does a non-relationship grant cover everything the requested scope would cover? */
function grantCoversScope(context: AccessContext, grant: Grant, scope: AssignmentScope): boolean {
  if (grant.relationship !== null) return false; // relationship access cannot be delegated
  if (grant.scopeType === "organization") return true;
  if (scope.scopeType === "organization") return false;
  if (scope.scopeType === "property_group") {
    return grant.scopeType === "property_group" && grant.propertyGroupId === scope.propertyGroupId;
  }
  // scope is a single property
  if (grant.scopeType === "property") return grant.propertyId === scope.propertyId;
  return (
    grant.propertyGroupId !== null &&
    scope.propertyId != null &&
    (context.groupProperties.get(grant.propertyGroupId)?.has(scope.propertyId) ?? false)
  );
}

function holdsAtScope(context: AccessContext, permission: PermissionCode, scope: AssignmentScope): boolean {
  return context.grants.some((grant) => grant.permissions.has(permission) && grantCoversScope(context, grant, scope));
}

export function isValidScope(scope: AssignmentScope): boolean {
  switch (scope.scopeType) {
    case "organization":
      return !scope.propertyId && !scope.propertyGroupId;
    case "property_group":
      return !!scope.propertyGroupId && !scope.propertyId;
    case "property":
      return !!scope.propertyId && !scope.propertyGroupId;
  }
}

type GrantableRole = Pick<SystemRoleDefinition, "assignableScopes" | "permissions" | "relationship">;

/**
 * The permissions a grantor must hold themselves to grant `role`. Opening the
 * landlord or tenant portal is not authority over records: what those roles
 * reach is narrowed to the person's own ownership or occupancy records. So
 * staff can grant them without using those portals themselves, while every
 * record permission in the role is still compared.
 */
function authorityRequiredFor(role: GrantableRole): readonly PermissionCode[] {
  if (role.relationship === null) return role.permissions;
  return role.permissions.filter((permission) => !permission.startsWith("portal."));
}

/**
 * Decide whether the caller may grant `role` at `scope` to `targetMembershipId`.
 * Rules (spec 3): requires role.assign covering the scope; the caller must
 * already hold every permission in the role at that scope (cannot grant beyond
 * delegated authority); nobody can grant a role to their own membership.
 */
export function decideRoleAssignment(
  context: AccessContext,
  role: GrantableRole,
  scope: AssignmentScope,
  targetMembershipId: string,
): AssignDecision {
  if (!isValidScope(scope)) return { allowed: false, reason: "invalid_scope" };
  if (targetMembershipId === context.membershipId) return { allowed: false, reason: "self_assignment" };
  if (!role.assignableScopes.includes(scope.scopeType)) return { allowed: false, reason: "scope_not_assignable" };
  if (!holdsAtScope(context, "role.assign", scope)) return { allowed: false, reason: "missing_role_assign" };
  for (const permission of authorityRequiredFor(role)) {
    if (!holdsAtScope(context, permission, scope)) return { allowed: false, reason: "exceeds_authority" };
  }
  return { allowed: true };
}

/** Revoking follows the same authority rule as granting, and nobody can revoke their own grants to dodge review. */
export function decideRoleRevocation(
  context: AccessContext,
  role: GrantableRole,
  scope: AssignmentScope,
  targetMembershipId: string,
): AssignDecision {
  return decideRoleAssignment(context, role, scope, targetMembershipId);
}
