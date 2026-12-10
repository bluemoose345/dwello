import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { and, eq, ne } from "drizzle-orm";
import { requireUser, type CurrentUser } from "@/server/auth/current-user";
import { getSystemRole, PORTALS, type Portal } from "@/server/authz/catalog";
import { loadAccessContext } from "@/server/authz/access-context";
import { holdsAnywhere, type AccessContext } from "@/server/authz/policy";
import { withScope, type Transaction } from "@/server/db/scope";
import { organizationMemberships, organizations, userProfiles } from "@/modules/identity/schema";
import { APP_NAME } from "@/server/config/brand";

export interface WorkspaceSummary {
  organizationId: string;
  slug: string;
  name: string;
  portals: Portal[];
}

export function portalsFor(context: AccessContext): Portal[] {
  return (Object.keys(PORTALS) as Portal[]).filter((portal) => holdsAnywhere(context, PORTALS[portal].permission));
}

/** Whether the user is an active member of an organization other than this one. */
export async function hasOtherWorkspace(tx: Transaction, userId: string, organizationId: string): Promise<boolean> {
  const found = await tx
    .select({ id: organizationMemberships.id })
    .from(organizationMemberships)
    .where(and(eq(organizationMemberships.userId, userId), eq(organizationMemberships.status, "active"), ne(organizationMemberships.organizationId, organizationId)))
    .limit(1);
  return found.length > 0;
}

/** Switch Workspace shows only when there is somewhere else to go: another portal here or another workspace. */
export async function canSwitchWorkspace(context: AccessContext): Promise<boolean> {
  if (portalsFor(context).length > 1) return true;
  return withScope({ userId: context.userId }, (tx) => hasOtherWorkspace(tx, context.userId, context.organization.id));
}

/** Organizations where the user has an active membership, with the portals they may open. */
export async function listWorkspaces(userId: string): Promise<WorkspaceSummary[]> {
  const memberships = await withScope({ userId }, (tx) =>
    tx
      .select({ organizationId: organizations.id, slug: organizations.slug, name: organizations.name })
      .from(organizationMemberships)
      .innerJoin(organizations, eq(organizations.id, organizationMemberships.organizationId))
      .where(and(eq(organizationMemberships.userId, userId), eq(organizationMemberships.status, "active")))
      .orderBy(organizations.name),
  );

  const workspaces: WorkspaceSummary[] = [];
  for (const membership of memberships) {
    const context = await withScope({ userId, organizationId: membership.organizationId }, (tx) =>
      loadAccessContext(tx, userId, membership.organizationId),
    );
    if (context) workspaces.push({ ...membership, portals: portalsFor(context) });
  }
  return workspaces;
}

export interface WorkspaceAccess {
  user: CurrentUser;
  displayName: string;
  /** The profile photo's URL (versioned, so browsers may keep it), or null. */
  photoUrl: string | null;
  context: AccessContext;
}

/**
 * Resolves a workspace from its URL slug for the signed-in user. Responds 404
 * when the organization does not exist or the user has no active membership,
 * so the URL never reveals which organizations exist.
 */
export const getWorkspaceAccess = cache(async (slug: string): Promise<WorkspaceAccess> => {
  const user = await requireUser();
  const result = await withScope({ userId: user.id }, async (tx) => {
    const [organization] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, slug));
    const [profile] = await tx
      .select({ displayName: userProfiles.displayName, photoUpdatedAt: userProfiles.photoUpdatedAt })
      .from(userProfiles)
      .where(eq(userProfiles.userId, user.id));
    return {
      organizationId: organization?.id,
      displayName: profile?.displayName ?? `${APP_NAME} User`,
      photoUrl: profile?.photoUpdatedAt ? `/account/photo?v=${profile.photoUpdatedAt.getTime()}` : null,
    };
  });
  if (!result.organizationId) notFound();

  const organizationId = result.organizationId;
  const context = await withScope({ userId: user.id, organizationId }, (tx) =>
    loadAccessContext(tx, user.id, organizationId),
  );
  if (!context) notFound();
  return { user, displayName: result.displayName, photoUrl: result.photoUrl, context };
});

export interface PortalAccess extends WorkspaceAccess {
  portal: Portal;
  roleLabel: string;
}

/** Default deny: a portal opens only for a person holding its portal permission. */
export async function requirePortal(slug: string, portal: Portal): Promise<PortalAccess> {
  const access = await getWorkspaceAccess(slug);
  if (!holdsAnywhere(access.context, PORTALS[portal].permission)) notFound();
  const roleKey = access.context.grants.find((grant) => getSystemRole(grant.roleKey)?.portal === portal)?.roleKey;
  const roleLabel = (roleKey && getSystemRole(roleKey)?.name) || PORTALS[portal].label;
  return { ...access, portal, roleLabel };
}

/** Runs fn inside the workspace's organization scope as the signed-in user. */
export function inWorkspace<T>(context: AccessContext, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return withScope({ userId: context.userId, organizationId: context.organization.id }, fn);
}
