import { notFound } from "next/navigation";
import { getWorkspaceAccess, inWorkspace } from "@/server/auth/workspace";
import { objectStore } from "@/server/storage";
import { photoStorageKey } from "@/modules/maintenance/photos";
import { documentFileAccess } from "@/modules/documents/service";
import { inspectionPhotoKey } from "@/modules/inspections/service";
import { assetPhotoKey } from "@/modules/assets/service";

/** Photos stored before the switch to WebP are JPEGs; tell them apart by their first bytes. */
function imageType(bytes: Buffer, stored: string): string {
  if (!stored.startsWith("image/")) return stored;
  return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : "image/jpeg";
}

/** RFC 6266 filename, with an ASCII fallback. */
function disposition(kind: "inline" | "attachment", fileName: string | null): string {
  if (!fileName) return kind;
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Serves a stored photo or document to a signed-in member who may see it:
 * request, inspection and asset photos follow their record, documents their
 * own sharing rules.
 * Storage is never exposed: the bytes pass through this check on every
 * request, and the response may only be cached by this browser.
 */
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string; fileId: string }> }) {
  const { orgSlug, fileId } = await params;
  const { context } = await getWorkspaceAccess(orgSlug);
  const url = new URL(request.url);
  const size = url.searchParams.get("size") === "thumb" ? "thumb" : "full";
  const download = url.searchParams.get("download") === "1";
  const file = await inWorkspace(context, async (tx) => {
    const photoKey =
      (await photoStorageKey(tx, context, fileId, size)) ?? (await inspectionPhotoKey(tx, context, fileId, size)) ?? (await assetPhotoKey(tx, context, fileId, size));
    if (photoKey) return { storageKey: photoKey, contentType: "image/jpeg", fileName: null };
    return documentFileAccess(tx, context, fileId, size);
  });
  if (!file) notFound();
  const bytes = await objectStore().get(file.storageKey);
  if (!bytes) notFound();
  const pdf = file.contentType === "application/pdf";
  const contentType = imageType(bytes, file.contentType);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": disposition(download ? "attachment" : "inline", file.fileName),
      "Cache-Control": "private, max-age=3600",
      // Browser PDF viewers refuse sandboxed or plugin-blocking policies; PDFs with scripts are refused at upload instead.
      "Content-Security-Policy": pdf ? "frame-ancestors 'none'" : "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
