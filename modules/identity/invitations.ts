import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getSystemRole, SYSTEM_ROLES, type Portal, type RoleRelationship, type SystemRoleDefinition } from "@/server/authz/catalog";
import { can, decideRoleAssignment, holdsAsStaff, type AccessContext, type AssignmentScope } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { invitations, organizationMemberships, parties, partyUsers, roles, users } from "@/modules/identity/schema";
import { properties } from "@/modules/portfolio/schema";
import { INVITATION_LIFETIME_DAYS, hashInvitationToken, invitationPath, newInvitationToken } from "@/modules/identity/invitation-tokens";
import { APP_NAME } from "@/server/config/brand";
import { phoneDigits, validPhone } from "@/server/format/phone";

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
  contactId: z.uuid().optional(),
  displayName: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((value) => (value ? value : undefined)),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .refine((value) => validPhone(value))
    .transform((value) => phoneDigits(value) || undefined),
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

/** A current contractor contact without a login (contractor role). */
export interface InvitableContact {
  id: string;
  name: string;
  email: string | null;
  contractorName: string;
}

export interface InvitationOptions {
  roles: InvitableRole[];
  properties: { id: string; name: string; reference: string }[];
  parties: InvitableParty[];
  contacts: InvitableContact[];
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

  let contactRows: InvitableContact[] = [];
  if (holdsAsStaff(context, "contractor.view") && offered.some((role) => role.relationship === "contractor")) {
    const result = await tx.execute<{ id: string; name: string; email: string | null; contractor_name: string }>(sql`
      select k.id, k.name, k.email, c.name as contractor_name
      from contractors.contacts k
      join contractors.contractors c on c.id = k.contractor_id
      where k.active and c.status <> 'do_not_use'
        and not exists (select 1 from contractors.contact_users cu where cu.contact_id = k.id)
        and not exists (
          select 1 from identity.invitations i
          where i.contractor_contact_id = k.id and i.redeemed_at is null and i.revoked_at is null and i.expires_at > now()
        )
      order by c.name, k.name
      limit 500
    `);
    contactRows = result.rows.map((row) => ({ id: row.id, name: row.name, email: row.email, contractorName: row.contractor_name }));
  }

  let partyRows: InvitableParty[] = [];
  if (can(context, "party.view") && offered.some((role) => role.relationship === "ownership" || role.relationship === "occupancy")) {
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
    contacts: contactRows,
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
  relationship: "ownership" | "occupancy",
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
      ? "That record owns no property."
      : "That record has no current lease.";
  }
  return null;
}

/** A contractor contact must be current, at a usable company, and not have a login yet. */
async function contactProblem(tx: Transaction, contactId: string): Promise<string | null> {
  const result = await tx.execute<{ active: boolean; status: string; linked: boolean }>(sql`
    select k.active, c.status, exists (select 1 from contractors.contact_users cu where cu.contact_id = k.id) as linked
    from contractors.contacts k join contractors.contractors c on c.id = k.contractor_id
    where k.id = ${contactId}::uuid`);
  const row = result.rows[0];
  if (!row || !row.active) return "Select a contact.";
  if (row.status === "do_not_use") return "That contractor is marked Do Not Use.";
  if (row.linked) return "That contact already has a login.";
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
    if (field === "phone") throw validationFailed("Enter a 10-digit phone number.", { field: "phone" });
    throw validationFailed("Check the details and try again.", { field });
  }
  const input = parsed.data;

  const role = getSystemRole(input.roleKey);
  if (!role) throw validationFailed("Select a role.", { field: "roleKey" });
  if (input.scope === "property" && !input.propertyId) {
    throw validationFailed("Select a property.", { field: "propertyId" });
  }
  if (input.scope === "property") {
    const [property] = await tx
      .select({ id: properties.id })
      .from(properties)
      .where(and(eq(properties.id, input.propertyId!), isNull(properties.archivedAt)));
    if (!property) throw validationFailed("Select a property.", { field: "propertyId" });
  }
  const partyRelationship = role.relationship === "ownership" || role.relationship === "occupancy" ? role.relationship : null;
  if (partyRelationship && !input.partyId) {
    throw validationFailed(partyRelationship === "ownership" ? "Select an owner." : "Select a tenant.", { field: "partyId" });
  }
  if (!partyRelationship && input.partyId) {
    throw validationFailed("Only landlords and tenants link to a record.", { field: "partyId" });
  }
  if (role.relationship === "contractor" && !input.contactId) {
    throw validationFailed("Select a contact.", { field: "contactId" });
  }
  if (role.relationship !== "contractor" && input.contactId) {
    throw validationFailed("Only contractors link to a contact.", { field: "contactId" });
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
        ? "You can't invite yourself."
        : "You can't give that access.",
    );
  }

  if (existing?.membershipStatus === "suspended") {
    return conflict(`${input.email} is suspended.`);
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

  if (input.partyId && partyRelationship) {
    const problem = await partyProblem(tx, context, partyRelationship, input.partyId);
    if (problem) throw validationFailed(problem, { field: "partyId" });
  }
  if (input.contactId) {
    const problem = await contactProblem(tx, input.contactId);
    if (problem) throw validationFailed(problem, { field: "contactId" });
  }

  // One open invitation per address. An expired one is cancelled and replaced.
  const [pending] = await tx
    .select({ id: invitations.id, expired: sql<boolean>`${invitations.expiresAt} <= now()` })
    .from(invitations)
    .where(and(eq(invitations.email, input.email), isNull(invitations.redeemedAt), isNull(invitations.revokedAt)));
  if (pending && !pending.expired) {
    return conflict(`${input.email} already has a pending invitation.`);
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
      contractorContactId: input.contactId ?? null,
      displayName: input.displayName ?? null,
      phone: input.phone ?? null,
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
      contractorContactId: input.contactId ?? null,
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
    return denied("You can't give that access.");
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
  if (!updated) return conflict("This invitation changed. Refresh the page.");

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

export interface InvitationEmail {
  invitationId: string;
  to: string;
  toName: string | null;
  subject: string;
  text: string;
}

/**
 * The email for a waiting invitation, sent from the inviter's own Gmail when
 * they press Email Invitation. The link's token must match the invitation, so
 * only someone who just created or renewed the link can send it, and only to
 * the invited address.
 */
export async function invitationEmail(
  tx: Transaction,
  context: AccessContext,
  input: { invitationId: string; token: string; origin: string },
): Promise<{ ok: true; email: InvitationEmail } | { ok: false; error: AppError }> {
  if (!can(context, "membership.invite")) return denied("You can't invite people to this workspace.");
  const tokenHash = hashInvitationToken(input.token);
  if (!tokenHash || !z.uuid().safeParse(input.invitationId).success) throw notFoundError("Invitation not found.");
  const result = await tx.execute<{
    email: string;
    display_name: string | null;
    token_hash: string;
    expires_at: Date | string;
    redeemed: boolean;
    revoked: boolean;
    expired: boolean;
    role_key: string;
    inviter_name: string | null;
  }>(sql`
    select i.email, i.display_name, i.token_hash, i.expires_at, i.redeemed_at is not null as redeemed, i.revoked_at is not null as revoked,
      i.expires_at <= now() as expired, r.key as role_key, up.display_name as inviter_name
    from identity.invitations i
    join identity.roles r on r.id = i.role_id
    left join identity.user_profiles up on up.user_id = ${context.userId}::uuid
    where i.id = ${input.invitationId}::uuid`);
  const row = result.rows[0];
  if (!row || row.token_hash !== tokenHash) throw notFoundError("Invitation not found.");
  if (row.redeemed) return conflict("This invitation has already been accepted.");
  if (row.revoked) return conflict("This invitation was cancelled.");
  if (row.expired) return conflict("This link has expired. Create a new link.");

  const organization = context.organization.name;
  const role = getSystemRole(row.role_key)?.name ?? "Member";
  const expires = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: context.organization.timezone }).format(new Date(row.expires_at));
  const greeting = row.display_name ? `Hi ${row.display_name},` : "Hi,";
  const inviter = row.inviter_name ?? organization;
  return {
    ok: true,
    email: {
      invitationId: input.invitationId,
      to: row.email,
      toName: row.display_name,
      subject: `Join ${organization} on ${APP_NAME}`,
      text: [
        greeting,
        "",
        `${inviter} invited you to ${organization} on ${APP_NAME} as ${role}.`,
        "",
        "Accept the invitation:",
        `${input.origin}${invitationPath(input.token)}`,
        "",
        `This link expires on ${expires}.`,
        "",
        inviter,
      ].join("\n"),
    },
  };
}

/** Records that the inviter emailed the link (no address or token in the details). */
export async function recordInvitationEmailed(tx: Transaction, context: AccessContext, invitationId: string): Promise<void> {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "invitation.emailed",
    resourceType: "invitation",
    resourceId: invitationId,
    outcome: "success",
    details: { via: "gmail" },
  });
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export interface PendingInvitationView {
  id: string;
  email: string;
  displayName: string | null;
  phone: string | null;
  roleKey: string;
  roleName: string;
  scopeLabel: string | null;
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
    phone: string | null;
    role_key: string;
    role_name: string;
    scope_type: string;
    property_name: string | null;
    party_name: string | null;
    contractor_name: string | null;
    invited_by_name: string | null;
    expires_at: Date | string;
    expired: boolean;
    sent_count: number;
  }>(sql`
    select i.id, i.email, i.display_name, i.phone, r.key as role_key, r.name as role_name, i.scope_type,
      p.name as property_name, coalesce(pa.display_name, k.name) as party_name, kc.name as contractor_name,
      up.display_name as invited_by_name, i.expires_at, i.expires_at <= now() as expired, i.sent_count
    from identity.invitations i
    join identity.roles r on r.id = i.role_id
    left join portfolio.properties p on p.id = i.property_id
    left join identity.parties pa on pa.id = i.party_id
    left join contractors.contacts k on k.id = i.contractor_contact_id
    left join contractors.contractors kc on kc.id = k.contractor_id
    left join identity.user_profiles up on up.user_id = i.invited_by
    where i.redeemed_at is null and i.revoked_at is null
    order by i.created_at desc
    limit 200
  `);
  return result.rows.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    phone: row.phone,
    roleKey: row.role_key,
    roleName: row.role_name,
    scopeLabel: row.contractor_name ?? accessScopeLabel(row.role_key, row.scope_type, row.property_name),
    partyName: row.party_name,
    invitedByName: row.invited_by_name,
    expiresAt: new Date(row.expires_at),
    expired: row.expired,
    linksIssued: Number(row.sent_count),
  }));
}

/**
 * The property a grant is limited to, or null when the role name says it all:
 * organization-wide staff access, and landlord or tenant access (which
 * ownership and occupancy records narrow).
 */
export function accessScopeLabel(roleKey: string, scopeType: string, propertyName: string | null): string | null {
  if (getSystemRole(roleKey)?.relationship) return null;
  if (scopeType === "property") return propertyName ?? "Property";
  if (scopeType === "property_group") return "Property Group";
  return null;
}
