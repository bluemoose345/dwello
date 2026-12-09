import { sql } from "drizzle-orm";
import { loadAccessContext } from "@/server/authz/access-context";
import { getSystemRole, type Portal, type ScopeType } from "@/server/authz/catalog";
import { can, decideRoleAssignment } from "@/server/authz/policy";
import { withAnonymousScope, withScope } from "@/server/db/scope";
import type { Database } from "@/server/db/client";
import { accessScopeLabel } from "@/modules/identity/invitations";

/**
 * Invitations, invitee side. The person opening a link has no membership, so
 * these go through the SECURITY DEFINER functions from migration 0004, which
 * check the token, expiry, email address and single use themselves.
 */

export type InvitationState = "open" | "expired" | "revoked" | "redeemed" | "unavailable";

export interface InvitationDetails {
  invitationId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  organizationTimezone: string;
  email: string;
  displayName: string | null;
  roleKey: string;
  roleName: string;
  portal: Portal;
  scopeType: ScopeType;
  propertyId: string | null;
  propertyGroupId: string | null;
  scopeLabel: string;
  partyId: string | null;
  partyName: string | null;
  invitedBy: string | null;
  inviterName: string | null;
  expiresAt: Date;
  state: InvitationState;
  /** A Dwello login already exists for this address, so the person signs in instead of choosing a password. */
  accountExists: boolean;
}

type LookupRow = {
  invitation_id: string;
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  organization_timezone: string;
  email: string;
  display_name: string | null;
  role_key: string;
  role_name: string;
  role_portal: string;
  scope_type: string;
  property_id: string | null;
  property_group_id: string | null;
  property_name: string | null;
  party_id: string | null;
  party_name: string | null;
  invited_by: string | null;
  inviter_name: string | null;
  expires_at: Date | string;
  state: string;
  account_exists: boolean;
};

/** What a link is for, or null when no invitation has that token. */
export async function lookupInvitation(tokenHash: string, database?: Database): Promise<InvitationDetails | null> {
  const rows = await withAnonymousScope(async (tx) => {
    const result = await tx.execute<LookupRow>(sql`select * from identity.lookup_invitation(${tokenHash})`);
    return result.rows;
  }, database);
  const row = rows[0];
  if (!row) return null;
  return {
    invitationId: row.invitation_id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    organizationSlug: row.organization_slug,
    organizationTimezone: row.organization_timezone,
    email: row.email,
    displayName: row.display_name,
    roleKey: row.role_key,
    roleName: row.role_name,
    portal: row.role_portal as Portal,
    scopeType: row.scope_type as ScopeType,
    propertyId: row.property_id,
    propertyGroupId: row.property_group_id,
    scopeLabel: accessScopeLabel(row.role_key, row.scope_type, row.property_name),
    partyId: row.party_id,
    partyName: row.party_name,
    invitedBy: row.invited_by,
    inviterName: row.inviter_name,
    expiresAt: new Date(row.expires_at),
    state: row.state as InvitationState,
    accountExists: row.account_exists,
  };
}

/**
 * The invitation carries the inviter's authority, so it is checked again now,
 * with the same policy code used when it was created: they must still be an
 * active member who may invite and may give this access at this scope.
 */
export async function inviterStillAuthorized(invitation: InvitationDetails, database?: Database): Promise<boolean> {
  const inviterId = invitation.invitedBy;
  if (!inviterId) return false;
  const role = getSystemRole(invitation.roleKey);
  if (!role) return false;
  const context = await withScope(
    { userId: inviterId, organizationId: invitation.organizationId },
    (tx) => loadAccessContext(tx, inviterId, invitation.organizationId),
    database,
  );
  if (!context || !can(context, "membership.invite")) return false;
  return decideRoleAssignment(
    context,
    role,
    { scopeType: invitation.scopeType, propertyId: invitation.propertyId, propertyGroupId: invitation.propertyGroupId },
    "invitee",
  ).allowed;
}

export interface VerifiedIdentity {
  provider: string;
  subject: string;
  email: string;
}

export interface RedeemedInvitation {
  userId: string;
  organizationSlug: string;
  portal: Portal;
  createdUser: boolean;
}

export const INVITATION_ERROR_CODES = [
  "invitation_not_found",
  "invitation_closed",
  "identity_required",
  "email_mismatch",
  "inviter_inactive",
  "party_unavailable",
  "self_invitation",
  "account_mismatch",
  "account_unavailable",
  "membership_suspended",
  "party_already_linked",
  "linked_to_other_party",
] as const;
export type InvitationErrorCode = (typeof INVITATION_ERROR_CODES)[number];

export class InvitationError extends Error {
  constructor(readonly code: InvitationErrorCode) {
    super(code);
    this.name = "InvitationError";
  }
}

/** The code raised by identity.redeem_invitation, from a driver or ORM error. */
export function invitationErrorCode(error: unknown): InvitationErrorCode | null {
  let current: unknown = error;
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth += 1) {
    const { code, message, cause } = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (code === "P0001" && typeof message === "string" && (INVITATION_ERROR_CODES as readonly string[]).includes(message)) {
      return message as InvitationErrorCode;
    }
    current = cause;
  }
  return null;
}

/**
 * Redeems the invitation for an identity the server has already verified
 * (a Supabase Auth user it just created, or the signed-in session). Throws
 * InvitationError for every rule the database enforces.
 */
export async function redeemInvitation(
  tokenHash: string,
  identity: VerifiedIdentity,
  displayName: string | null,
  database?: Database,
): Promise<RedeemedInvitation> {
  try {
    const rows = await withAnonymousScope(async (tx) => {
      const result = await tx.execute<{
        user_id: string;
        organization_slug: string;
        role_portal: string;
        created_user: boolean;
      }>(
        sql`select * from identity.redeem_invitation(${tokenHash}, ${identity.provider}, ${identity.subject}, ${identity.email}, ${displayName})`,
      );
      return result.rows;
    }, database);
    const row = rows[0];
    if (!row) throw new Error("redeem_invitation returned no row");
    return {
      userId: row.user_id,
      organizationSlug: row.organization_slug,
      portal: row.role_portal as Portal,
      createdUser: row.created_user,
    };
  } catch (error) {
    const code = invitationErrorCode(error);
    if (code) throw new InvitationError(code);
    throw error;
  }
}

/** Wording for each refusal, written for the person who opened the link. */
export function invitationErrorMessage(code: InvitationErrorCode): string {
  switch (code) {
    case "invitation_not_found":
    case "invitation_closed":
    case "inviter_inactive":
    case "party_unavailable":
      return "This invitation can no longer be used. Ask the person who invited you for a new link.";
    case "email_mismatch":
    case "account_mismatch":
      return "This invitation is for a different email address. Sign in with the address it was sent to.";
    case "self_invitation":
      return "You can't accept an invitation you sent yourself.";
    case "account_unavailable":
    case "membership_suspended":
      return "Your access has been paused. Contact the person who invited you.";
    case "party_already_linked":
    case "linked_to_other_party":
      return "This invitation is for a record that is already linked to another login. Ask the person who invited you to check it.";
    case "identity_required":
      return "Sign in, then open the link again.";
  }
}
