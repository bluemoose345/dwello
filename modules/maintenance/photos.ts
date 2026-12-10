import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError } from "@/server/http/errors";
import { objectStore } from "@/server/storage";
import type { ProcessedPhoto } from "@/server/storage/images";
import { requestBasis } from "@/modules/maintenance/requests";

/**
 * Request photos (spec 7, 16). Whoever may post on a request (its tenant and
 * staff) may add photos; whoever may see the request may see them. Files are
 * written to private storage inside the same transaction as their rows, so a
 * failed upload leaves no record behind.
 */

export const MAX_PHOTOS_PER_REQUEST = 30;

export interface PhotoView {
  id: string;
  width: number | null;
  height: number | null;
  uploadedByName: string | null;
  createdAt: Date;
}

type RequestRef = { id: string; propertyId: string; unitId: string | null; occupancyId: string | null };

async function findRequest(tx: Transaction, requestId: string): Promise<RequestRef | null> {
  if (!z.uuid().safeParse(requestId).success) return null;
  const result = await tx.execute<{ id: string; property_id: string; unit_id: string | null; occupancy_id: string | null }>(sql`
    select r.id, r.property_id, r.unit_id, r.occupancy_id from maintenance.requests r where r.id = ${requestId}::uuid`);
  const row = result.rows[0];
  return row ? { id: row.id, propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id } : null;
}

/** True when the caller may add photos to this request (tenant of the home, or staff). */
export function canAddPhotos(context: AccessContext, request: Omit<RequestRef, "id">): boolean {
  const basis = requestBasis(context, "request.comment", request);
  return basis === "staff" || basis === "occupant";
}

export async function addRequestPhotos(tx: Transaction, context: AccessContext, requestId: string, photos: ProcessedPhoto[]): Promise<number> {
  if (photos.length === 0) return 0;
  const request = await findRequest(tx, requestId);
  if (!request || !requestBasis(context, "request.view", request)) throw notFoundError();
  if (!canAddPhotos(context, request)) throw forbidden();
  // Lock the request so concurrent uploads can't pass the limit together.
  await tx.execute(sql`select 1 from maintenance.requests where id = ${request.id}::uuid for update`);
  const existing = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from maintenance.request_files where request_id = ${request.id}::uuid`);
  if ((existing.rows[0]?.count ?? 0) + photos.length > MAX_PHOTOS_PER_REQUEST) {
    throw new AppError("conflict", `Requests can have up to ${MAX_PHOTOS_PER_REQUEST} photos.`);
  }

  const store = objectStore();
  const organizationId = context.organization.id;
  for (const photo of photos) {
    const fileId = randomUUID();
    const storageKey = `${organizationId}/${fileId}/full.jpg`;
    const thumbnailKey = `${organizationId}/${fileId}/thumb.jpg`;
    await tx.execute(sql`
      insert into documents.files (id, organization_id, kind, storage_key, thumbnail_key, content_type, byte_size, sha256, width, height, original_name, uploaded_by)
      values (${fileId}::uuid, ${organizationId}::uuid, 'photo', ${storageKey}, ${thumbnailKey}, 'image/jpeg', ${photo.full.byteLength},
        ${photo.sha256}, ${photo.width}, ${photo.height}, ${photo.originalName}, ${context.userId}::uuid)`);
    await tx.execute(sql`
      insert into maintenance.request_files (organization_id, request_id, file_id, visibility, created_by)
      values (${organizationId}::uuid, ${request.id}::uuid, ${fileId}::uuid, 'shared', ${context.userId}::uuid)`);
    await store.put(storageKey, photo.full, "image/jpeg");
    await store.put(thumbnailKey, photo.thumb, "image/jpeg");
  }
  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "request.photos_added",
    resourceType: "maintenance_request",
    resourceId: request.id,
    outcome: "success",
    details: { count: photos.length },
  });
  return photos.length;
}

const isStaffOn = (context: AccessContext, propertyId: string) => accessBasis(context, "request.view", { kind: "property", propertyId }) === "staff";

type PhotoRow = { id: string; width: number | null; height: number | null; uploaded_by_name: string | null; created_at: Date | string };
const toView = (row: PhotoRow): PhotoView => ({
  id: row.id,
  width: row.width,
  height: row.height,
  uploadedByName: row.uploaded_by_name,
  createdAt: new Date(row.created_at),
});

/** Photos on one request, for anyone who may see the request. */
export async function listRequestPhotos(tx: Transaction, context: AccessContext, requestId: string): Promise<PhotoView[]> {
  const request = await findRequest(tx, requestId);
  if (!request || !requestBasis(context, "request.view", request)) return [];
  const staff = isStaffOn(context, request.propertyId);
  const result = await tx.execute<PhotoRow>(sql`
    select f.id, f.width, f.height, up.display_name as uploaded_by_name, l.created_at
    from maintenance.request_files l
    join documents.files f on f.id = l.file_id
    left join identity.user_profiles up on up.user_id = f.uploaded_by
    where l.request_id = ${request.id}::uuid ${staff ? sql`` : sql`and l.visibility = 'shared'`}
    order by l.created_at, f.id`);
  return result.rows.map(toView);
}

/** Photos from the requests a work order addresses, for staff who may see them. */
export async function listWorkOrderPhotos(tx: Transaction, context: AccessContext, workOrder: { id: string; propertyId: string }): Promise<PhotoView[]> {
  if (!isStaffOn(context, workOrder.propertyId)) return [];
  const result = await tx.execute<PhotoRow>(sql`
    select f.id, f.width, f.height, up.display_name as uploaded_by_name, l.created_at
    from maintenance.work_order_requests w
    join maintenance.request_files l on l.request_id = w.request_id
    join documents.files f on f.id = l.file_id
    left join identity.user_profiles up on up.user_id = f.uploaded_by
    where w.work_order_id = ${workOrder.id}::uuid
    order by l.created_at, f.id`);
  return result.rows.map(toView);
}

/** The storage key of a photo the caller may see, or null (not found and not allowed look the same). */
export async function photoStorageKey(tx: Transaction, context: AccessContext, fileId: string, size: "full" | "thumb"): Promise<string | null> {
  if (!z.uuid().safeParse(fileId).success) return null;
  const result = await tx.execute<{ storage_key: string; thumbnail_key: string | null; visibility: string; property_id: string; unit_id: string | null; occupancy_id: string | null }>(sql`
    select f.storage_key, f.thumbnail_key, l.visibility, r.property_id, r.unit_id, r.occupancy_id
    from documents.files f
    join maintenance.request_files l on l.file_id = f.id
    join maintenance.requests r on r.id = l.request_id
    where f.id = ${fileId}::uuid`);
  const row = result.rows[0];
  if (!row) return null;
  const ref = { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id };
  const basis = requestBasis(context, "request.view", ref);
  if (!basis) return null;
  if (row.visibility !== "shared" && basis !== "staff") return null;
  return size === "thumb" && row.thumbnail_key ? row.thumbnail_key : row.storage_key;
}
