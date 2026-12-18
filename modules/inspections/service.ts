import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { loadAccessContext } from "@/server/authz/access-context";
import { accessBasis, ORGANIZATION_TARGET, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { localToday } from "@/modules/finance/quotes";
import { REQUEST_CATEGORIES, REQUEST_PRIORITIES } from "@/modules/maintenance/schema";
import { createRequest } from "@/modules/maintenance/requests";
import { notifications } from "@/modules/notifications/schema";
import { linkedPhotos, photoKey, storePhotos } from "@/modules/documents/photos";
import type { ProcessedPhoto } from "@/server/storage/images";
import {
  INSPECTION_TYPES,
  MAX_TEMPLATE_ITEMS,
  OVERALL_CONDITIONS,
  RESULT_CONDITIONS,
  RESULT_VALUES,
  TENANT_RESPONSES,
  type INSPECTION_STATUSES,
} from "@/modules/inspections/schema";

/**
 * Inspections (spec 10). Staff with inspection.view see the inspections of
 * the properties their grants cover; inspection.manage schedules and records
 * them. Templates are organization-wide: changing them needs an
 * organization-wide inspection.manage grant. Owners see their properties'
 * inspections read-only. Tenants see the finished inspections of their own
 * home (the household it was scheduled for) and may agree or disagree once.
 */

export type InspectionPortal = "manager" | "landlord" | "tenant" | "contractor";
export type InspectionType = (typeof INSPECTION_TYPES)[number];
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number];
export type ResultValue = (typeof RESULT_VALUES)[number];
export type ResultCondition = (typeof RESULT_CONDITIONS)[number];
export type OverallCondition = (typeof OVERALL_CONDITIONS)[number];
export type TenantResponse = (typeof TENANT_RESPONSES)[number];

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const isUuid = (value: unknown): value is string => typeof value === "string" && z.uuid().safeParse(value).success;
const property = (propertyId: string) => ({ kind: "property" as const, propertyId });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : null));

function staffScope(context: AccessContext, permission: "inspection.view" | "inspection.manage"): "all" | ReadonlySet<string> | null {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, permission);
  if (filter.all) return "all";
  return filter.propertyIds.size > 0 ? filter.propertyIds : null;
}

const holds = (context: AccessContext, relationship: "ownership" | "occupancy") =>
  context.grants.some((grant) => grant.relationship === relationship && grant.permissions.has("inspection.view"));

export function canViewInspections(context: AccessContext, portal: InspectionPortal): boolean {
  if (portal === "manager") return staffScope(context, "inspection.view") !== null;
  if (portal === "landlord") return holds(context, "ownership") && context.ownedPropertyIds.size > 0;
  if (portal !== "tenant") return false;
  return holds(context, "occupancy") && context.occupancies.size > 0;
}

export function canManageInspectionsAt(context: AccessContext, propertyId: string): boolean {
  return accessBasis(context, "inspection.manage", property(propertyId)) === "staff";
}

export function canAddInspections(context: AccessContext): boolean {
  return staffScope(context, "inspection.manage") !== null;
}

export function canManageTemplates(context: AccessContext): boolean {
  return accessBasis(context, "inspection.manage", ORGANIZATION_TARGET) === "staff";
}

/** Which inspections the portal shows, as a SQL condition on alias i. */
function portalCondition(context: AccessContext, portal: InspectionPortal): SQL | null {
  if (portal === "manager") {
    const scope = staffScope(context, "inspection.view");
    if (!scope) return null;
    return scope === "all" ? sql`true` : sql`i.property_id = any(${uuidArray(scope)}::uuid[])`;
  }
  if (portal === "landlord") {
    if (!canViewInspections(context, "landlord")) return null;
    return sql`i.property_id = any(${uuidArray(context.ownedPropertyIds)}::uuid[]) and i.status <> 'cancelled'`;
  }
  if (!canViewInspections(context, "tenant")) return null;
  return sql`i.occupancy_id = any(${uuidArray(context.occupancies.keys())}::uuid[]) and i.status = 'completed'`;
}

/** The caller's relationship to one inspection in this portal, or null when they may not see it. */
function inspectionBasis(context: AccessContext, portal: InspectionPortal, row: { property_id: string; occupancy_id: string | null; status: InspectionStatus }): boolean {
  if (portal === "manager") return accessBasis(context, "inspection.view", property(row.property_id)) === "staff";
  if (portal === "landlord") return row.status !== "cancelled" && accessBasis(context, "inspection.view", property(row.property_id)) === "owner";
  return row.status === "completed" && row.occupancy_id !== null && context.occupancies.has(row.occupancy_id) && holds(context, "occupancy");
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export type TemplateItem = {
  section: string | null;
  label: string;
};

/**
 * Parses the checklist text: a line ending in ":" starts a section; every
 * other non-empty line is an item in the current section.
 */
export function parseChecklist(text: string): TemplateItem[] {
  const items: TemplateItem[] = [];
  let section: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s*/, "");
    if (!line) continue;
    if (line.endsWith(":")) {
      section = line.slice(0, -1).trim().slice(0, 80) || null;
      continue;
    }
    items.push({ section, label: line.slice(0, 200) });
  }
  return items;
}

/** The checklist text for a list of items (the reverse of parseChecklist). */
export function checklistText(items: TemplateItem[]): string {
  const lines: string[] = [];
  let section: string | null = null;
  for (const item of items) {
    if (item.section !== section) {
      section = item.section;
      if (section) lines.push(`${section}:`);
    }
    lines.push(item.label);
  }
  return lines.join("\n");
}

export interface TemplateView {
  id: string;
  name: string;
  inspectionType: InspectionType;
  status: "active" | "archived";
  version: number;
  versionId: string;
  items: TemplateItem[];
  rowVersion: number;
}

export async function listTemplates(tx: Transaction, context: AccessContext, options: { includeArchived?: boolean } = {}): Promise<TemplateView[]> {
  if (!canViewInspections(context, "manager")) return [];
  const result = await tx.execute<{
    id: string;
    name: string;
    inspection_type: InspectionType;
    status: "active" | "archived";
    current_version: number;
    version_id: string;
    row_version: number;
    items: TemplateItem[] | null;
  }>(sql`
    select t.id, t.name, t.inspection_type, t.status, t.current_version, v.id as version_id, t.row_version,
      (select json_agg(json_build_object('section', it.section, 'label', it.label) order by it.position) from inspections.template_items it where it.version_id = v.id) as items
    from inspections.templates t
    join inspections.template_versions v on v.template_id = t.id and v.version = t.current_version
    ${options.includeArchived ? sql`` : sql`where t.status = 'active'`}
    order by t.name`);
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    inspectionType: row.inspection_type,
    status: row.status,
    version: row.current_version,
    versionId: row.version_id,
    items: row.items ?? [],
    rowVersion: row.row_version,
  }));
}

const templateInput = z.object({
  name: z.string().trim().min(1).max(120),
  inspectionType: z.enum(INSPECTION_TYPES),
  checklist: z.string().max(20000),
});

function parseTemplate(raw: unknown) {
  const parsed = templateInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "name" ? "Enter a name." : field === "inspectionType" ? "Choose a type." : "The checklist is too long.", { field });
  }
  const items = parseChecklist(parsed.data.checklist);
  if (items.length === 0) throw validationFailed("Add at least one item.", { field: "checklist" });
  if (items.length > MAX_TEMPLATE_ITEMS) throw validationFailed(`Keep it to ${MAX_TEMPLATE_ITEMS} items.`, { field: "checklist" });
  return { ...parsed.data, items };
}

async function insertVersion(tx: Transaction, context: AccessContext, templateId: string, version: number, items: TemplateItem[]): Promise<void> {
  const created = await tx.execute<{ id: string }>(sql`
    insert into inspections.template_versions (organization_id, template_id, version, created_by)
    values (${context.organization.id}::uuid, ${templateId}::uuid, ${version}, ${context.userId}::uuid) returning id`);
  const versionId = created.rows[0]!.id;
  const rows = items.map((item, index) => sql`(${context.organization.id}::uuid, ${versionId}::uuid, ${index + 1}, ${item.section}, ${item.label})`);
  await tx.execute(sql`insert into inspections.template_items (organization_id, version_id, position, section, label) values ${sql.join(rows, sql`, `)}`);
}

async function auditTemplate(tx: Transaction, context: AccessContext, action: string, id: string, details: Record<string, unknown> = {}) {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType: "inspection_template", resourceId: id, outcome: "success", details });
}

export async function createTemplate(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  if (!canManageTemplates(context)) throw forbidden();
  const input = parseTemplate(raw);
  const created = await tx.execute<{ id: string }>(sql`
    insert into inspections.templates (organization_id, name, inspection_type, created_by, updated_by)
    values (${context.organization.id}::uuid, ${input.name}, ${input.inspectionType}, ${context.userId}::uuid, ${context.userId}::uuid) returning id`);
  const id = created.rows[0]!.id;
  await insertVersion(tx, context, id, 1, input.items);
  await auditTemplate(tx, context, "inspection_template.created", id, { items: input.items.length });
  return { id };
}

/** Saves a template; a changed checklist becomes a new version (inspections keep the one they were made from). */
export async function updateTemplate(tx: Transaction, context: AccessContext, templateId: string, raw: unknown, rowVersion: number): Promise<void> {
  if (!canManageTemplates(context)) throw forbidden();
  if (!isUuid(templateId)) throw notFoundError();
  const input = parseTemplate(raw);
  const found = await tx.execute<{ current_version: number; row_version: number; version_id: string }>(sql`
    select t.current_version, t.row_version, v.id as version_id from inspections.templates t
    join inspections.template_versions v on v.template_id = t.id and v.version = t.current_version
    where t.id = ${templateId}::uuid for update of t`);
  const current = found.rows[0];
  if (!current) throw notFoundError();
  if (current.row_version !== rowVersion) throw new AppError("version_conflict", "This template changed. Refresh the page.");
  const existing = await tx.execute<TemplateItem>(sql`select section, label from inspections.template_items where version_id = ${current.version_id}::uuid order by position`);
  const changed = checklistText(existing.rows) !== checklistText(input.items);
  const version = changed ? current.current_version + 1 : current.current_version;
  if (changed) await insertVersion(tx, context, templateId, version, input.items);
  await tx.execute(sql`
    update inspections.templates set name = ${input.name}, inspection_type = ${input.inspectionType}, current_version = ${version}, updated_by = ${context.userId}::uuid
    where id = ${templateId}::uuid`);
  await auditTemplate(tx, context, "inspection_template.updated", templateId, { version });
}

export async function setTemplateArchived(tx: Transaction, context: AccessContext, templateId: string, archived: boolean): Promise<void> {
  if (!canManageTemplates(context)) throw forbidden();
  if (!isUuid(templateId)) throw notFoundError();
  const updated = await tx.execute(sql`
    update inspections.templates set status = ${archived ? "archived" : "active"}, updated_by = ${context.userId}::uuid where id = ${templateId}::uuid`);
  if ((updated.rowCount ?? 0) === 0) throw notFoundError();
  await auditTemplate(tx, context, archived ? "inspection_template.archived" : "inspection_template.restored", templateId);
}

// ---------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------

export interface InspectionListItem {
  id: string;
  reference: string;
  name: string;
  inspectionType: InspectionType;
  propertyId: string;
  propertyName: string;
  unitNumber: string | null;
  scheduledOn: string;
  status: InspectionStatus;
  completedAt: Date | null;
  issues: number;
  pending: number;
  tenantResponse: TenantResponse | null;
}

type ListRow = {
  id: string;
  reference: string;
  name: string;
  inspection_type: InspectionType;
  property_id: string;
  property_name: string;
  unit_number: string | null;
  scheduled_on: string;
  status: InspectionStatus;
  completed_at: Date | string | null;
  issues: number;
  pending: number;
  tenant_response: TenantResponse | null;
};

const LIST_COLUMNS = sql`
  i.id, i.reference, i.name, i.inspection_type, i.property_id, p.name as property_name, u.unit_number, i.scheduled_on::text as scheduled_on, i.status,
  i.completed_at, i.tenant_response,
  (select count(*)::int from inspections.results r where r.inspection_id = i.id and r.result = 'issue') as issues,
  (select count(*)::int from inspections.results r where r.inspection_id = i.id and r.result = 'pending') as pending`;

const toListItem = (row: ListRow): InspectionListItem => ({
  id: row.id,
  reference: row.reference,
  name: row.name,
  inspectionType: row.inspection_type,
  propertyId: row.property_id,
  propertyName: row.property_name,
  unitNumber: row.unit_number,
  scheduledOn: row.scheduled_on,
  status: row.status,
  completedAt: row.completed_at === null ? null : new Date(row.completed_at),
  issues: row.issues,
  pending: row.pending,
  tenantResponse: row.tenant_response,
});

export async function listInspections(
  tx: Transaction,
  context: AccessContext,
  portal: InspectionPortal,
  filter: { view?: "open" | "completed" | "all"; propertyId?: string } = {},
): Promise<InspectionListItem[]> {
  const condition = portalCondition(context, portal);
  if (!condition) return [];
  const conditions: SQL[] = [condition];
  const view = filter.view ?? "open";
  if (view === "open") conditions.push(sql`i.status in ('scheduled', 'in_progress')`);
  if (view === "completed") conditions.push(sql`i.status = 'completed'`);
  if (isUuid(filter.propertyId)) conditions.push(sql`i.property_id = ${filter.propertyId}::uuid`);
  const result = await tx.execute<ListRow>(sql`
    select ${LIST_COLUMNS} from inspections.inspections i
    join portfolio.properties p on p.id = i.property_id left join portfolio.units u on u.id = i.unit_id
    where ${sql.join(conditions, sql` and `)}
    order by ${view === "open" ? sql`i.scheduled_on, i.reference` : sql`coalesce(i.completed_at, i.created_at) desc`} limit 500`);
  return result.rows.map(toListItem);
}

export interface ResultView {
  id: string;
  position: number;
  section: string | null;
  label: string;
  result: ResultValue;
  condition: ResultCondition | null;
  note: string | null;
  action: string | null;
  dueOn: string | null;
  request: { id: string; title: string } | null;
  photos: PhotoRef[];
  /** The same item on the unit's last completed move-in inspection (move-out only). */
  moveIn: { result: ResultValue; condition: ResultCondition | null; note: string | null; photos: PhotoRef[] } | null;
}

export type PhotoRef = { id: string; width: number | null; height: number | null };

export interface InspectionDetail extends InspectionListItem {
  unitId: string | null;
  overallCondition: OverallCondition | null;
  summary: string | null;
  tenantComment: string | null;
  respondedAt: Date | null;
  inspectorName: string | null;
  templateVersion: number;
  /** When the unit's last move-in inspection was completed (move-outs only). */
  moveInCompletedAt: Date | null;
  results: ResultView[];
  rowVersion: number;
  /** Scheduled for the household living there (only those have a tenant answer). */
  forHousehold: boolean;
  canManage: boolean;
  canRespond: boolean;
}

function photosByResult(photos: Awaited<ReturnType<typeof linkedPhotos>>): Map<string, PhotoRef[]> {
  const byResult = new Map<string, PhotoRef[]>();
  for (const photo of photos) byResult.set(photo.ownerId, [...(byResult.get(photo.ownerId) ?? []), { id: photo.id, width: photo.width, height: photo.height }]);
  return byResult;
}

export async function getInspection(tx: Transaction, context: AccessContext, portal: InspectionPortal, inspectionId: string): Promise<InspectionDetail | null> {
  if (!isUuid(inspectionId)) return null;
  const found = await tx.execute<
    ListRow & {
      unit_id: string | null;
      occupancy_id: string | null;
      overall_condition: OverallCondition | null;
      summary: string | null;
      tenant_comment: string | null;
      responded_at: Date | string | null;
      inspector_name: string | null;
      version: number;
      row_version: number;
    }
  >(sql`
    select ${LIST_COLUMNS}, i.unit_id, i.occupancy_id, i.overall_condition, i.summary, i.tenant_comment, i.responded_at, up.display_name as inspector_name,
      v.version, i.row_version
    from inspections.inspections i
    join portfolio.properties p on p.id = i.property_id left join portfolio.units u on u.id = i.unit_id
    join inspections.template_versions v on v.id = i.template_version_id
    left join identity.user_profiles up on up.user_id = i.inspector_user_id
    where i.id = ${inspectionId}::uuid`);
  const row = found.rows[0];
  if (!row || !inspectionBasis(context, portal, row)) return null;
  const staff = portal === "manager";
  const results = await tx.execute<{
    id: string;
    position: number;
    section: string | null;
    label: string;
    result: ResultValue;
    condition: ResultCondition | null;
    note: string | null;
    action: string | null;
    due_on: string | null;
    request_id: string | null;
    request_title: string | null;
  }>(sql`
    select r.id, r.position, r.section, r.label, r.result, r.condition, r.note, r.action, r.due_on::text as due_on, r.request_id, mr.title as request_title
    from inspections.results r left join maintenance.requests mr on mr.id = r.request_id
    where r.inspection_id = ${inspectionId}::uuid order by r.position`);

  // Move-out: line up each item with the unit's last completed move-in.
  let moveInCompletedAt: Date | null = null;
  const moveIn = new Map<string, ResultView["moveIn"]>();
  if (row.inspection_type === "move_out" && row.unit_id) {
    const previous = await tx.execute<{ id: string; completed_at: Date | string }>(sql`
      select i.id, i.completed_at from inspections.inspections i
      where i.unit_id = ${row.unit_id}::uuid and i.inspection_type = 'move_in' and i.status = 'completed' and i.id <> ${inspectionId}::uuid
        ${portal === "tenant" ? sql`and i.occupancy_id = ${row.occupancy_id}::uuid` : sql``}
      order by i.completed_at desc limit 1`);
    const before = previous.rows[0];
    if (before) {
      moveInCompletedAt = new Date(before.completed_at);
      const lines = await tx.execute<{ id: string; section: string | null; label: string; result: ResultValue; condition: ResultCondition | null; note: string | null }>(sql`
        select id, section, label, result, condition, note from inspections.results where inspection_id = ${before.id}::uuid`);
      const earlier = photosByResult(await linkedPhotos(tx, "inspections.result_files", "result_id", sql`l.result_id in (select id from inspections.results where inspection_id = ${before.id}::uuid)`));
      for (const line of lines.rows) {
        moveIn.set(`${line.section ?? ""}|${line.label}`, { result: line.result, condition: line.condition, note: line.note, photos: earlier.get(line.id) ?? [] });
      }
    }
  }
  const photos = photosByResult(await linkedPhotos(tx, "inspections.result_files", "result_id", sql`l.result_id in (select id from inspections.results where inspection_id = ${inspectionId}::uuid)`));

  return {
    ...toListItem(row),
    unitId: row.unit_id,
    overallCondition: row.overall_condition,
    summary: row.summary,
    tenantComment: row.tenant_comment,
    respondedAt: row.responded_at === null ? null : new Date(row.responded_at),
    inspectorName: row.inspector_name,
    templateVersion: row.version,
    moveInCompletedAt,
    results: results.rows.map((item) => ({
      id: item.id,
      position: item.position,
      section: item.section,
      label: item.label,
      result: item.result,
      condition: item.condition,
      note: item.note,
      // Corrective actions and requests are staff business.
      action: staff ? item.action : null,
      dueOn: staff ? item.due_on : null,
      request: staff && item.request_id && item.request_title ? { id: item.request_id, title: item.request_title } : null,
      photos: photos.get(item.id) ?? [],
      moveIn: moveIn.get(`${item.section ?? ""}|${item.label}`) ?? null,
    })),
    rowVersion: row.row_version,
    forHousehold: row.occupancy_id !== null,
    canManage: staff && canManageInspectionsAt(context, row.property_id),
    canRespond: portal === "tenant" && row.status === "completed" && row.tenant_response === null,
  };
}

/** Properties in the caller's scope for this portal, for filters. */
export async function inspectionProperties(tx: Transaction, context: AccessContext, portal: InspectionPortal): Promise<{ id: string; name: string }[]> {
  if (portal === "tenant") return [];
  const scope = portal === "manager" ? staffScope(context, "inspection.view") : canViewInspections(context, "landlord") ? context.ownedPropertyIds : null;
  if (!scope) return [];
  const result = await tx.execute<{ id: string; name: string }>(sql`
    select p.id, p.name from portfolio.properties p where p.archived_at is null
      ${scope === "all" ? sql`` : sql`and p.id = any(${uuidArray(scope)}::uuid[])`} order by p.name`);
  return result.rows;
}

/** Places where the caller may schedule inspections: "p:<id>" or "u:<id>". */
export async function inspectionLocations(tx: Transaction, context: AccessContext): Promise<{ value: string; label: string }[]> {
  const scope = staffScope(context, "inspection.manage");
  if (!scope) return [];
  const result = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number
    from portfolio.properties p left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null ${scope === "all" ? sql`` : sql`and p.id = any(${uuidArray(scope)}::uuid[])`}
    order by p.name, u.unit_number nulls first`);
  const options: { value: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const row of result.rows) {
    if (!seen.has(row.property_id)) {
      seen.add(row.property_id);
      options.push({ value: `p:${row.property_id}`, label: row.property_name });
    }
    if (row.unit_id) options.push({ value: `u:${row.unit_id}`, label: `${row.property_name} · ${row.unit_number}` });
  }
  return options;
}

async function audit(tx: Transaction, context: AccessContext, action: string, id: string, details: Record<string, unknown> = {}) {
  await recordAudit(tx, { organizationId: context.organization.id, actorUserId: context.userId, action, resourceType: "inspection", resourceId: id, outcome: "success", details });
}

const scheduleInput = z.object({ templateId: z.uuid(), location: z.string().trim().regex(/^[pu]:[0-9a-f-]{36}$/i), scheduledOn: isoDate });

/** Schedules an inspection from a template's current version, copying its items. */
export async function scheduleInspection(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  if (!canAddInspections(context)) throw forbidden();
  const parsed = scheduleInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "templateId" ? "Choose a template." : field === "location" ? "Choose where it is." : "Enter the date.", { field });
  }
  const input = parsed.data;
  const [kind, id] = input.location.split(":") as ["p" | "u", string];
  const place = (
    kind === "u"
      ? await tx.execute<{ property_id: string; unit_id: string | null }>(sql`
          select u.property_id, u.id as unit_id from portfolio.units u join portfolio.properties p on p.id = u.property_id
          where u.id = ${id}::uuid and u.archived_at is null and p.archived_at is null`)
      : await tx.execute<{ property_id: string; unit_id: string | null }>(sql`
          select p.id as property_id, null::uuid as unit_id from portfolio.properties p where p.id = ${id}::uuid and p.archived_at is null`)
  ).rows[0];
  if (!place || !canManageInspectionsAt(context, place.property_id)) throw validationFailed("Choose where it is.", { field: "location" });
  const template = (
    await tx.execute<{ name: string; inspection_type: InspectionType; version_id: string }>(sql`
      select t.name, t.inspection_type, v.id as version_id from inspections.templates t
      join inspections.template_versions v on v.template_id = t.id and v.version = t.current_version
      where t.id = ${input.templateId}::uuid and t.status = 'active'`)
  ).rows[0];
  if (!template) throw validationFailed("Choose a template.", { field: "templateId" });
  // The household living there now is the one that may see and answer it.
  const occupancy = place.unit_id
    ? (
        await tx.execute<{ id: string }>(sql`
          select o.id from portfolio.occupancies o
          where o.unit_id = ${place.unit_id}::uuid and o.status = 'active' and o.starts_on <= ${input.scheduledOn}::date
            and (o.ends_on is null or o.ends_on >= ${input.scheduledOn}::date)
          order by o.starts_on desc limit 1`)
      ).rows[0]?.id ?? null
    : null;
  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'INS') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate an inspection reference");
  const created = await tx.execute<{ id: string }>(sql`
    insert into inspections.inspections (organization_id, reference, template_version_id, name, inspection_type, property_id, unit_id, occupancy_id, scheduled_on,
      created_by, updated_by)
    values (${context.organization.id}::uuid, ${reference}, ${template.version_id}::uuid, ${template.name}, ${template.inspection_type}, ${place.property_id}::uuid,
      ${place.unit_id}::uuid, ${occupancy}::uuid, ${input.scheduledOn}::date, ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const inspectionId = created.rows[0]!.id;
  await tx.execute(sql`
    insert into inspections.results (organization_id, inspection_id, position, section, label, updated_by)
    select ${context.organization.id}::uuid, ${inspectionId}::uuid, it.position, it.section, it.label, ${context.userId}::uuid
    from inspections.template_items it where it.version_id = ${template.version_id}::uuid`);
  await audit(tx, context, "inspection.scheduled", inspectionId, { reference });
  return { id: inspectionId, reference };
}

type LockedInspection = { id: string; reference: string; name: string; property_id: string; unit_id: string | null; occupancy_id: string | null; status: InspectionStatus; row_version: number };

async function lockInspection(tx: Transaction, context: AccessContext, inspectionId: string, rowVersion?: number): Promise<LockedInspection> {
  if (!isUuid(inspectionId)) throw notFoundError();
  const found = await tx.execute<LockedInspection>(sql`
    select id, reference, name, property_id, unit_id, occupancy_id, status, row_version from inspections.inspections where id = ${inspectionId}::uuid for update`);
  const row = found.rows[0];
  if (!row || accessBasis(context, "inspection.view", property(row.property_id)) !== "staff") throw notFoundError();
  if (!canManageInspectionsAt(context, row.property_id)) throw forbidden();
  if (rowVersion !== undefined && row.row_version !== rowVersion) throw new AppError("version_conflict", "This inspection changed. Refresh the page.");
  return row;
}

const resultLine = z.object({
  id: z.uuid(),
  result: z.enum(RESULT_VALUES),
  condition: z
    .string()
    .optional()
    .transform((value) => (value ? value : null))
    .pipe(z.enum(RESULT_CONDITIONS).nullable()),
  note: optionalText(2000),
  action: optionalText(2000),
  dueOn: z
    .string()
    .optional()
    .transform((value) => (value ? value : null))
    .pipe(isoDate.nullable()),
});

/** Saves the results the inspector entered; starts the inspection on the first save. */
export async function saveResults(tx: Transaction, context: AccessContext, inspectionId: string, rawLines: unknown[], rowVersion: number): Promise<void> {
  const inspection = await lockInspection(tx, context, inspectionId, rowVersion);
  if (inspection.status !== "scheduled" && inspection.status !== "in_progress") throw new AppError("conflict", "This inspection is closed.");
  const lines = rawLines.map((raw) => {
    const parsed = resultLine.safeParse(raw);
    if (!parsed.success) throw validationFailed(parsed.error.issues.some((issue) => issue.path[0] === "dueOn") ? "Enter a valid deadline." : "Check the results.");
    return parsed.data;
  });
  for (const line of lines) {
    // Actions and deadlines belong to issues only.
    const issue = line.result === "issue";
    await tx.execute(sql`
      update inspections.results set result = ${line.result}, condition = ${line.condition}, note = ${line.note}, action = ${issue ? line.action : null},
        due_on = ${issue ? line.dueOn : null}::date, updated_at = now(), updated_by = ${context.userId}::uuid
      where id = ${line.id}::uuid and inspection_id = ${inspectionId}::uuid and (request_id is null or ${line.result} = 'issue')`);
  }
  await tx.execute(sql`
    update inspections.inspections set status = 'in_progress', started_at = coalesce(started_at, now()), inspector_user_id = coalesce(inspector_user_id, ${context.userId}::uuid),
      updated_by = ${context.userId}::uuid
    where id = ${inspectionId}::uuid`);
  if (inspection.status === "scheduled") await audit(tx, context, "inspection.started", inspectionId);
}

const completeInput = z.object({
  overallCondition: z.enum(OVERALL_CONDITIONS),
  summary: optionalText(4000),
});

/** Completes an inspection once every item is answered; tells the household when there is one. */
export async function completeInspection(tx: Transaction, context: AccessContext, inspectionId: string, raw: unknown, rowVersion: number): Promise<void> {
  const inspection = await lockInspection(tx, context, inspectionId, rowVersion);
  if (inspection.status !== "in_progress" && inspection.status !== "scheduled") throw new AppError("conflict", "This inspection is closed.");
  const pending = await tx.execute<{ count: number }>(sql`select count(*)::int as count from inspections.results where inspection_id = ${inspectionId}::uuid and result = 'pending'`);
  if ((pending.rows[0]?.count ?? 0) > 0) throw validationFailed("Answer every item first.");
  const parsed = completeInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Choose the overall condition.", { field: "overallCondition" });
  await tx.execute(sql`
    update inspections.inspections set status = 'completed', completed_at = now(), started_at = coalesce(started_at, now()),
      inspector_user_id = coalesce(inspector_user_id, ${context.userId}::uuid), overall_condition = ${parsed.data.overallCondition}, summary = ${parsed.data.summary},
      updated_by = ${context.userId}::uuid
    where id = ${inspectionId}::uuid`);
  await audit(tx, context, "inspection.completed", inspectionId, { overallCondition: parsed.data.overallCondition });
  if (inspection.occupancy_id) await notifyHousehold(tx, context, inspection);
}

/** In-app notice to each tenant of the household it was for (no email). */
async function notifyHousehold(tx: Transaction, context: AccessContext, inspection: LockedInspection): Promise<void> {
  const occupancyId = inspection.occupancy_id;
  if (!occupancyId) return;
  const candidates = await tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and m.user_id <> ${context.userId}::uuid
      and ro.relationship = 'occupancy' and rp.permission_code = 'inspection.view'`);
  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const candidate of candidates.rows) {
    const recipient = await loadAccessContext(tx, candidate.user_id, context.organization.id);
    if (!recipient || !inspectionBasis(recipient, "tenant", { property_id: inspection.property_id, occupancy_id: occupancyId, status: "completed" })) continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: candidate.user_id,
      portal: "tenant",
      eventType: "inspection.completed",
      title: "Inspection Completed",
      detail: inspection.name,
      resourceType: "inspection",
      resourceId: inspection.id,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
}

export async function cancelInspection(tx: Transaction, context: AccessContext, inspectionId: string, rowVersion: number): Promise<void> {
  const inspection = await lockInspection(tx, context, inspectionId, rowVersion);
  if (inspection.status !== "scheduled" && inspection.status !== "in_progress") throw new AppError("conflict", "This inspection is closed.");
  await tx.execute(sql`update inspections.inspections set status = 'cancelled', updated_by = ${context.userId}::uuid where id = ${inspectionId}::uuid`);
  await audit(tx, context, "inspection.cancelled", inspectionId);
}

const findingInput = z.object({
  resultId: z.uuid(),
  category: z.enum(REQUEST_CATEGORIES),
  priority: z.enum(REQUEST_PRIORITIES),
  title: z.string().trim().min(1).max(120),
});

/** Turns an issue into a maintenance request (source "inspection"), linked both ways. */
export async function createFindingRequest(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string; reference: string }> {
  const parsed = findingInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "title" ? "Enter a title." : field === "category" ? "Choose a category." : "Check the details.", { field });
  }
  const input = parsed.data;
  const found = await tx.execute<{ inspection_id: string; label: string; section: string | null; result: ResultValue; note: string | null; action: string | null; request_id: string | null }>(sql`
    select inspection_id, label, section, result, note, action, request_id from inspections.results where id = ${input.resultId}::uuid for update`);
  const line = found.rows[0];
  if (!line) throw notFoundError();
  const inspection = await lockInspection(tx, context, line.inspection_id);
  if (line.result !== "issue") throw validationFailed("Only issues become requests.");
  if (line.request_id) throw new AppError("conflict", "This issue already has a request.");
  const description = [line.section ? `${line.section}: ${line.label}` : line.label, line.note, line.action].filter(Boolean).join("\n\n").slice(0, 4000);
  const created = await createRequest(tx, context, {
    propertyId: inspection.property_id,
    unitId: inspection.unit_id ?? undefined,
    category: input.category,
    title: input.title,
    description: `${inspection.name}\n\n${description}`.slice(0, 4000),
    priority: input.priority,
    source: "inspection",
  });
  await tx.execute(sql`update inspections.results set request_id = ${created.id}::uuid, updated_at = now(), updated_by = ${context.userId}::uuid where id = ${input.resultId}::uuid`);
  await audit(tx, context, "inspection.request_created", inspection.id, { resultId: input.resultId, requestId: created.id });
  return created;
}

const responseInput = z.object({ response: z.enum(TENANT_RESPONSES), comment: optionalText(2000) });

/** A tenant agrees or disagrees with a finished inspection of their home, once. Staff are told about disagreements. */
export async function respondToInspection(tx: Transaction, context: AccessContext, inspectionId: string, raw: unknown): Promise<void> {
  const parsed = responseInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Choose a response.", { field: "response" });
  if (parsed.data.response === "disagreed" && !parsed.data.comment) throw validationFailed("Say what you disagree with.", { field: "comment" });
  if (!isUuid(inspectionId)) throw notFoundError();
  const found = await tx.execute<{ id: string; reference: string; name: string; property_id: string; occupancy_id: string | null; status: InspectionStatus; tenant_response: string | null }>(sql`
    select id, reference, name, property_id, occupancy_id, status, tenant_response from inspections.inspections where id = ${inspectionId}::uuid for update`);
  const row = found.rows[0];
  if (!row || !inspectionBasis(context, "tenant", row)) throw notFoundError();
  if (row.tenant_response) throw new AppError("conflict", "You already answered.");
  await tx.execute(sql`
    update inspections.inspections set tenant_response = ${parsed.data.response}, tenant_comment = ${parsed.data.comment}, responded_at = now(),
      responded_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${inspectionId}::uuid`);
  await audit(tx, context, "inspection.responded", inspectionId, { response: parsed.data.response });
  await tx.insert(notifications).values({
    organizationId: context.organization.id,
    recipientUserId: (await inspectorOrCreator(tx, inspectionId)) ?? context.userId,
    portal: "manager",
    eventType: `inspection.${parsed.data.response}`,
    title: parsed.data.response === "agreed" ? "Inspection Agreed" : "Inspection Disputed",
    detail: row.name,
    resourceType: "inspection",
    resourceId: inspectionId,
    actorUserId: context.userId,
  });
}

async function inspectorOrCreator(tx: Transaction, inspectionId: string): Promise<string | null> {
  const found = await tx.execute<{ user_id: string | null }>(sql`select coalesce(inspector_user_id, created_by) as user_id from inspections.inspections where id = ${inspectionId}::uuid`);
  return found.rows[0]?.user_id ?? null;
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

export const MAX_PHOTOS_PER_ITEM = 10;

/** Adds photos to one checklist item while the inspection is open (staff who may record it). */
export async function addResultPhotos(tx: Transaction, context: AccessContext, resultId: string, photos: ProcessedPhoto[]): Promise<number> {
  if (photos.length === 0) return 0;
  if (!isUuid(resultId)) throw notFoundError();
  const found = await tx.execute<{ inspection_id: string }>(sql`select inspection_id from inspections.results where id = ${resultId}::uuid`);
  const line = found.rows[0];
  if (!line) throw notFoundError();
  const inspection = await lockInspection(tx, context, line.inspection_id);
  if (inspection.status !== "scheduled" && inspection.status !== "in_progress") throw new AppError("conflict", "This inspection is closed.");
  const existing = await tx.execute<{ count: number }>(sql`select count(*)::int as count from inspections.result_files where result_id = ${resultId}::uuid`);
  if ((existing.rows[0]?.count ?? 0) + photos.length > MAX_PHOTOS_PER_ITEM) throw new AppError("conflict", `Items can have up to ${MAX_PHOTOS_PER_ITEM} photos.`);
  for (const fileId of await storePhotos(tx, context, photos)) {
    await tx.execute(sql`
      insert into inspections.result_files (organization_id, result_id, file_id, created_by)
      values (${context.organization.id}::uuid, ${resultId}::uuid, ${fileId}::uuid, ${context.userId}::uuid)`);
  }
  await audit(tx, context, "inspection.photos_added", inspection.id, { resultId, count: photos.length });
  return photos.length;
}

/** The storage key of an inspection photo the caller may see in any portal, or null. */
export async function inspectionPhotoKey(tx: Transaction, context: AccessContext, fileId: string, size: "full" | "thumb"): Promise<string | null> {
  if (!isUuid(fileId)) return null;
  const found = await tx.execute<{ storage_key: string; thumbnail_key: string | null; property_id: string; occupancy_id: string | null; status: InspectionStatus }>(sql`
    select f.storage_key, f.thumbnail_key, i.property_id, i.occupancy_id, i.status
    from inspections.result_files l join documents.files f on f.id = l.file_id
    join inspections.results r on r.id = l.result_id join inspections.inspections i on i.id = r.inspection_id
    where l.file_id = ${fileId}::uuid`);
  const row = found.rows[0];
  if (!row) return null;
  const allowed = (["manager", "landlord", "tenant"] as const).some((portal) => inspectionBasis(context, portal, row));
  return allowed ? photoKey(row, size) : null;
}

export const DEFAULT_CHECKLIST = checklistText(
  [
    ["Entry", ["Door and Lock", "Walls", "Floor", "Lights and Switches"]],
    ["Living Room", ["Walls", "Floor", "Windows", "Lights and Outlets"]],
    ["Kitchen", ["Sink and Faucet", "Cabinets", "Counters", "Appliances", "Floor"]],
    ["Bathroom", ["Toilet", "Sink and Faucet", "Tub or Shower", "Ventilation", "Floor"]],
    ["Bedroom", ["Walls", "Floor", "Windows", "Closet"]],
    ["Safety", ["Smoke Alarms", "Carbon Monoxide Alarm", "Fire Extinguisher"]],
    ["Exterior", ["Steps and Railings", "Gutters", "Yard"]],
  ].flatMap(([section, labels]) => (labels as string[]).map((label) => ({ section: section as string, label }))),
);

export { localToday };
