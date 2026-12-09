import { and, eq, isNull } from "drizzle-orm";
import { getSystemRole } from "@/server/authz/catalog";
import { decideRoleAssignment, decideRoleRevocation, type AccessContext, type AssignmentScope } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import { enqueueEvent } from "@/server/outbox/enqueue";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { organizationMemberships, roleAssignments, roles } from "@/modules/identity/schema";

export interface GrantRoleInput {
  membershipId: string;
  roleKey: string;
  scope: AssignmentScope;
  effectiveFrom?: Date;
  /** Set for temporary access; a reason is then required. */
  effectiveUntil?: Date;
  reason?: string;
}

interface Meta {
  correlationId?: string;
}

/**
 * Denials are returned rather than thrown so the caller's transaction still
 * commits the "denied" audit entry. Invalid input still throws.
 */
export type GrantResult = { ok: true; assignmentId: string } | { ok: false; error: AppError };
export type RevokeResult = { ok: true } | { ok: false; error: AppError };

/**
 * Grants a scoped role. Enforces (spec 3): role.assign covering the scope, no
 * granting beyond the grantor's own authority, no self-escalation, temporary
 * grants carry a reason. Denied attempts are audited too.
 */
export async function grantRole(
  tx: Transaction,
  context: AccessContext,
  input: GrantRoleInput,
  meta: Meta = {},
): Promise<GrantResult> {
  const organizationId = context.organization.id;
  const definition = getSystemRole(input.roleKey);
  if (!definition) throw validationFailed("Unknown role.", { field: "roleKey" });
  if (input.effectiveUntil && !input.reason?.trim()) {
    throw validationFailed("Temporary access needs a reason.", { field: "reason" });
  }

  const [membership] = await tx
    .select({ id: organizationMemberships.id })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.id, input.membershipId), eq(organizationMemberships.organizationId, organizationId)));
  if (!membership) throw notFoundError("Membership not found.");

  const decision = decideRoleAssignment(context, definition, input.scope, input.membershipId);
  if (!decision.allowed) {
    await recordAudit(tx, {
      organizationId,
      actorUserId: context.userId,
      action: "role_assignment.grant",
      resourceType: "organization_membership",
      resourceId: input.membershipId,
      outcome: "denied",
      correlationId: meta.correlationId,
      details: { roleKey: input.roleKey, scope: input.scope, reason: decision.reason },
    });
    return { ok: false, error: forbidden(`Role cannot be granted: ${decision.reason.replaceAll("_", " ")}.`) };
  }

  const [role] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key, input.roleKey));
  if (!role) throw new AppError("internal_error", "Role catalog is not seeded.");

  const [assignment] = await tx
    .insert(roleAssignments)
    .values({
      organizationId,
      membershipId: input.membershipId,
      roleId: role.id,
      scopeType: input.scope.scopeType,
      propertyId: input.scope.propertyId ?? null,
      propertyGroupId: input.scope.propertyGroupId ?? null,
      effectiveFrom: input.effectiveFrom,
      effectiveUntil: input.effectiveUntil ?? null,
      reason: input.reason?.trim() || null,
      grantedBy: context.userId,
      createdBy: context.userId,
      updatedBy: context.userId,
    })
    .returning({ id: roleAssignments.id });
  if (!assignment) throw new Error("Role assignment insert returned no row");

  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "role_assignment.granted",
    resourceType: "role_assignment",
    resourceId: assignment.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: {
      membershipId: input.membershipId,
      roleKey: input.roleKey,
      scope: input.scope,
      effectiveUntil: input.effectiveUntil?.toISOString() ?? null,
      reason: input.reason ?? null,
    },
  });
  await enqueueEvent(tx, {
    organizationId,
    eventType: "identity.role_assignment.granted",
    aggregateType: "role_assignment",
    aggregateId: assignment.id,
    actorUserId: context.userId,
    payload: { membershipId: input.membershipId, roleKey: input.roleKey },
  });
  return { ok: true, assignmentId: assignment.id };
}

/** Revokes an assignment. The row is kept with who revoked it, when and why. */
export async function revokeRole(
  tx: Transaction,
  context: AccessContext,
  input: { assignmentId: string; reason: string },
  meta: Meta = {},
): Promise<RevokeResult> {
  const organizationId = context.organization.id;
  if (!input.reason.trim()) throw validationFailed("A reason is required.", { field: "reason" });

  const [existing] = await tx
    .select({
      id: roleAssignments.id,
      membershipId: roleAssignments.membershipId,
      roleKey: roles.key,
      scopeType: roleAssignments.scopeType,
      propertyId: roleAssignments.propertyId,
      propertyGroupId: roleAssignments.propertyGroupId,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .where(and(eq(roleAssignments.id, input.assignmentId), isNull(roleAssignments.revokedAt)));
  if (!existing) throw notFoundError("Role assignment not found.");

  const definition = getSystemRole(existing.roleKey);
  const scope: AssignmentScope = {
    scopeType: existing.scopeType,
    propertyId: existing.propertyId,
    propertyGroupId: existing.propertyGroupId,
  };
  const decision = definition
    ? decideRoleRevocation(context, definition, scope, existing.membershipId)
    : ({ allowed: false, reason: "exceeds_authority" } as const);
  if (!decision.allowed) {
    await recordAudit(tx, {
      organizationId,
      actorUserId: context.userId,
      action: "role_assignment.revoke",
      resourceType: "role_assignment",
      resourceId: existing.id,
      outcome: "denied",
      correlationId: meta.correlationId,
      details: { reason: decision.reason },
    });
    return { ok: false, error: forbidden(`Role cannot be revoked: ${decision.reason.replaceAll("_", " ")}.`) };
  }

  await tx
    .update(roleAssignments)
    .set({ revokedAt: new Date(), revokedBy: context.userId, revokeReason: input.reason.trim(), updatedBy: context.userId })
    .where(eq(roleAssignments.id, existing.id));

  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "role_assignment.revoked",
    resourceType: "role_assignment",
    resourceId: existing.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: { membershipId: existing.membershipId, roleKey: existing.roleKey, reason: input.reason.trim() },
  });
  await enqueueEvent(tx, {
    organizationId,
    eventType: "identity.role_assignment.revoked",
    aggregateType: "role_assignment",
    aggregateId: existing.id,
    actorUserId: context.userId,
    payload: { membershipId: existing.membershipId, roleKey: existing.roleKey },
  });
  return { ok: true };
}
