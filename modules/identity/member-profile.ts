import { and, eq, sql } from "drizzle-orm";
import { accessBasis, can, type AccessContext } from "@/server/authz/policy";
import { loadAccessContext } from "@/server/authz/access-context";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { phoneDigits, validPhone } from "@/server/format/phone";
import { MAX_DISPLAY_NAME } from "@/modules/identity/profile-limits";
import { organizationMemberships } from "@/modules/identity/schema";

/**
 * Who may change a member's contact details (name, phone, email) on the
 * member page. Deny by default:
 *
 * - Administrators (membership.manage across the workspace): anyone.
 * - Property managers (party.manage as staff): tenants and landlords only, and
 *   only when their grant covers every property the person rents or owns now.
 * - Everyone: their own phone. Their own name and email change on Account.
 *
 * A name and an email address belong to the person, not the workspace, so a
 * manager can change them only for someone who belongs to no other workspace.
 * The phone number is per workspace.
 */
export interface MemberEditRights {
  phone: boolean;
  /** Name and email address. */
  profile: boolean;
}

const NONE: MemberEditRights = { phone: false, profile: false };

export interface MemberFacts {
  isYou: boolean;
  ended: boolean;
  otherWorkspaces: boolean;
}

/** Pure decision; `target` is the member's own access in this workspace (null when they have none now). */
export function memberEditRights(viewer: AccessContext, target: AccessContext | null, facts: MemberFacts): MemberEditRights {
  if (facts.ended) return NONE;
  if (facts.isYou) return { phone: true, profile: false };
  const manages = managesMember(viewer, target);
  return { phone: manages, profile: manages && !facts.otherWorkspaces };
}

function managesMember(viewer: AccessContext, target: AccessContext | null): boolean {
  if (can(viewer, "membership.manage")) return true;
  if (!target) return false;
  // Staff and contractor logins are the administrators' to change.
  if (target.grants.length === 0 || target.grants.some((grant) => grant.relationship !== "occupancy" && grant.relationship !== "ownership")) return false;
  const propertyIds = new Set<string>([...target.ownedPropertyIds, ...target.occupiedUnits.values()]);
  if (propertyIds.size === 0) return false;
  return [...propertyIds].every((propertyId) => accessBasis(viewer, "party.manage", { kind: "property", propertyId }) === "staff");
}

export interface MemberTarget {
  membershipId: string;
  userId: string;
  status: string;
}

/** The member's row in this workspace, or a 404. */
export async function findMember(tx: Transaction, context: AccessContext, membershipId: string): Promise<MemberTarget> {
  if (!/^[0-9a-f-]{36}$/i.test(membershipId)) throw notFoundError("Member not found.");
  const [membership] = await tx
    .select({ membershipId: organizationMemberships.id, userId: organizationMemberships.userId, status: organizationMemberships.status })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.id, membershipId), eq(organizationMemberships.organizationId, context.organization.id)));
  if (!membership) throw notFoundError("Member not found.");
  return membership;
}

/** What the viewer may change for this member, from current grants, scope and workspaces. */
export async function loadMemberEditRights(tx: Transaction, context: AccessContext, member: MemberTarget): Promise<MemberEditRights> {
  const isYou = member.userId === context.userId;
  if (member.status === "ended") return NONE;
  if (isYou) return memberEditRights(context, null, { isYou, ended: false, otherWorkspaces: false });
  // Nobody without membership.manage or party.manage can change anyone else; skip the lookups.
  if (!can(context, "membership.manage") && !context.grants.some((grant) => grant.relationship === null && grant.permissions.has("party.manage"))) return NONE;
  const target = await loadAccessContext(tx, member.userId, context.organization.id);
  const other = await tx.execute<{ other: boolean }>(sql`select identity.member_in_other_workspaces(${member.userId}::uuid) as other`);
  return memberEditRights(context, target, { isYou, ended: false, otherWorkspaces: other.rows[0]?.other !== false });
}

export type MemberDetailsResult = { ok: true } | { ok: false; error: AppError };

/** Same clean-up as the person's own name on Account. */
export function cleanDisplayName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Saves a member's phone and, when given, their name. Each change is checked
 * against memberEditRights and audited without the values themselves.
 */
export async function saveMemberDetails(
  tx: Transaction,
  context: AccessContext,
  input: { membershipId: string; phone: string; displayName?: string },
): Promise<MemberDetailsResult> {
  const member = await findMember(tx, context, input.membershipId);
  const rights = await loadMemberEditRights(tx, context, member);
  const wantsName = input.displayName !== undefined;
  if (!rights.phone || (wantsName && !rights.profile)) {
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "membership.details_change",
      resourceType: "organization_membership",
      resourceId: member.membershipId,
      outcome: "denied",
      details: { userId: member.userId },
    });
    return { ok: false, error: forbidden("You can't change this person.") };
  }

  const name = wantsName ? cleanDisplayName(input.displayName ?? "") : null;
  if (wantsName && (!name || name.length > MAX_DISPLAY_NAME)) throw validationFailed("Enter a name.", { field: "displayName" });
  if (!validPhone(input.phone)) throw validationFailed("Enter a 10-digit phone number.", { field: "phone" });
  const phone = phoneDigits(input.phone) || null;

  const phoneChanged = await tx
    .update(organizationMemberships)
    .set({ phone, updatedBy: context.userId })
    .where(and(eq(organizationMemberships.id, member.membershipId), sql`${organizationMemberships.phone} is distinct from ${phone}`))
    .returning({ id: organizationMemberships.id });
  if (phoneChanged.length > 0) {
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "membership.phone_changed",
      resourceType: "organization_membership",
      resourceId: member.membershipId,
      outcome: "success",
      // The number itself stays out of the audit log.
      details: { userId: member.userId, cleared: phone === null },
    });
  }

  if (name) {
    const renamed = await tx.execute<{ changed: boolean }>(sql`select identity.set_member_display_name(${member.userId}::uuid, ${name}) as changed`);
    if (renamed.rows[0]?.changed) {
      await recordAudit(tx, {
        organizationId: context.organization.id,
        actorUserId: context.userId,
        action: "user.name_changed",
        resourceType: "user",
        resourceId: member.userId,
        outcome: "success",
        details: { membershipId: member.membershipId },
      });
    }
  }
  return { ok: true };
}
