import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { objectStore } from "@/server/storage";
import type { ProcessedPhoto } from "@/server/storage/images";

/**
 * Shared photo storage: one documents.files row per photo, written to private
 * storage inside the caller's transaction (a failed upload leaves no row).
 * The caller links the returned ids to its record and checks access first.
 */
export async function storePhotos(tx: Transaction, context: AccessContext, photos: ProcessedPhoto[]): Promise<string[]> {
  const store = objectStore();
  const organizationId = context.organization.id;
  const ids: string[] = [];
  for (const photo of photos) {
    const fileId = randomUUID();
    const storageKey = `${organizationId}/${fileId}/full.webp`;
    const thumbnailKey = `${organizationId}/${fileId}/thumb.webp`;
    await tx.execute(sql`
      insert into documents.files (id, organization_id, kind, storage_key, thumbnail_key, content_type, byte_size, sha256, width, height, original_name, uploaded_by)
      values (${fileId}::uuid, ${organizationId}::uuid, 'photo', ${storageKey}, ${thumbnailKey}, 'image/webp', ${photo.full.byteLength},
        ${photo.sha256}, ${photo.width}, ${photo.height}, ${photo.originalName}, ${context.userId}::uuid)`);
    await store.put(storageKey, photo.full, "image/webp");
    await store.put(thumbnailKey, photo.thumb, "image/webp");
    ids.push(fileId);
  }
  return ids;
}

export interface LinkedPhoto {
  id: string;
  /** The record the photo belongs to (a result, an asset). */
  ownerId: string;
  width: number | null;
  height: number | null;
  createdAt: Date;
}

/**
 * Photos linked through a link table, for owners the caller has already been
 * allowed to see. `link` is a constant table name; `ownerColumn` its owner id.
 */
export async function linkedPhotos(tx: Transaction, link: "inspections.result_files" | "assets.asset_files", ownerColumn: "result_id" | "asset_id", where: SQL): Promise<LinkedPhoto[]> {
  const result = await tx.execute<{ id: string; owner_id: string; width: number | null; height: number | null; created_at: Date | string }>(sql`
    select f.id, l.${sql.raw(ownerColumn)} as owner_id, f.width, f.height, l.created_at
    from ${sql.raw(link)} l join documents.files f on f.id = l.file_id
    where ${where}
    order by l.created_at, f.id`);
  return result.rows.map((row) => ({ id: row.id, ownerId: row.owner_id, width: row.width, height: row.height, createdAt: new Date(row.created_at) }));
}

/** The stored key for one size of a photo row. */
export const photoKey = (row: { storage_key: string; thumbnail_key: string | null }, size: "full" | "thumb") =>
  size === "thumb" && row.thumbnail_key ? row.thumbnail_key : row.storage_key;
