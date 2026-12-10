import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { SYSTEM_ROLES, getSystemRole, type SystemRoleDefinition } from "@/server/authz/catalog";
import { can, decideRoleAssignment, decideRoleRevocation, type AccessContext, type AssignmentScope } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import { enqueueEvent } from "@/server/outbox/enqueue";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { phoneDigits, validPhone } from "@/server/format/phone";
import { accessScopeLabel } from "@/modules/identity/invitations";
import { grantRole, revokeRole } from "@/modules/identity/role-assignments";
import { organizationMemberships, roleAssignments } from "@/modules/identity/schema";
import { properties } from "@/modules/portfolio/schema";

export interface MemberGrantView {
  assignmentId: string;
  roleKey: string;
  roleName: string;
  scopeLabel: string | null;
  temporaryUntil: Date | null;
  canRemove: boolean;
}

/** A staff role this person may be given, and where. */
export interface AddableRole {
  key: string;
  name: string;
  organizationScope: boolean;
  propertyIds: string[];
}

export interface MemberDetail {
  membershipId: string;
  displayName: string;
  email: string;
  phone: string | null;
  membershipStatus: string;
  accountStatus: string;
  lastSignInAt: Date | null;
  linkedRecord: string | null;
  isYou: boolean;
  canEditPhone: boolean;
  grants: MemberGrantView[];
  addable: AddableRole[];
  properties: { id: string; name: string }[];
  canSuspend: boolean;
  canReactivate: boolean;
}

export type MemberChangeResult = { ok: true } | { ok: false; error: AppError };

const REMOVED_REASON = "Removed on the member page.";

function scopeOf(row: { scope_type: string; property_id: string | null; property_group_id: string | null }): AssignmentScope {
  return {
    scopeType: row.scope_type as AssignmentScope["scopeType"],
    propertyId: row.property_id,
    propertyGroupId: row.property_group_id,
  };
}

/** One member, the access they hold now, and what the viewer may change. Needs membership.view. */
export async function getMemberDetail(tx: Transaction, context: AccessContext, membershipId: string): Promise<MemberDetail | null> {
  if (!can(context, "membership.view")) throw forbidden("You can't see the people in this workspace.");

  const found = await tx.execute<{
    user_id: string;
    membership_id: string;
    display_name: string | null;
    email: string;
    phone: string | null;
    membership_status: string;
    account_status: string;
    last_sign_in_at: Date | string | null;
    linked_record: string | null;
    contractor_name: string | null;
  }>(sql`
    select u.id as user_id, m.id as membership_id, up.display_name, u.email, m.phone,
      m.status as membership_status, u.status as account_status, u.last_sign_in_at,
      pa.display_name as linked_record, kc.name as contractor_name
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    left join identity.user_profiles up on up.user_id = u.id
    left join identity.party_users pu on pu.user_id = u.id and pu.organization_id = m.organization_id
    left join identity.parties pa on pa.id = pu.party_id
    left join contractors.contact_users cu on cu.user_id = u.id and cu.organization_id = m.organization_id
    left join contractors.contacts k on k.id = cu.contact_id
    left join contractors.contractors kc on kc.id = k.contractor_id
    where m.organization_id = ${context.organization.id} and m.id = ${membershipId}::uuid
  `);
  const row = found.rows[0];
  if (!row) return null;
  const isYou = row.user_id === context.userId;

  const grants = await tx.execute<{
    id: string;
    role_key: string;
    role_name: string;
    scope_type: string;
    property_id: string | null;
    property_group_id: string | null;
    property_name: string | null;
    effective_until: Date | string | null;
  }>(sql`
    select ra.id, r.key as role_key, r.name as role_name, ra.scope_type, ra.property_id, ra.property_group_id,
      p.name as property_name, ra.effective_until
    from identity.role_assignments ra
    join identity.roles r on r.id = ra.role_id
    left join portfolio.properties p on p.id = ra.property_id
    where ra.membership_id = ${membershipId}::uuid
      and ra.revoked_at is null
      and ra.effective_from <= now()
      and (ra.effective_until is null or ra.effective_until > now())
    order by r.name, p.name
  `);

  const propertyRows = await tx
    .select({ id: properties.id, name: properties.name })
    .from(properties)
    .where(isNull(properties.archivedAt))
    .orderBy(asc(properties.name));

  const addable: AddableRole[] = [];
  if (!isYou && row.membership_status !== "ended") {
    for (const role of SYSTEM_ROLES as readonly SystemRoleDefinition[]) {
      if (role.relationship !== null) continue;
      const organizationScope =
        role.assignableScopes.includes("organization") && decideRoleAssignment(context, role, { scopeType: "organization" }, membershipId).allowed;
      const propertyIds = role.assignableScopes.includes("property")
        ? propertyRows
            .filter((property) => decideRoleAssignment(context, role, { scopeType: "property", propertyId: property.id }, membershipId).allowed)
            .map((property) => property.id)
        : [];
      if (organizationScope || propertyIds.length > 0) addable.push({ key: role.key, name: role.name, organizationScope, propertyIds });
    }
  }

  const manage = !isYou && can(context, "membership.manage");
  return {
    membershipId: row.membership_id,
    displayName: row.display_name ?? row.email,
    email: row.email,
    phone: row.phone,
    canEditPhone: row.membership_status !== "ended" && (isYou || can(context, "membership.manage")),
    membershipStatus: row.membership_status,
    accountStatus: row.account_status,
    lastSignInAt: row.last_sign_in_at ? new Date(row.last_sign_in_at) : null,
    linkedRecord: row.linked_record ?? row.contractor_name,
    isYou,
    grants: grants.rows.map((grant) => {
      const definition = getSystemRole(grant.role_key);
      return {
        assignmentId: grant.id,
        roleKey: grant.role_key,
        roleName: grant.role_name,
        scopeLabel: grant.role_key === "contractor" && row.contractor_name ? row.contractor_name : accessScopeLabel(grant.role_key, grant.scope_type, grant.property_name),
        temporaryUntil: grant.effective_until ? new Date(grant.effective_until) : null,
        canRemove: !isYou && !!definition && decideRoleRevocation(context, definition, scopeOf(grant), membershipId).allowed,
      };
    }),
    addable,
    properties: propertyRows,
    canSuspend: manage && row.membership_status === "active",
    canReactivate: manage && row.membership_status === "suspended",
  };
}

async function requireMembership(tx: Transaction, context: AccessContext, membershipId: string) {
  const [membership] = await tx
    .select({ id: organizationMemberships.id, userId: organizationMemberships.userId, status: organizationMemberships.status })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.id, membershipId), eq(organizationMemberships.organizationId, context.organization.id)));
  if (!membership) throw notFoundError("Member not found.");
  return membership;
}

/** Gives a member a staff role, for all properties or one. Landlord, Tenant and Contractor come from invitations. */
export async function addMemberAccess(
  tx: Transaction,
  context: AccessContext,
  input: { membershipId: string; roleKey: string; propertyId?: string | null },
): Promise<MemberChangeResult> {
  const definition = getSystemRole(input.roleKey);
  if (!definition || definition.relationship !== null) throw validationFailed("Choose a role.", { field: "roleKey" });
  const membership = await requireMembership(tx, context, input.membershipId);
  if (membership.status === "ended") throw validationFailed("This membership has ended.");

  const scope: AssignmentScope = input.propertyId ? { scopeType: "property", propertyId: input.propertyId } : { scopeType: "organization" };
  if (scope.propertyId) {
    const [property] = await tx.select({ id: properties.id }).from(properties).where(and(eq(properties.id, scope.propertyId), isNull(properties.archivedAt)));
    if (!property) throw validationFailed("Choose a property.", { field: "propertyId" });
  }

  const duplicate = await tx.execute<{ id: string }>(sql`
    select ra.id from identity.role_assignments ra
    join identity.roles r on r.id = ra.role_id
    where ra.membership_id = ${input.membershipId}::uuid and r.key = ${input.roleKey}
      and ra.scope_type = ${scope.scopeType} and ra.property_id is not distinct from ${scope.propertyId ?? null}::uuid
      and ra.revoked_at is null and (ra.effective_until is null or ra.effective_until > now())
    limit 1
  `);
  if (duplicate.rows.length > 0) throw validationFailed("They already have this access.");

  const result = await grantRole(tx, context, { membershipId: input.membershipId, roleKey: input.roleKey, scope });
  return result.ok ? { ok: true } : result;
}

/** Takes one role away from a member. The assignment is kept as history. */
export async function removeMemberAccess(
  tx: Transaction,
  context: AccessContext,
  input: { membershipId: string; assignmentId: string },
): Promise<MemberChangeResult> {
  await requireMembership(tx, context, input.membershipId);
  const [assignment] = await tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(and(eq(roleAssignments.id, input.assignmentId), eq(roleAssignments.membershipId, input.membershipId), isNull(roleAssignments.revokedAt)));
  if (!assignment) throw notFoundError("Access not found.");
  return revokeRole(tx, context, { assignmentId: assignment.id, reason: REMOVED_REASON });
}

/** Suspends or reactivates a member. Needs membership.manage; nobody can change their own. */
export async function setMemberStatus(
  tx: Transaction,
  context: AccessContext,
  input: { membershipId: string; status: "active" | "suspended" },
): Promise<MemberChangeResult> {
  const membership = await requireMembership(tx, context, input.membershipId);
  const action = input.status === "suspended" ? "membership.suspend" : "membership.reactivate";
  const self = membership.userId === context.userId;
  if (self || !can(context, "membership.manage")) {
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action,
      resourceType: "organization_membership",
      resourceId: membership.id,
      outcome: "denied",
      details: { reason: self ? "self" : "missing_membership_manage" },
    });
    return { ok: false, error: forbidden(self ? "You can't change your own status." : "You can't change members.") };
  }
  const from = input.status === "suspended" ? "active" : "suspended";
  if (membership.status !== from) throw validationFailed(input.status === "suspended" ? "Only active members can be suspended." : "Only suspended members can be reactivated.");

  await tx
    .update(organizationMemberships)
    .set({ status: input.status, updatedBy: context.userId })
    .where(eq(organizationMemberships.id, membership.id));
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: input.status === "suspended" ? "membership.suspended" : "membership.reactivated",
    resourceType: "organization_membership",
    resourceId: membership.id,
    outcome: "success",
    details: { userId: membership.userId, from: membership.status, to: input.status },
  });
  await enqueueEvent(tx, {
    organizationId: context.organization.id,
    eventType: input.status === "suspended" ? "identity.membership.suspended" : "identity.membership.reactivated",
    aggregateType: "organization_membership",
    aggregateId: membership.id,
    actorUserId: context.userId,
    payload: { userId: membership.userId },
  });
  return { ok: true };
}

/** Sets a member's phone number (digits only). Their own, or anyone's with membership.manage. */
export async function setMemberPhone(tx: Transaction, context: AccessContext, input: { membershipId: string; phone: string }): Promise<MemberChangeResult> {
  if (!/^[0-9a-f-]{36}$/i.test(input.membershipId)) throw notFoundError("Member not found.");
  const membership = await requireMembership(tx, context, input.membershipId);
  const self = membership.userId === context.userId;
  if (!self && !can(context, "membership.manage")) return { ok: false, error: forbidden("You can't change members.") };
  if (!validPhone(input.phone)) throw validationFailed("Enter a 10-digit phone number.", { field: "phone" });
  const phone = phoneDigits(input.phone) || null;
  const updated = await tx
    .update(organizationMemberships)
    .set({ phone, updatedBy: context.userId })
    .where(and(eq(organizationMemberships.id, membership.id), sql`${organizationMemberships.phone} is distinct from ${phone}`))
    .returning({ id: organizationMemberships.id });
  if (updated.length === 0) return { ok: true };
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "membership.phone_changed",
    resourceType: "organization_membership",
    resourceId: membership.id,
    outcome: "success",
    // The number itself stays out of the audit log.
    details: { userId: membership.userId, cleared: phone === null },
  });
  return { ok: true };
}
