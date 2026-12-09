import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getSystemRole, SYSTEM_ROLES, type Portal, type RoleRelationship, type SystemRoleDefinition } from "@/server/authz/catalog";
import { can, decideRoleAssignment, type AccessContext, type AssignmentScope } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { invitations, organizationMemberships, parties, partyUsers, roles, users } from "@/modules/identity/schema";
import { properties } from "@/modules/portfolio/schema";
import { INVITATION_LIFETIME_DAYS, newInvitationToken } from "@/modules/identity/invitation-tokens";

/**
 * Invitations, administrator side (spec 3). Everything runs inside withScope()
 * for the administrator's organization, so row level security already limits
 * rows to it; these functions add the permission and no-self-escalation
 * checks. Dwello never sends the link: the raw token is returned once, to the
 * administrator, who copies it and sends it themselves.
 */

/** Target membership id used when the invitee is not a member yet (never equals a real id). */
const NEW_MEMBER = "invitee";

const LIFETIME = sql`now() + make_interval(days => ${INVITATION_LIFETIME_DAYS})`;

interface Meta {
  correlationId?: string;
}

export type InviteScope = "organization" | "property";

export const createInvitationInput = z.object({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email()),
  roleKey: z.string().trim().min(1).max(64),
  scope: z.enum(["organization", "property"]),
  propertyId: z.uuid().optional(),
  partyId: z.uuid().optional(),
  displayName: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((value) => (value ? value : undefined)),
});
export type CreateInvitationInput = z.infer<typeof createInvitationInput>;

export type InvitationResult =
  | { ok: true; invitationId: string; email: string; token: string; expiresAt: Date }
  | { ok: false; error: AppError };

function denied(message: string): { ok: false; error: AppError } {
  return { ok: false, error: forbidden(message) };
}

function conflict(message: string): { ok: false; error: AppError } {
  return { ok: false, error: new AppError("conflict", message) };
}

function toScope(scope: InviteScope, propertyId?: string | null): AssignmentScope {
  return scope === "organization" ? { scopeType: "organization" } : { scopeType: "property", propertyId: propertyId ?? null };
}

function requireInvitePermission(context: AccessContext): void {
  if (!can(context, "membership.invite")) throw forbidden("You can't invite people to this workspace.");
}

// ---------------------------------------------------------------------------
// What the invite form may offer
// ---------------------------------------------------------------------------

export interface InvitableRole {
  key: string;
  name: string;
  description: string;
  portal: Portal;
  relationship: RoleRelationship | null;
  /** The whole organization ("All properties") may be chosen. */
  organizationScope: boolean;
  /** Single properties this role may be granted for. */
  propertyIds: string[];
}

export interface InvitableParty {
  id: string;
  displayName: string;
  email: string | null;
  partyType: string;
  isOwner: boolean;
  isOccupant: boolean;
}

export interface InvitationOptions {
  roles: InvitableRole[];
  properties: { id: string; name: string; reference: string }[];
  parties: InvitableParty[];
}

/**
 * Roles the administrator can hand out without exceeding their own authority
 * (decideRoleAssignment, the same rule grantRole uses), the properties each
 * role can be limited to, and the owner and occupant records that do not have
 * a login yet.
 */
export async function invitationOptions(tx: Transaction, context: AccessContext): Promise<InvitationOptions> {
  requireInvitePermission(context);

  const propertyRows = await tx
    .select({ id: properties.id, name: properties.name, reference: properties.reference })
    .from(properties)
    .where(isNull(properties.archivedAt))
    .orderBy(asc(properties.name));

  const offered: InvitableRole[] = [];
  const usedPropertyIds = new Set<string>();
  for (const role of SYSTEM_ROLES as readonly SystemRoleDefinition[]) {
    const organizationScope =
      role.assignableScopes.includes("organization") &&
      decideRoleAssignment(context, role, { scopeType: "organization" }, NEW_MEMBER).allowed;
    const propertyIds = role.assignableScopes.includes("property")
      ? propertyRows
          .filter((property) => decideRoleAssignment(context, role, { scopeType: "property", propertyId: property.id }, NEW_MEMBER).allowed)
          .map((property) => property.id)
      : [];
    if (!organizationScope && propertyIds.length === 0) continue;
    for (const id of propertyIds) usedPropertyIds.add(id);
    offered.push({
      key: role.key,
      name: role.name,
      description: role.description,
      portal: role.portal,
      relationship: role.relationship,
      organizationScope,
      propertyIds,
    });
  }

  let partyRows: InvitableParty[] = [];
  if (can(context, "party.view") && offered.some((role) => role.relationship !== null)) {
    const today = sql`(now() at time zone ${context.organization.timezone})::date`;
    const result = await tx.execute<{
      id: string;
      display_name: string;
      email: string | null;
      party_type: string;
      is_owner: boolean;
      is_occupant: boolean;
    }>(sql`
      select p.id, p.display_name, p.email, p.party_type,
        exists (
          select 1 from portfolio.property_ownerships po
          where po.owner_party_id = p.id and (po.ends_on is null or po.ends_on > ${today})
        ) as is_owner,
        exists (
          select 1 from portfolio.occupancy_members om
          join portfolio.occupancies o on o.id = om.occupancy_id
          where om.party_id = p.id
            and o.status in ('pending', 'active')
            and (o.ends_on is null or o.ends_on > ${today})
            and (om.ends_on is null or om.ends_on > ${today})
        ) as is_occupant
      from identity.parties p
      where p.archived_at is null
        and not exists (select 1 from identity.party_users pu where pu.party_id = p.id)
        and not exists (
          select 1 from identity.invitations i
          where i.party_id = p.id and i.redeemed_at is null and i.revoked_at is null and i.expires_at > now()
        )
      order by p.display_name
    `);
    partyRows = result.rows
      .filter((row) => row.is_owner || row.is_occupant)
      .map((row) => ({
        id: row.id,
        displayName: row.display_name,
        email: row.email,
        partyType: row.party_type,
        isOwner: row.is_owner,
        isOccupant: row.is_occupant,
      }));
  }

  return {
    roles: offered,
    properties: propertyRows.filter((property) => usedPropertyIds.has(property.id)),
    parties: partyRows,
  };
}

// ---------------------------------------------------------------------------
// Create, renew and cancel
// ---------------------------------------------------------------------------

async function auditDenied(
  tx: Transaction,
  context: AccessContext,
  action: string,
  resourceId: string | null,
  details: Record<string, unknown>,
  meta: Meta,
): Promise<void> {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action,
    resourceType: "invitation",
    resourceId,
    outcome: "denied",
    correlationId: meta.correlationId,
    details,
  });
}

/** The relationship an invited party must have for a relationship role. */
async function partyProblem(
  tx: Transaction,
  context: AccessContext,
  relationship: RoleRelationship,
  partyId: string,
): Promise<string | null> {
  const [party] = await tx
    .select({ id: parties.id, archivedAt: parties.archivedAt })
    .from(parties)
    .where(eq(parties.id, partyId));
  if (!party || party.archivedAt) return "Choose a person or company recorded in this workspace.";

  const [linked] = await tx.select({ userId: partyUsers.userId }).from(partyUsers).where(eq(partyUsers.partyId, partyId));
  if (linked) return "That person or company already has a login.";

  const today = sql`(now() at time zone ${context.organization.timezone})::date`;
  const result =
    relationship === "ownership"
      ? await tx.execute<{ ok: boolean }>(sql`
          select exists (
            select 1 from portfolio.property_ownerships po
            where po.owner_party_id = ${partyId} and (po.ends_on is null or po.ends_on > ${today})
          ) as ok`)
      : await tx.execute<{ ok: boolean }>(sql`
          select exists (
            select 1 from portfolio.occupancy_members om
            join portfolio.occupancies o on o.id = om.occupancy_id
            where om.party_id = ${partyId}
              and o.status in ('pending', 'active')
              and (o.ends_on is null or o.ends_on > ${today})
              and (om.ends_on is null or om.ends_on > ${today})
          ) as ok`);
  if (!result.rows[0]?.ok) {
    return relationship === "ownership"
      ? "Landlord access needs an owner of a property. That record doesn't own one."
      : "Tenant access needs someone living in a unit. That record isn't on a current lease.";
  }
  return null;
}

/**
 * Creates an invitation and returns its link token (shown once). Enforces:
 * membership.invite; the role and scope pass decideRoleAssignment (no granting
 * beyond your own authority, no inviting yourself); relationship roles name
 * the owner or occupant record; one open invitation per email address.
 */
export async function createInvitation(
  tx: Transaction,
  context: AccessContext,
  rawInput: unknown,
  meta: Meta = {},
): Promise<InvitationResult> {
  const organizationId = context.organization.id;
  if (!can(context, "membership.invite")) {
    await auditDenied(tx, context, "invitation.create", null, { reason: "missing_membership_invite" }, meta);
    return denied("You can't invite people to this workspace.");
  }

  const parsed = createInvitationInput.safeParse(rawInput);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "email") throw validationFailed("Enter a valid email address.", { field: "email" });
    throw validationFailed("Check the invitation details and try again.", { field });
  }
  const input = parsed.data;

  const role = getSystemRole(input.roleKey);
  if (!role) throw validationFailed("Choose the kind of access to give.", { field: "roleKey" });
  if (input.scope === "property" && !input.propertyId) {
    throw validationFailed("Choose a property.", { field: "propertyId" });
  }
  if (input.scope === "property") {
    const [property] = await tx
      .select({ id: properties.id })
      .from(properties)
      .where(and(eq(properties.id, input.propertyId!), isNull(properties.archivedAt)));
    if (!property) throw validationFailed("Choose a property.", { field: "propertyId" });
  }
  if (role.relationship && !input.partyId) {
    throw validationFailed(
      role.relationship === "ownership" ? "Choose which owner this login is for." : "Choose which tenant this login is for.",
      { field: "partyId" },
    );
  }
  if (!role.relationship && input.partyId) {
    throw validationFailed("Only landlord and tenant access is linked to an owner or tenant record.", { field: "partyId" });
  }

  const scope = toScope(input.scope, input.propertyId);

  // Is the address already a member here? (Row level security shows members of this organization only.)
  const [existing] = await tx
    .select({ userId: users.id, membershipId: organizationMemberships.id, membershipStatus: organizationMemberships.status })
    .from(users)
    .innerJoin(
      organizationMemberships,
      and(eq(organizationMemberships.userId, users.id), eq(organizationMemberships.organizationId, organizationId)),
    )
    .where(eq(users.email, input.email));

  // Inviting your own address is caught here: your membership is the target.
  const decision = decideRoleAssignment(context, role, scope, existing?.membershipId ?? NEW_MEMBER);
  if (!decision.allowed) {
    await auditDenied(
      tx,
      context,
      "invitation.create",
      null,
      { email: input.email, roleKey: role.key, scope, reason: decision.reason },
      meta,
    );
    return denied(
      decision.reason === "self_assignment"
        ? "You can't invite yourself or change your own access."
        : "You can't give that access. You can only give access you hold yourself.",
    );
  }

  if (existing?.membershipStatus === "suspended") {
    return conflict(`${input.email} is suspended in this workspace. An invitation can't lift a suspension.`);
  }
  if (existing) {
    const same = await tx.execute<{ id: string }>(sql`
      select ra.id from identity.role_assignments ra
      join identity.roles r on r.id = ra.role_id
      where ra.membership_id = ${existing.membershipId}
        and r.key = ${role.key}
        and ra.scope_type = ${scope.scopeType}
        and ra.property_id is not distinct from ${scope.propertyId ?? null}::uuid
        and ra.revoked_at is null
        and (ra.effective_until is null or ra.effective_until > now())
      limit 1`);
    if (same.rows.length > 0) return conflict(`${input.email} already has this access.`);
  }

  if (input.partyId && role.relationship) {
    const problem = await partyProblem(tx, context, role.relationship, input.partyId);
    if (problem) throw validationFailed(problem, { field: "partyId" });
  }

  // One open invitation per address. An expired one is cancelled and replaced.
  const [pending] = await tx
    .select({ id: invitations.id, expired: sql<boolean>`${invitations.expiresAt} <= now()` })
    .from(invitations)
    .where(and(eq(invitations.email, input.email), isNull(invitations.redeemedAt), isNull(invitations.revokedAt)));
  if (pending && !pending.expired) {
    return conflict(
      `${input.email} already has an invitation waiting. Use “New link” on it below, or cancel it first.`,
    );
  }
  if (pending) {
    await tx
      .update(invitations)
      .set({ revokedAt: new Date(), revokedBy: context.userId, updatedBy: context.userId })
      .where(eq(invitations.id, pending.id));
    await recordAudit(tx, {
      organizationId,
      actorUserId: context.userId,
      action: "invitation.revoked",
      resourceType: "invitation",
      resourceId: pending.id,
      outcome: "success",
      correlationId: meta.correlationId,
      details: { reason: "expired_and_replaced" },
    });
  }

  const [roleRow] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.key, role.key));
  if (!roleRow) throw new AppError("internal_error", "Role catalog is not seeded.");

  const { token, tokenHash } = newInvitationToken();
  const [created] = await tx
    .insert(invitations)
    .values({
      organizationId,
      email: input.email,
      tokenHash,
      roleId: roleRow.id,
      scopeType: scope.scopeType,
      propertyId: scope.propertyId ?? null,
      propertyGroupId: null,
      partyId: input.partyId ?? null,
      displayName: input.displayName ?? null,
      expiresAt: LIFETIME,
      invitedBy: context.userId,
      createdBy: context.userId,
      updatedBy: context.userId,
    })
    .returning({ id: invitations.id, expiresAt: invitations.expiresAt });
  if (!created) throw new Error("Invitation insert returned no row");

  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "invitation.created",
    resourceType: "invitation",
    resourceId: created.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: {
      email: input.email,
      roleKey: role.key,
      scope,
      partyId: input.partyId ?? null,
      expiresAt: created.expiresAt.toISOString(),
    },
  });

  return { ok: true, invitationId: created.id, email: input.email, token, expiresAt: created.expiresAt };
}

interface InvitationRow {
  id: string;
  email: string;
  roleKey: string;
  scopeType: string;
  propertyId: string | null;
  propertyGroupId: string | null;
  redeemedAt: Date | null;
  revokedAt: Date | null;
}

async function loadInvitation(tx: Transaction, invitationId: string): Promise<InvitationRow> {
  if (!z.uuid().safeParse(invitationId).success) throw notFoundError("Invitation not found.");
  const [row] = await tx
    .select({
      id: invitations.id,
      email: invitations.email,
      roleKey: roles.key,
      scopeType: invitations.scopeType,
      propertyId: invitations.propertyId,
      propertyGroupId: invitations.propertyGroupId,
      redeemedAt: invitations.redeemedAt,
      revokedAt: invitations.revokedAt,
    })
    .from(invitations)
    .innerJoin(roles, eq(roles.id, invitations.roleId))
    .where(eq(invitations.id, invitationId));
  if (!row) throw notFoundError("Invitation not found.");
  return row;
}

/**
 * Issues a new link for a waiting invitation (spec: resend). The old link
 * stops working, the expiry restarts, and the person issuing it must still be
 * able to give that access.
 */
export async function renewInvitationLink(
  tx: Transaction,
  context: AccessContext,
  invitationId: string,
  meta: Meta = {},
): Promise<InvitationResult> {
  if (!can(context, "membership.invite")) {
    await auditDenied(tx, context, "invitation.renew", null, { reason: "missing_membership_invite" }, meta);
    return denied("You can't invite people to this workspace.");
  }
  const invitation = await loadInvitation(tx, invitationId);
  if (invitation.redeemedAt) return conflict("This invitation has already been accepted.");
  if (invitation.revokedAt) return conflict("This invitation was cancelled.");

  const role = getSystemRole(invitation.roleKey);
  const scope: AssignmentScope = {
    scopeType: invitation.scopeType as AssignmentScope["scopeType"],
    propertyId: invitation.propertyId,
    propertyGroupId: invitation.propertyGroupId,
  };
  const decision = role ? decideRoleAssignment(context, role, scope, NEW_MEMBER) : null;
  if (!decision?.allowed) {
    await auditDenied(tx, context, "invitation.renew", invitation.id, { reason: decision?.reason ?? "unknown_role" }, meta);
    return denied("You can't give that access. You can only give access you hold yourself.");
  }

  const { token, tokenHash } = newInvitationToken();
  const [updated] = await tx
    .update(invitations)
    .set({
      tokenHash,
      expiresAt: LIFETIME,
      sentCount: sql`${invitations.sentCount} + 1`,
      lastSentAt: sql`now()`,
      invitedBy: context.userId,
      updatedBy: context.userId,
    })
    .where(and(eq(invitations.id, invitation.id), isNull(invitations.redeemedAt), isNull(invitations.revokedAt)))
    .returning({ expiresAt: invitations.expiresAt });
  if (!updated) return conflict("This invitation changed while you were working. Refresh the page.");

  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "invitation.link_renewed",
    resourceType: "invitation",
    resourceId: invitation.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: { expiresAt: updated.expiresAt.toISOString() },
  });
  return { ok: true, invitationId: invitation.id, email: invitation.email, token, expiresAt: updated.expiresAt };
}

/** Cancels a waiting invitation; its link stops working at once. The row is kept. */
export async function revokeInvitation(
  tx: Transaction,
  context: AccessContext,
  invitationId: string,
  meta: Meta = {},
): Promise<{ ok: true } | { ok: false; error: AppError }> {
  if (!can(context, "membership.invite")) {
    await auditDenied(tx, context, "invitation.revoke", null, { reason: "missing_membership_invite" }, meta);
    return denied("You can't manage invitations in this workspace.");
  }
  const invitation = await loadInvitation(tx, invitationId);
  if (invitation.redeemedAt) return conflict("This invitation has already been accepted.");
  if (invitation.revokedAt) return { ok: true };

  await tx
    .update(invitations)
    .set({ revokedAt: new Date(), revokedBy: context.userId, updatedBy: context.userId })
    .where(and(eq(invitations.id, invitation.id), isNull(invitations.redeemedAt), isNull(invitations.revokedAt)));
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "invitation.revoked",
    resourceType: "invitation",
    resourceId: invitation.id,
    outcome: "success",
    correlationId: meta.correlationId,
    details: {},
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export interface PendingInvitationView {
  id: string;
  email: string;
  displayName: string | null;
  roleKey: string;
  roleName: string;
  scopeLabel: string;
  partyName: string | null;
  invitedByName: string | null;
  expiresAt: Date;
  expired: boolean;
  linksIssued: number;
}

/** Invitations not yet accepted or cancelled, newest first. */
export async function listPendingInvitations(tx: Transaction, context: AccessContext): Promise<PendingInvitationView[]> {
  requireInvitePermission(context);
  const result = await tx.execute<{
    id: string;
    email: string;
    display_name: string | null;
    role_key: string;
    role_name: string;
    scope_type: string;
    property_name: string | null;
    party_name: string | null;
    invited_by_name: string | null;
    expires_at: Date | string;
    expired: boolean;
    sent_count: number;
  }>(sql`
    select i.id, i.email, i.display_name, r.key as role_key, r.name as role_name, i.scope_type,
      p.name as property_name, pa.display_name as party_name, up.display_name as invited_by_name,
      i.expires_at, i.expires_at <= now() as expired, i.sent_count
    from identity.invitations i
    join identity.roles r on r.id = i.role_id
    left join portfolio.properties p on p.id = i.property_id
    left join identity.parties pa on pa.id = i.party_id
    left join identity.user_profiles up on up.user_id = i.invited_by
    where i.redeemed_at is null and i.revoked_at is null
    order by i.created_at desc
    limit 200
  `);
  return result.rows.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    roleKey: row.role_key,
    roleName: row.role_name,
    scopeLabel: accessScopeLabel(row.role_key, row.scope_type, row.property_name),
    partyName: row.party_name,
    invitedByName: row.invited_by_name,
    expiresAt: new Date(row.expires_at),
    expired: row.expired,
    linksIssued: Number(row.sent_count),
  }));
}

/**
 * Where a grant applies, in words. Landlord and tenant access is narrowed by
 * ownership and occupancy records, so "All properties" would be wrong there.
 */
export function accessScopeLabel(roleKey: string, scopeType: string, propertyName: string | null): string {
  const relationship = getSystemRole(roleKey)?.relationship ?? null;
  if (relationship === "ownership") return "Properties they own";
  if (relationship === "occupancy") return "Their own home";
  if (scopeType === "organization") return "All properties";
  if (scopeType === "property") return propertyName ?? "One property";
  return "A group of properties";
}
