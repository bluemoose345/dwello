import { sql } from "drizzle-orm";
import { can, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { forbidden } from "@/server/http/errors";
import { accessScopeLabel } from "@/modules/identity/invitations";

export interface MemberAccessView {
  roleKey: string;
  roleName: string;
  scopeLabel: string | null;
  temporaryUntil: Date | null;
}

export interface MemberView {
  userId: string;
  membershipId: string;
  displayName: string;
  email: string;
  phone: string | null;
  membershipStatus: string;
  accountStatus: string;
  lastSignInAt: Date | null;
  linkedRecord: string | null;
  access: MemberAccessView[];
  isYou: boolean;
}

/**
 * Everyone with a membership in the current organization and the access they
 * hold now. Needs membership.view for the whole organization; a manager
 * limited to some properties does not see the full directory.
 */
export async function listMembers(tx: Transaction, context: AccessContext): Promise<MemberView[]> {
  if (!can(context, "membership.view")) throw forbidden("You can't see the people in this workspace.");

  const members = await tx.execute<{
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
    where m.organization_id = ${context.organization.id}
    order by coalesce(up.display_name, u.email)
    limit 500
  `);

  const grants = await tx.execute<{
    membership_id: string;
    role_key: string;
    role_name: string;
    scope_type: string;
    property_name: string | null;
    effective_until: Date | string | null;
  }>(sql`
    select ra.membership_id, r.key as role_key, r.name as role_name, ra.scope_type,
      p.name as property_name, ra.effective_until
    from identity.role_assignments ra
    join identity.roles r on r.id = ra.role_id
    left join portfolio.properties p on p.id = ra.property_id
    where ra.revoked_at is null
      and ra.effective_from <= now()
      and (ra.effective_until is null or ra.effective_until > now())
    order by r.name, p.name
  `);

  const accessByMembership = new Map<string, MemberAccessView[]>();
  for (const grant of grants.rows) {
    const list = accessByMembership.get(grant.membership_id) ?? [];
    list.push({
      roleKey: grant.role_key,
      roleName: grant.role_name,
      scopeLabel: accessScopeLabel(grant.role_key, grant.scope_type, grant.property_name),
      temporaryUntil: grant.effective_until ? new Date(grant.effective_until) : null,
    });
    accessByMembership.set(grant.membership_id, list);
  }

  const contractorOf = new Map(members.rows.map((row) => [row.membership_id, row.contractor_name]));
  for (const [membershipId, list] of accessByMembership) {
    const company = contractorOf.get(membershipId);
    if (!company) continue;
    for (const access of list) if (access.roleKey === "contractor") access.scopeLabel = company;
  }

  return members.rows.map((row) => ({
    userId: row.user_id,
    membershipId: row.membership_id,
    displayName: row.display_name ?? row.email,
    email: row.email,
    phone: row.phone,
    membershipStatus: row.membership_status,
    accountStatus: row.account_status,
    lastSignInAt: row.last_sign_in_at ? new Date(row.last_sign_in_at) : null,
    linkedRecord: row.linked_record ?? row.contractor_name,
    access: accessByMembership.get(row.membership_id) ?? [],
    isYou: row.user_id === context.userId,
  }));
}
