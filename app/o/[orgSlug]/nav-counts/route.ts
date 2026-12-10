import { notFound } from "next/navigation";
import { navCounts } from "@/components/shell/nav-counts";
import { requirePortal } from "@/server/auth/workspace";
import { PORTALS, type Portal } from "@/server/authz/catalog";

/** The current nav badges for a portal the caller may open (read by the sidebar after navigating). */
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const portal = new URL(request.url).searchParams.get("portal") ?? "";
  if (!(portal in PORTALS)) notFound();
  const { context } = await requirePortal(orgSlug, portal as Portal);
  return Response.json(await navCounts(context, portal as Portal), { headers: { "Cache-Control": "private, no-store" } });
}
