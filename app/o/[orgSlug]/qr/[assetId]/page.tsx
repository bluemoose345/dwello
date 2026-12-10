import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { portalBase } from "@/components/shell/PortalLayout";
import { getCurrentUser } from "@/server/auth/current-user";
import { getWorkspaceAccess, inWorkspace } from "@/server/auth/workspace";
import { PORTALS } from "@/server/authz/catalog";
import { holdsAnywhere } from "@/server/authz/policy";
import { canViewAssets, getAsset } from "@/modules/assets/service";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/**
 * Where an asset's QR label points. The code holds only the workspace and the
 * asset's random id; opening it needs a signed-in person who may see that
 * asset, and anyone else gets Not Found.
 */
export default async function Page({ params }: { params: Promise<{ orgSlug: string; assetId: string }> }) {
  const { orgSlug, assetId } = await params;
  if (!SLUG.test(orgSlug) || !z.uuid().safeParse(assetId).success) notFound();
  if (!(await getCurrentUser())) redirect(`/sign-in?next=${encodeURIComponent(`/o/${orgSlug}/qr/${assetId}`)}`);
  const { context } = await getWorkspaceAccess(orgSlug);
  const portal = await inWorkspace(context, async (tx) => {
    for (const candidate of ["manager", "landlord"] as const) {
      if (!holdsAnywhere(context, PORTALS[candidate].permission) || !canViewAssets(context, candidate)) continue;
      if (await getAsset(tx, context, candidate, assetId)) return candidate;
    }
    return null;
  });
  if (!portal) notFound();
  redirect(`${portalBase(orgSlug, portal)}/assets/${assetId}`);
}
