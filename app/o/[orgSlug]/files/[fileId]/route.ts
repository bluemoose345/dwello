import { notFound } from "next/navigation";
import { getWorkspaceAccess, inWorkspace } from "@/server/auth/workspace";
import { objectStore } from "@/server/storage";
import { photoStorageKey } from "@/modules/maintenance/photos";

/**
 * Serves a stored photo to a signed-in member who may see the record it is
 * attached to. Storage is never exposed: the bytes pass through this check on
 * every request, and the response may only be cached by this browser.
 */
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string; fileId: string }> }) {
  const { orgSlug, fileId } = await params;
  const { context } = await getWorkspaceAccess(orgSlug);
  const size = new URL(request.url).searchParams.get("size") === "thumb" ? "thumb" : "full";
  const key = await inWorkspace(context, (tx) => photoStorageKey(tx, context, fileId, size));
  if (!key) notFound();
  const bytes = await objectStore().get(key);
  if (!bytes) notFound();
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=3600",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
