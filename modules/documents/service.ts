import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import type { PermissionCode } from "@/server/authz/catalog";
import { accessBasis, holdsAsStaff, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { objectStore } from "@/server/storage";
import type { ProcessedDocument } from "@/server/storage/documents";
import { DOCUMENT_CATEGORIES, type DocumentAudience, type DocumentCategory } from "@/modules/documents/schema";

/**
 * Documents (spec 11, 13.1). Staff see the documents of the properties they
 * hold document.view for; documents with no property are organization-wide and
 * need an organization-wide grant. Owners and tenants see a document only
 * while it has an active grant for them and isn't archived, and only its
 * current version. Every download re-checks this (documentFileAccess).
 */

export type DocumentTargetKind = "work_order" | "quote" | "invoice" | "contractor" | "asset" | "inspection" | "model";
export interface DocumentTarget {
  kind: DocumentTargetKind;
  id: string;
}

/** Who a list is for: staff (manager portal), owners (landlord portal) or tenants. */
export type DocumentViewer = "staff" | "owners" | "tenants";

export interface DocumentListItem {
  id: string;
  title: string;
  category: DocumentCategory;
  propertyId: string | null;
  propertyName: string | null;
  unitNumber: string | null;
  currentVersion: number;
  fileId: string;
  contentType: string;
  byteSize: number;
  fileName: string | null;
  updatedAt: Date;
  archived: boolean;
  sharedWithOwners: boolean;
  sharedWithTenants: boolean;
}

export interface DocumentVersionView {
  number: number;
  fileId: string;
  fileName: string | null;
  contentType: string;
  byteSize: number;
  note: string | null;
  uploadedByName: string | null;
  createdAt: Date;
}

export interface DocumentLinkView {
  kind: DocumentTargetKind;
  id: string;
  /** For quotes, the work order the quote belongs to. */
  workOrderId: string | null;
  label: string;
}

export interface DocumentDetail extends DocumentListItem {
  unitId: string | null;
  rowVersion: number;
  versions: DocumentVersionView[];
  links: DocumentLinkView[];
  canManage: boolean;
  /** Whether the unit has a household to share with. */
  canShareWithTenants: boolean;
  /** The household it is shared with, or would be shared with: tenant names. */
  household: string | null;
  /** Staff may file it somewhere else (not archived, not filed against a record). */
  canMove: boolean;
}

export interface DocumentLocation {
  /** "p:<property id>" or "u:<unit id>". */
  value: string;
  label: string;
  /** Units: the current household's tenant names, when there is one. */
  household?: string | null;
}

const TARGET_COLUMN: Record<DocumentTargetKind, SQL> = {
  work_order: sql.raw("work_order_id"),
  quote: sql.raw("quote_id"),
  invoice: sql.raw("invoice_id"),
  contractor: sql.raw("contractor_id"),
  asset: sql.raw("asset_id"),
  inspection: sql.raw("inspection_id"),
  model: sql.raw("model_id"),
};

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const isUuid = (value: string) => z.uuid().safeParse(value).success;
const versionConflict = () => new AppError("version_conflict", "This document changed. Refresh the page.");

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

function orgWideStaff(context: AccessContext, permission: PermissionCode): boolean {
  return context.grants.some((grant) => grant.relationship === null && grant.scopeType === "organization" && grant.permissions.has(permission));
}

/** Staff access to a document's property (or, with no property, organization-wide). */
export function staffOn(context: AccessContext, permission: PermissionCode, propertyId: string | null): boolean {
  if (propertyId === null) return orgWideStaff(context, permission);
  return accessBasis(context, permission, { kind: "property", propertyId }) === "staff";
}

function staffCondition(context: AccessContext): SQL {
  if (orgWideStaff(context, "document.view")) return sql`true`;
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "document.view");
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return sql`false`;
  return sql`d.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`;
}

const activeGrant = (audience: DocumentAudience, extra: SQL = sql``) => sql`exists (
  select 1 from documents.document_access_grants g
  where g.document_id = d.id and g.audience = ${audience} and g.revoked_at is null ${extra})`;

function ownerCondition(context: AccessContext): SQL {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === "ownership") }, "document.view");
  if (filter.all || filter.propertyIds.size === 0) return sql`false`;
  return sql`(d.archived_at is null and d.property_id = any(${uuidArray(filter.propertyIds)}::uuid[]) and ${activeGrant("owners")})`;
}

/**
 * Tenants: a grant for one of their own current households, and that
 * household's unit is the document's unit. A document filed on a neighbour's
 * unit never shows, even if a grant points the wrong way.
 */
function tenantCondition(context: AccessContext): SQL {
  const holds = context.grants.some((grant) => grant.relationship === "occupancy" && grant.permissions.has("document.view"));
  if (!holds || context.occupancies.size === 0) return sql`false`;
  const homes = sql.join(
    [...context.occupancies].map(([occupancyId, unitId]) => sql`(g.occupancy_id = ${occupancyId}::uuid and d.unit_id = ${unitId}::uuid)`),
    sql` or `,
  );
  return sql`(d.archived_at is null and d.unit_id is not null and ${activeGrant("tenants", sql`and (${homes})`)})`;
}

function viewerCondition(context: AccessContext, viewer: DocumentViewer): SQL {
  if (viewer === "owners") return ownerCondition(context);
  if (viewer === "tenants") return tenantCondition(context);
  return staffCondition(context);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type ListRow = {
  id: string;
  title: string;
  category: DocumentCategory;
  property_id: string | null;
  property_name: string | null;
  unit_number: string | null;
  current_version: number;
  file_id: string;
  content_type: string;
  byte_size: number;
  original_name: string | null;
  updated_at: Date | string;
  archived: boolean;
  shared_owners: boolean;
  shared_tenants: boolean;
};

const listColumns = sql`
  d.id, d.title, d.category, d.property_id, p.name as property_name, u.unit_number, d.current_version, d.updated_at,
  d.archived_at is not null as archived, f.id as file_id, f.content_type, f.byte_size, f.original_name,
  ${activeGrant("owners")} as shared_owners, ${activeGrant("tenants")} as shared_tenants`;

const listJoins = sql`
  join documents.document_versions v on v.document_id = d.id and v.version_number = d.current_version
  join documents.files f on f.id = v.file_id
  left join portfolio.properties p on p.id = d.property_id
  left join portfolio.units u on u.id = d.unit_id`;

const toListItem = (row: ListRow): DocumentListItem => ({
  id: row.id,
  title: row.title,
  category: row.category,
  propertyId: row.property_id,
  propertyName: row.property_name,
  unitNumber: row.unit_number,
  currentVersion: Number(row.current_version),
  fileId: row.file_id,
  contentType: row.content_type,
  byteSize: Number(row.byte_size),
  fileName: row.original_name,
  updatedAt: new Date(row.updated_at),
  archived: row.archived,
  sharedWithOwners: row.shared_owners,
  sharedWithTenants: row.shared_tenants,
});

export interface ListDocumentsOptions {
  viewer: DocumentViewer;
  propertyId?: string;
  category?: string;
  /** Staff only: archived documents instead of current ones. */
  archived?: boolean;
  target?: DocumentTarget;
}

export async function listDocuments(tx: Transaction, context: AccessContext, options: ListDocumentsOptions): Promise<DocumentListItem[]> {
  const conditions: SQL[] = [viewerCondition(context, options.viewer)];
  if (options.viewer === "staff") conditions.push(options.archived ? sql`d.archived_at is not null` : sql`d.archived_at is null`);
  if (options.propertyId) {
    if (!isUuid(options.propertyId)) return [];
    conditions.push(sql`d.property_id = ${options.propertyId}::uuid`);
  }
  if (options.category) {
    if (!(DOCUMENT_CATEGORIES as readonly string[]).includes(options.category)) return [];
    conditions.push(sql`d.category = ${options.category}`);
  }
  if (options.target) {
    if (!isUuid(options.target.id)) return [];
    conditions.push(sql`exists (select 1 from documents.document_links l where l.document_id = d.id and l.${TARGET_COLUMN[options.target.kind]} = ${options.target.id}::uuid)`);
  }
  const result = await tx.execute<ListRow>(sql`
    select ${listColumns}
    from documents.documents d ${listJoins}
    where ${sql.join(conditions, sql` and `)}
    order by d.updated_at desc, d.id
    limit 500`);
  return result.rows.map(toListItem);
}

async function currentHousehold(tx: Transaction, context: AccessContext, unitId: string): Promise<string | null> {
  const result = await tx.execute<{ id: string }>(sql`
    select o.id from portfolio.occupancies o
    where o.unit_id = ${unitId}::uuid and o.status = 'active'
      and o.starts_on <= (now() at time zone ${context.organization.timezone})::date
      and (o.ends_on is null or o.ends_on > (now() at time zone ${context.organization.timezone})::date)
    order by o.starts_on desc limit 1`);
  return result.rows[0]?.id ?? null;
}

/** Tenant names of a household, primary contact first. */
async function householdNames(tx: Transaction, occupancyId: string): Promise<string | null> {
  const result = await tx.execute<{ names: string | null }>(sql`
    select string_agg(pa.display_name, ', ' order by om.is_primary_contact desc, pa.display_name) as names
    from portfolio.occupancy_members om join identity.parties pa on pa.id = om.party_id
    where om.occupancy_id = ${occupancyId}::uuid`);
  return result.rows[0]?.names ?? null;
}

/**
 * The household a document is shared with when staff share it with the
 * tenant: an inspection report goes to the household the inspection was
 * for; anything else to the unit's current household.
 */
async function householdFor(tx: Transaction, context: AccessContext, placement: Placement): Promise<string | null> {
  if (placement.occupancyId) return placement.occupancyId;
  if (!placement.unitId) return null;
  return currentHousehold(tx, context, placement.unitId);
}

async function linkedInspectionHousehold(tx: Transaction, documentId: string): Promise<string | null> {
  const result = await tx.execute<{ occupancy_id: string }>(sql`
    select i.occupancy_id from documents.document_links l join inspections.inspections i on i.id = l.inspection_id
    where l.document_id = ${documentId}::uuid and i.occupancy_id is not null limit 1`);
  return result.rows[0]?.occupancy_id ?? null;
}

/** A document for the manager portal, or null when the caller isn't staff on it. */
export async function getDocument(tx: Transaction, context: AccessContext, documentId: string): Promise<DocumentDetail | null> {
  if (!isUuid(documentId)) return null;
  const result = await tx.execute<ListRow & { unit_id: string | null; row_version: number }>(sql`
    select ${listColumns}, d.unit_id, d.row_version
    from documents.documents d ${listJoins}
    where d.id = ${documentId}::uuid`);
  const row = result.rows[0];
  if (!row || !staffOn(context, "document.view", row.property_id)) return null;

  const versions = await tx.execute<{
    version_number: number;
    file_id: string;
    original_name: string | null;
    content_type: string;
    byte_size: number;
    note: string | null;
    uploaded_by_name: string | null;
    created_at: Date | string;
  }>(sql`
    select v.version_number, f.id as file_id, f.original_name, f.content_type, f.byte_size, v.note, up.display_name as uploaded_by_name, v.created_at
    from documents.document_versions v
    join documents.files f on f.id = v.file_id
    left join identity.user_profiles up on up.user_id = v.created_by
    where v.document_id = ${row.id}::uuid
    order by v.version_number desc`);

  const links = await tx.execute<{
    work_order_id: string | null;
    quote_id: string | null;
    invoice_id: string | null;
    contractor_id: string | null;
    asset_id: string | null;
    inspection_id: string | null;
    model_id: string | null;
    label: string;
    quote_work_order_id: string | null;
    property_id: string | null;
  }>(sql`
    select l.work_order_id, l.quote_id, l.invoice_id, l.contractor_id, l.asset_id, l.inspection_id, l.model_id, qw.id as quote_work_order_id,
      coalesce(w.property_id, qw.property_id, i.property_id, a.property_id, ins.property_id) as property_id,
      coalesce(w.title, qc.name || ' · ' || qw.title, ic.name || ' · ' || to_char(i.invoice_date, 'Mon FMDD, YYYY'), c.name, a.name, ins.name, am.manufacturer || ' ' || am.model) as label
    from documents.document_links l
    left join maintenance.work_orders w on w.id = l.work_order_id
    left join finance.quotes q on q.id = l.quote_id
    left join maintenance.work_orders qw on qw.id = q.work_order_id
    left join contractors.contractors qc on qc.id = q.contractor_id
    left join finance.invoices i on i.id = l.invoice_id
    left join contractors.contractors ic on ic.id = i.contractor_id
    left join contractors.contractors c on c.id = l.contractor_id
    left join assets.assets a on a.id = l.asset_id
    left join inspections.inspections ins on ins.id = l.inspection_id
    left join assets.asset_models am on am.id = l.model_id
    where l.document_id = ${row.id}::uuid
    order by l.created_at`);

  const linkViews: DocumentLinkView[] = [];
  for (const link of links.rows) {
    const staffFor = (permission: PermissionCode) => link.property_id !== null && accessBasis(context, permission, { kind: "property", propertyId: link.property_id }) === "staff";
    if (link.work_order_id && staffFor("work_order.view")) linkViews.push({ kind: "work_order", id: link.work_order_id, workOrderId: null, label: link.label });
    if (link.quote_id && staffFor("quote.view")) linkViews.push({ kind: "quote", id: link.quote_id, workOrderId: link.quote_work_order_id, label: link.label });
    if (link.invoice_id && staffFor("invoice.view")) linkViews.push({ kind: "invoice", id: link.invoice_id, workOrderId: null, label: link.label });
    if (link.contractor_id && holdsAsStaff(context, "contractor.view")) linkViews.push({ kind: "contractor", id: link.contractor_id, workOrderId: null, label: link.label });
    if (link.asset_id && staffFor("asset.view")) linkViews.push({ kind: "asset", id: link.asset_id, workOrderId: null, label: link.label });
    if (link.inspection_id && staffFor("inspection.view")) linkViews.push({ kind: "inspection", id: link.inspection_id, workOrderId: null, label: link.label });
    if (link.model_id && holdsAsStaff(context, "asset.view")) linkViews.push({ kind: "model", id: link.model_id, workOrderId: null, label: link.label });
  }

  const placement: Placement = { propertyId: row.property_id, unitId: row.unit_id, occupancyId: await linkedInspectionHousehold(tx, row.id) };
  const sharedWith = await tx.execute<{ occupancy_id: string }>(sql`
    select g.occupancy_id from documents.document_access_grants g
    where g.document_id = ${row.id}::uuid and g.audience = 'tenants' and g.revoked_at is null`);
  const household = row.unit_id ? (sharedWith.rows[0]?.occupancy_id ?? (await householdFor(tx, context, placement))) : null;
  const canManage = staffOn(context, "document.manage", row.property_id);

  return {
    ...toListItem(row),
    unitId: row.unit_id,
    rowVersion: Number(row.row_version),
    versions: versions.rows.map((version) => ({
      number: Number(version.version_number),
      fileId: version.file_id,
      fileName: version.original_name,
      contentType: version.content_type,
      byteSize: Number(version.byte_size),
      note: version.note,
      uploadedByName: version.uploaded_by_name,
      createdAt: new Date(version.created_at),
    })),
    links: linkViews,
    canManage,
    canShareWithTenants: household !== null,
    household: household ? await householdNames(tx, household) : null,
    canMove: canManage && !row.archived && links.rows.length === 0,
  };
}

/** Properties and units the caller may file documents under, for the upload form. */
export async function documentLocations(tx: Transaction, context: AccessContext): Promise<DocumentLocation[]> {
  const today = sql`(now() at time zone ${context.organization.timezone})::date`;
  const result = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null; household: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number,
      (select string_agg(pa.display_name, ', ' order by om.is_primary_contact desc, pa.display_name)
        from portfolio.occupancy_members om join identity.parties pa on pa.id = om.party_id
        where om.occupancy_id = (
          select o.id from portfolio.occupancies o
          where o.unit_id = u.id and o.status = 'active' and o.starts_on <= ${today} and (o.ends_on is null or o.ends_on > ${today})
          order by o.starts_on desc limit 1)) as household
    from portfolio.properties p
    left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null
    order by p.name, p.id, u.unit_number nulls first`);
  const locations: DocumentLocation[] = [];
  const seen = new Set<string>();
  for (const row of result.rows) {
    if (!staffOn(context, "document.manage", row.property_id)) continue;
    if (!seen.has(row.property_id)) {
      seen.add(row.property_id);
      locations.push({ value: `p:${row.property_id}`, label: row.property_name });
    }
    if (row.unit_id) locations.push({ value: `u:${row.unit_id}`, label: `${row.property_name} · ${row.unit_number}`, household: row.household });
  }
  return locations;
}

/** Whether the caller may file organization-wide documents (no property). */
export function canFileOrganizationWide(context: AccessContext): boolean {
  return orgWideStaff(context, "document.manage");
}

/** Whether the caller may upload documents anywhere (shows the Upload button). */
export function canManageAnyDocuments(context: AccessContext): boolean {
  return holdsAsStaff(context, "document.manage");
}

export interface DocumentFile {
  storageKey: string;
  contentType: string;
  fileName: string | null;
}

/**
 * The stored file behind a document version, when the caller may download it.
 * Staff may open any version; owners and tenants only the current version of
 * a document shared with them. Missing and forbidden look the same (null).
 */
export async function documentFileAccess(tx: Transaction, context: AccessContext, fileId: string, size: "full" | "thumb" = "full"): Promise<DocumentFile | null> {
  if (!isUuid(fileId)) return null;
  const result = await tx.execute<{
    document_id: string;
    property_id: string | null;
    current: boolean;
    archived: boolean;
    storage_key: string;
    thumbnail_key: string | null;
    content_type: string;
    original_name: string | null;
  }>(sql`
    select d.id as document_id, d.property_id, v.version_number = d.current_version as current, d.archived_at is not null as archived,
      f.storage_key, f.thumbnail_key, f.content_type, f.original_name
    from documents.document_versions v
    join documents.documents d on d.id = v.document_id
    join documents.files f on f.id = v.file_id
    where v.file_id = ${fileId}::uuid`);
  const row = result.rows[0];
  if (!row) return null;
  const file = { storageKey: size === "thumb" && row.thumbnail_key ? row.thumbnail_key : row.storage_key, contentType: row.content_type, fileName: row.original_name };
  if (staffOn(context, "document.view", row.property_id)) return file;
  if (!row.current || row.archived || row.property_id === null) return null;
  const shared = await tx.execute<{ id: string }>(sql`
    select d.id from documents.documents d
    where d.id = ${row.document_id}::uuid and (${ownerCondition(context)} or ${tenantCondition(context)})`);
  return shared.rows.length > 0 ? file : null;
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

/** Where a document is filed; occupancyId is the household an inspection was for. */
type Placement = { propertyId: string | null; unitId: string | null; occupancyId?: string | null };

/** Where a document filed against a record belongs, after checking the caller may see that record as staff. */
async function resolveTarget(tx: Transaction, context: AccessContext, target: DocumentTarget): Promise<Placement> {
  if (!isUuid(target.id)) throw notFoundError();
  const staffFor = (permission: PermissionCode, propertyId: string) => accessBasis(context, permission, { kind: "property", propertyId }) === "staff";
  if (target.kind === "work_order") {
    const result = await tx.execute<{ property_id: string; unit_id: string | null }>(sql`
      select w.property_id, w.unit_id from maintenance.work_orders w where w.id = ${target.id}::uuid`);
    const row = result.rows[0];
    if (!row || !staffFor("work_order.view", row.property_id)) throw notFoundError();
    return { propertyId: row.property_id, unitId: row.unit_id };
  }
  if (target.kind === "quote") {
    const result = await tx.execute<{ property_id: string; unit_id: string | null }>(sql`
      select w.property_id, w.unit_id from finance.quotes q join maintenance.work_orders w on w.id = q.work_order_id where q.id = ${target.id}::uuid`);
    const row = result.rows[0];
    if (!row || !staffFor("quote.view", row.property_id)) throw notFoundError();
    return { propertyId: row.property_id, unitId: row.unit_id };
  }
  if (target.kind === "invoice") {
    const result = await tx.execute<{ property_id: string }>(sql`select i.property_id from finance.invoices i where i.id = ${target.id}::uuid`);
    const row = result.rows[0];
    if (!row || !staffFor("invoice.view", row.property_id)) throw notFoundError();
    return { propertyId: row.property_id, unitId: null };
  }
  if (target.kind === "asset") {
    const result = await tx.execute<{ property_id: string; unit_id: string | null }>(sql`select a.property_id, a.unit_id from assets.assets a where a.id = ${target.id}::uuid`);
    const row = result.rows[0];
    if (!row || !staffFor("asset.view", row.property_id)) throw notFoundError();
    return { propertyId: row.property_id, unitId: row.unit_id };
  }
  if (target.kind === "inspection") {
    const result = await tx.execute<{ property_id: string; unit_id: string | null; occupancy_id: string | null }>(sql`
      select i.property_id, i.unit_id, i.occupancy_id from inspections.inspections i where i.id = ${target.id}::uuid`);
    const row = result.rows[0];
    if (!row || !staffFor("inspection.view", row.property_id)) throw notFoundError();
    return { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id };
  }
  if (target.kind === "model") {
    // Models are organization-wide, so their documents are too.
    const result = await tx.execute<{ id: string }>(sql`select m.id from assets.asset_models m where m.id = ${target.id}::uuid`);
    if (!result.rows[0] || !holdsAsStaff(context, "asset.view")) throw notFoundError();
    return { propertyId: null, unitId: null };
  }
  const result = await tx.execute<{ id: string }>(sql`select c.id from contractors.contractors c where c.id = ${target.id}::uuid`);
  if (!result.rows[0] || !holdsAsStaff(context, "contractor.view")) throw notFoundError();
  return { propertyId: null, unitId: null };
}

/** Where a document filed from the documents screen belongs ("p:<id>", "u:<id>" or "" for organization-wide). */
async function resolveLocation(tx: Transaction, location: string): Promise<Placement> {
  if (location === "") return { propertyId: null, unitId: null };
  const [kind, id = ""] = location.split(":");
  if (!isUuid(id)) throw validationFailed("Choose a property.", { field: "location" });
  if (kind === "p") {
    const result = await tx.execute<{ id: string }>(sql`select p.id from portfolio.properties p where p.id = ${id}::uuid and p.archived_at is null`);
    if (!result.rows[0]) throw validationFailed("Choose a property.", { field: "location" });
    return { propertyId: id, unitId: null };
  }
  if (kind === "u") {
    const result = await tx.execute<{ property_id: string }>(sql`select u.property_id from portfolio.units u where u.id = ${id}::uuid and u.archived_at is null`);
    const row = result.rows[0];
    if (!row) throw validationFailed("Choose a property.", { field: "location" });
    return { propertyId: row.property_id, unitId: id };
  }
  throw validationFailed("Choose a property.", { field: "location" });
}

async function storeFile(tx: Transaction, context: AccessContext, file: ProcessedDocument): Promise<string> {
  const fileId = randomUUID();
  const organizationId = context.organization.id;
  const pdf = file.contentType === "application/pdf";
  const storageKey = `${organizationId}/${fileId}/${pdf ? "file.pdf" : "full.webp"}`;
  const thumbnailKey = file.thumb ? `${organizationId}/${fileId}/thumb.webp` : null;
  await tx.execute(sql`
    insert into documents.files (id, organization_id, kind, storage_key, thumbnail_key, content_type, byte_size, sha256, width, height, original_name, uploaded_by)
    values (${fileId}::uuid, ${organizationId}::uuid, 'document', ${storageKey}, ${thumbnailKey}, ${file.contentType}, ${file.bytes.byteLength},
      ${file.sha256}, ${file.width}, ${file.height}, ${file.originalName}, ${context.userId}::uuid)`);
  const store = objectStore();
  await store.put(storageKey, file.bytes, file.contentType);
  if (thumbnailKey && file.thumb) await store.put(thumbnailKey, file.thumb, "image/webp");
  return fileId;
}

async function grantAccess(tx: Transaction, context: AccessContext, documentId: string, audience: DocumentAudience, placement: Placement): Promise<void> {
  let occupancyId: string | null = null;
  if (audience === "owners" && !placement.propertyId) throw validationFailed("Choose a property to share with the landlord.", { field: "location" });
  if (audience === "tenants") {
    if (!placement.unitId) throw validationFailed("Choose a unit to share with the tenant.", { field: "location" });
    occupancyId = await householdFor(tx, context, placement);
    if (!occupancyId) throw validationFailed("This unit has no tenant.", { field: "location" });
  }
  await tx.execute(sql`
    insert into documents.document_access_grants (organization_id, document_id, audience, occupancy_id, granted_by)
    values (${context.organization.id}::uuid, ${documentId}::uuid, ${audience}, ${occupancyId}::uuid, ${context.userId}::uuid)`);
}

const createInput = z.object({
  title: z.string().trim().max(160),
  category: z.enum(DOCUMENT_CATEGORIES),
  location: z.string().max(80).optional(),
  target: z.object({ kind: z.enum(["work_order", "quote", "invoice", "contractor", "asset", "inspection", "model"]), id: z.string().max(64) }).optional(),
  shareWithOwners: z.boolean(),
  shareWithTenants: z.boolean(),
});

/** Files a new document (version 1), optionally against a record and shared with the owners or the household. */
export async function createDocument(tx: Transaction, context: AccessContext, raw: unknown, file: ProcessedDocument | null): Promise<{ id: string }> {
  const parsed = createInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "category") throw validationFailed("Choose a category.", { field });
    if (field === "title") throw validationFailed("Use a shorter title.", { field });
    throw validationFailed("Check the document and try again.", { field });
  }
  const input = parsed.data;
  const placement = input.target ? await resolveTarget(tx, context, input.target) : await resolveLocation(tx, input.location ?? "");
  if (!staffOn(context, "document.manage", placement.propertyId)) {
    if (!staffOn(context, "document.view", placement.propertyId)) throw notFoundError();
    throw forbidden();
  }
  if (!file) throw validationFailed("Choose a file.", { field: "file" });
  const title = input.title || file.originalName?.replace(/\.[^.]+$/, "").slice(0, 160) || "Document";

  const organizationId = context.organization.id;
  const fileId = await storeFile(tx, context, file);
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into documents.documents (organization_id, title, category, property_id, unit_id, current_version, created_by, updated_by)
    values (${organizationId}::uuid, ${title}, ${input.category}, ${placement.propertyId}::uuid, ${placement.unitId}::uuid, 1, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  await tx.execute(sql`
    insert into documents.document_versions (organization_id, document_id, version_number, file_id, created_by)
    values (${organizationId}::uuid, ${id}::uuid, 1, ${fileId}::uuid, ${context.userId}::uuid)`);
  if (input.target) {
    await tx.execute(sql`
      insert into documents.document_links (organization_id, document_id, ${TARGET_COLUMN[input.target.kind]}, created_by)
      values (${organizationId}::uuid, ${id}::uuid, ${input.target.id}::uuid, ${context.userId}::uuid)`);
  }
  if (input.shareWithOwners) await grantAccess(tx, context, id, "owners", placement);
  if (input.shareWithTenants) await grantAccess(tx, context, id, "tenants", placement);
  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "document.created",
    resourceType: "document",
    resourceId: id,
    outcome: "success",
    details: {
      title,
      category: input.category,
      propertyId: placement.propertyId,
      unitId: placement.unitId,
      target: input.target ?? null,
      sha256: file.sha256,
      sharedWith: [input.shareWithOwners ? "owners" : null, input.shareWithTenants ? "tenants" : null].filter(Boolean),
    },
  });
  return { id };
}

type LockedDocument = { id: string; property_id: string | null; unit_id: string | null; current_version: number; row_version: number; archived: boolean };

async function lockDocument(tx: Transaction, context: AccessContext, documentId: string): Promise<LockedDocument> {
  if (!isUuid(documentId)) throw notFoundError();
  const result = await tx.execute<LockedDocument>(sql`
    select d.id, d.property_id, d.unit_id, d.current_version, d.row_version, d.archived_at is not null as archived
    from documents.documents d where d.id = ${documentId}::uuid for update`);
  const document = result.rows[0];
  if (!document || !staffOn(context, "document.view", document.property_id)) throw notFoundError();
  if (!staffOn(context, "document.manage", document.property_id)) throw forbidden();
  return document;
}

const versionInput = z.object({ documentId: z.string().max(64), rowVersion: z.number().int().positive(), note: z.string().trim().max(500) });

/** Adds a new version; earlier versions stay on record for staff. */
export async function addDocumentVersion(tx: Transaction, context: AccessContext, raw: unknown, file: ProcessedDocument | null): Promise<void> {
  const parsed = versionInput.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error.issues[0]?.path[0] === "note" ? "Use a shorter note." : "Check the version and try again.");
  const input = parsed.data;
  const document = await lockDocument(tx, context, input.documentId);
  if (Number(document.row_version) !== input.rowVersion) throw versionConflict();
  if (document.archived) throw new AppError("conflict", "Restore the document first.");
  if (!file) throw validationFailed("Choose a file.", { field: "file" });
  const number = Number(document.current_version) + 1;
  const fileId = await storeFile(tx, context, file);
  await tx.execute(sql`
    insert into documents.document_versions (organization_id, document_id, version_number, file_id, note, created_by)
    values (${context.organization.id}::uuid, ${document.id}::uuid, ${number}, ${fileId}::uuid, ${input.note || null}, ${context.userId}::uuid)`);
  await tx.execute(sql`update documents.documents set current_version = ${number}, updated_by = ${context.userId}::uuid where id = ${document.id}::uuid`);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "document.version_added",
    resourceType: "document",
    resourceId: document.id,
    outcome: "success",
    details: { version: number, sha256: file.sha256, note: input.note || null },
  });
}

const sharingInput = z.object({ documentId: z.string().max(64), audience: z.enum(["owners", "tenants"]), shared: z.boolean() });

/** Shares a document with the property's owners or the unit's current household, or stops sharing it. */
export async function setDocumentSharing(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = sharingInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the sharing and try again.");
  const input = parsed.data;
  const document = await lockDocument(tx, context, input.documentId);
  const active = await tx.execute<{ id: string }>(sql`
    select g.id from documents.document_access_grants g
    where g.document_id = ${document.id}::uuid and g.audience = ${input.audience} and g.revoked_at is null`);
  const grant = active.rows[0];
  if (input.shared === Boolean(grant)) return;
  if (input.shared) {
    const placement = { propertyId: document.property_id, unitId: document.unit_id, occupancyId: await linkedInspectionHousehold(tx, document.id) };
    await grantAccess(tx, context, document.id, input.audience, placement);
  } else {
    await tx.execute(sql`
      update documents.document_access_grants set revoked_at = now(), revoked_by = ${context.userId}::uuid where id = ${grant!.id}::uuid`);
  }
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: input.shared ? "document.shared" : "document.unshared",
    resourceType: "document",
    resourceId: document.id,
    outcome: "success",
    details: { audience: input.audience },
  });
}

const moveInput = z.object({ documentId: z.string().max(64), rowVersion: z.number().int().positive(), location: z.string().max(80) });

/**
 * Files a document under another property or unit. Sharing never follows it:
 * a new unit stops the tenant grant (it named the old household) and a new
 * property stops the owners grant, so staff share again on purpose.
 * Documents filed against a record stay where the record is.
 */
export async function moveDocument(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = moveInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Choose a property.", { field: "location" });
  const input = parsed.data;
  const document = await lockDocument(tx, context, input.documentId);
  if (Number(document.row_version) !== input.rowVersion) throw versionConflict();
  if (document.archived) throw new AppError("conflict", "Restore the document first.");
  const linked = await tx.execute<{ id: string }>(sql`select l.id from documents.document_links l where l.document_id = ${document.id}::uuid limit 1`);
  if (linked.rows[0]) throw new AppError("conflict", "This document stays with its record.");
  const placement = await resolveLocation(tx, input.location);
  if (!staffOn(context, "document.manage", placement.propertyId)) {
    if (!staffOn(context, "document.view", placement.propertyId)) throw notFoundError();
    throw forbidden();
  }
  if (placement.propertyId === document.property_id && placement.unitId === document.unit_id) return;

  const stopped: DocumentAudience[] = [];
  if (placement.unitId !== document.unit_id) stopped.push("tenants");
  if (placement.propertyId !== document.property_id) stopped.push("owners");
  const revoked = await tx.execute<{ audience: DocumentAudience }>(sql`
    update documents.document_access_grants set revoked_at = now(), revoked_by = ${context.userId}::uuid
    where document_id = ${document.id}::uuid and revoked_at is null and audience = any(${`{${stopped.join(",")}}`}::text[])
    returning audience`);
  await tx.execute(sql`
    update documents.documents set property_id = ${placement.propertyId}::uuid, unit_id = ${placement.unitId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${document.id}::uuid`);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "document.moved",
    resourceType: "document",
    resourceId: document.id,
    outcome: "success",
    details: {
      from: { propertyId: document.property_id, unitId: document.unit_id },
      to: { propertyId: placement.propertyId, unitId: placement.unitId },
      stoppedSharing: revoked.rows.map((row) => row.audience),
    },
  });
}

const archiveInput = z.object({ documentId: z.string().max(64), rowVersion: z.number().int().positive(), archived: z.boolean() });

/** Archives a document (hidden from lists and from owners and tenants) or restores it. */
export async function setDocumentArchived(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = archiveInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the document and try again.");
  const input = parsed.data;
  const document = await lockDocument(tx, context, input.documentId);
  if (Number(document.row_version) !== input.rowVersion) throw versionConflict();
  if (document.archived === input.archived) return;
  await tx.execute(sql`
    update documents.documents
    set archived_at = ${input.archived ? sql`now()` : sql`null`}, archived_by = ${input.archived ? sql`${context.userId}::uuid` : sql`null`}, updated_by = ${context.userId}::uuid
    where id = ${document.id}::uuid`);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: input.archived ? "document.archived" : "document.restored",
    resourceType: "document",
    resourceId: document.id,
    outcome: "success",
  });
}
