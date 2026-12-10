import { sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { holdsAsStaff, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { phoneDigits, validPhone } from "@/server/format/phone";
import {
  COMPLIANCE_TYPES,
  CONTACT_ROLES,
  CONTRACTOR_STATUSES,
  CONTRACTOR_TRADES,
  complianceItems,
  contractorContacts,
  contractors,
} from "@/modules/contractors/schema";

/**
 * Contractor directory (spec 4). The directory is organization-wide: any staff
 * member holding contractor.view may read it, and contractor.manage may edit
 * it. Owners, tenants and contractors themselves never reach it here.
 */

export type ContractorStatus = (typeof CONTRACTOR_STATUSES)[number];
export type ContractorTrade = (typeof CONTRACTOR_TRADES)[number];
export type ComplianceType = (typeof COMPLIANCE_TYPES)[number];
export type ComplianceState = "expired" | "expiring" | "verified" | "unverified";

const EXPIRING_DAYS = 30;

function requireView(context: AccessContext): void {
  if (!holdsAsStaff(context, "contractor.view")) throw notFoundError();
}

function requireManage(context: AccessContext): void {
  requireView(context);
  if (!holdsAsStaff(context, "contractor.manage")) throw forbidden();
}

export function canManageContractors(context: AccessContext): boolean {
  return holdsAsStaff(context, "contractor.manage");
}

const today = (context: AccessContext) => sql`(now() at time zone ${context.organization.timezone})::date`;

/** Expired beats expiring beats unverified; verified means current and checked. */
export function complianceState(item: { expiresOn: string | null; verified: boolean }, todayIso: string): ComplianceState {
  if (item.expiresOn && item.expiresOn < todayIso) return "expired";
  if (item.expiresOn) {
    const soon = new Date(`${todayIso}T00:00:00Z`);
    soon.setUTCDate(soon.getUTCDate() + EXPIRING_DAYS);
    if (item.expiresOn <= soon.toISOString().slice(0, 10)) return "expiring";
  }
  return item.verified ? "verified" : "unverified";
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface ContractorListItem {
  id: string;
  reference: string;
  name: string;
  trades: ContractorTrade[];
  status: ContractorStatus;
  phone: string | null;
  email: string | null;
  emergencyService: boolean;
  expired: number;
  expiring: number;
}

export interface ContractorFilter {
  q?: string;
  trade?: string;
  /** "active" (default), "all", or one status. */
  status?: string;
}

type ListRow = {
  id: string;
  reference: string;
  name: string;
  trades: ContractorTrade[];
  status: ContractorStatus;
  phone: string | null;
  email: string | null;
  emergency_service: boolean;
  expired: number;
  expiring: number;
};

export async function listContractors(tx: Transaction, context: AccessContext, filter: ContractorFilter = {}): Promise<ContractorListItem[]> {
  requireView(context);
  const q = filter.q?.trim().slice(0, 100) ?? "";
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const trade = (CONTRACTOR_TRADES as readonly string[]).includes(filter.trade ?? "") ? filter.trade! : null;
  const status = filter.status === "all" ? null : (CONTRACTOR_STATUSES as readonly string[]).includes(filter.status ?? "") ? filter.status! : "active";
  const result = await tx.execute<ListRow>(sql`
    select c.id, c.reference, c.name, c.trades, c.status, c.emergency_service,
      coalesce(c.phone, pc.phone) as phone, coalesce(c.email, pc.email) as email,
      (select count(*)::int from contractors.compliance_items ci
        where ci.contractor_id = c.id and ci.active and ci.expires_on < ${today(context)}) as expired,
      (select count(*)::int from contractors.compliance_items ci
        where ci.contractor_id = c.id and ci.active and ci.expires_on >= ${today(context)}
          and ci.expires_on <= ${today(context)} + ${EXPIRING_DAYS}::int) as expiring
    from contractors.contractors c
    left join contractors.contacts pc on pc.contractor_id = c.id and pc.is_primary and pc.active
    where ${status ? sql`c.status = ${status}` : sql`true`}
      and ${trade ? sql`${trade} = any(c.trades)` : sql`true`}
      and ${q ? sql`(c.name ilike ${pattern} or c.reference ilike ${pattern} or c.phone ilike ${pattern} or c.email ilike ${pattern}
        or exists (select 1 from contractors.contacts k where k.contractor_id = c.id and k.active and (k.name ilike ${pattern} or k.phone ilike ${pattern} or k.email ilike ${pattern})))` : sql`true`}
    order by c.name
    limit 500`);
  return result.rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    name: row.name,
    trades: row.trades,
    status: row.status,
    phone: row.phone,
    email: row.email,
    emergencyService: row.emergency_service,
    expired: row.expired,
    expiring: row.expiring,
  }));
}

export interface ContactView {
  id: string;
  name: string;
  role: (typeof CONTACT_ROLES)[number];
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
}

export interface ComplianceView {
  id: string;
  itemType: ComplianceType;
  identifier: string | null;
  issuer: string | null;
  expiresOn: string | null;
  verifiedAt: Date | null;
  verifiedByName: string | null;
  state: ComplianceState;
}

export interface ContractorDetail extends ContractorListItem {
  rowVersion: number;
  /** The company's own phone and email (phone/email fall back to the primary contact's). */
  ownPhone: string | null;
  ownEmail: string | null;
  website: string | null;
  addressLine1: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  notes: string | null;
  contacts: ContactView[];
  compliance: ComplianceView[];
  canManage: boolean;
}

export async function getContractor(tx: Transaction, context: AccessContext, contractorId: string): Promise<ContractorDetail | null> {
  requireView(context);
  if (!z.uuid().safeParse(contractorId).success) return null;
  const result = await tx.execute<
    ListRow & {
      row_version: number;
      website: string | null;
      address_line1: string | null;
      city: string | null;
      region: string | null;
      postal_code: string | null;
      notes: string | null;
      today: string;
    }
  >(sql`
    select c.id, c.reference, c.name, c.trades, c.status, c.emergency_service, c.phone, c.email, c.row_version,
      c.website, c.address_line1, c.city, c.region, c.postal_code, c.notes, 0 as expired, 0 as expiring,
      to_char(${today(context)}, 'YYYY-MM-DD') as today
    from contractors.contractors c where c.id = ${contractorId}::uuid`);
  const row = result.rows[0];
  if (!row) return null;

  const contacts = await tx.execute<{ id: string; name: string; role: ContactView["role"]; phone: string | null; email: string | null; is_primary: boolean }>(sql`
    select k.id, k.name, k.role, k.phone, k.email, k.is_primary
    from contractors.contacts k
    where k.contractor_id = ${contractorId}::uuid and k.active
    order by k.is_primary desc, k.name`);
  const items = await tx.execute<{
    id: string;
    item_type: ComplianceType;
    identifier: string | null;
    issuer: string | null;
    expires_on: string | null;
    verified_at: Date | string | null;
    verified_by_name: string | null;
  }>(sql`
    select ci.id, ci.item_type, ci.identifier, ci.issuer, to_char(ci.expires_on, 'YYYY-MM-DD') as expires_on, ci.verified_at,
      up.display_name as verified_by_name
    from contractors.compliance_items ci
    left join identity.user_profiles up on up.user_id = ci.verified_by
    where ci.contractor_id = ${contractorId}::uuid and ci.active
    order by ci.item_type, ci.expires_on nulls last`);

  const compliance: ComplianceView[] = items.rows.map((item) => ({
    id: item.id,
    itemType: item.item_type,
    identifier: item.identifier,
    issuer: item.issuer,
    expiresOn: item.expires_on,
    verifiedAt: item.verified_at ? new Date(item.verified_at) : null,
    verifiedByName: item.verified_by_name,
    state: complianceState({ expiresOn: item.expires_on, verified: item.verified_at !== null }, row.today),
  }));
  const primary = contacts.rows.find((contact) => contact.is_primary);

  return {
    id: row.id,
    reference: row.reference,
    name: row.name,
    trades: row.trades,
    status: row.status,
    phone: row.phone ?? primary?.phone ?? null,
    email: row.email ?? primary?.email ?? null,
    emergencyService: row.emergency_service,
    expired: compliance.filter((item) => item.state === "expired").length,
    expiring: compliance.filter((item) => item.state === "expiring").length,
    rowVersion: Number(row.row_version),
    ownPhone: row.phone,
    ownEmail: row.email,
    website: row.website,
    addressLine1: row.address_line1,
    city: row.city,
    region: row.region,
    postalCode: row.postal_code,
    notes: row.notes,
    contacts: contacts.rows.map((contact) => ({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      phone: contact.phone,
      email: contact.email,
      isPrimary: contact.is_primary,
    })),
    compliance,
    canManage: canManageContractors(context),
  };
}

// ---------------------------------------------------------------------------
// Create and edit
// ---------------------------------------------------------------------------

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : null));

const optionalPhone = z
  .string()
  .trim()
  .max(40)
  .optional()
  .refine((value) => validPhone(value), { message: "phone" })
  .transform((value) => phoneDigits(value) || null);

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(320)
  .optional()
  .transform((value) => (value ? value : null))
  .refine((value) => value === null || z.email().safeParse(value).success);

export const contractorInput = z.object({
  name: z.string().trim().min(1).max(200),
  trades: z.array(z.enum(CONTRACTOR_TRADES)).max(CONTRACTOR_TRADES.length).default([]),
  status: z.enum(CONTRACTOR_STATUSES).default("active"),
  phone: optionalPhone,
  email: optionalEmail,
  website: optionalText(300),
  addressLine1: optionalText(200),
  city: optionalText(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  emergencyService: z.boolean().default(false),
  notes: optionalText(4000),
});
export type ContractorInput = z.input<typeof contractorInput>;

const CONTRACTOR_MESSAGES: Record<string, string> = {
  name: "Enter a company name.",
  email: "Enter a valid email address.",
  phone: "Enter a 10-digit phone number.",
  trades: "Select valid trades.",
  status: "Select a status.",
};

function parseContractor(raw: unknown) {
  const parsed = contractorInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(CONTRACTOR_MESSAGES[field] ?? "Check the details and try again.", { field });
  }
  return parsed.data;
}

/** Lower case letters and digits only, without common company suffixes. */
export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(llc|inc|incorporated|co|company|corp|corporation|ltd|limited|the)\b/g, " ")
    .replace(/\s+/g, "");
}

const digits = (value: string | null) => (value ? value.replace(/\D/g, "").slice(-10) : "");

/** An existing contractor that looks like the same company: same name, phone or email. */
async function findDuplicate(
  tx: Transaction,
  input: { name: string; phone: string | null; email: string | null },
  exceptId?: string,
): Promise<{ id: string; name: string; reference: string } | null> {
  const result = await tx.execute<{ id: string; name: string; reference: string; phone: string | null; email: string | null }>(sql`
    select c.id, c.name, c.reference, c.phone, c.email from contractors.contractors c
    ${exceptId ? sql`where c.id <> ${exceptId}::uuid` : sql``}`);
  const name = normalizeCompanyName(input.name);
  const phone = digits(input.phone);
  return (
    result.rows.find(
      (row) =>
        (name.length > 0 && normalizeCompanyName(row.name) === name) ||
        (phone.length >= 7 && digits(row.phone) === phone) ||
        (input.email !== null && row.email === input.email),
    ) ?? null
  );
}

export class DuplicateContractorError extends AppError {
  constructor(readonly duplicate: { id: string; name: string; reference: string }) {
    super("conflict", `Possible duplicate of ${duplicate.name}.`, { duplicateId: duplicate.id });
  }
}

export async function createContractor(
  tx: Transaction,
  context: AccessContext,
  raw: unknown,
  options: { allowDuplicate?: boolean } = {},
): Promise<{ id: string; reference: string }> {
  requireManage(context);
  const input = parseContractor(raw);
  const duplicate = await findDuplicate(tx, input);
  if (duplicate && !options.allowDuplicate) throw new DuplicateContractorError(duplicate);

  const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'CTR') as reference`);
  const reference = ref.rows[0]?.reference;
  if (!reference) throw new Error("Could not allocate a contractor reference");
  const [created] = await tx
    .insert(contractors)
    .values({ organizationId: context.organization.id, reference, ...input, createdBy: context.userId, updatedBy: context.userId })
    .returning({ id: contractors.id });
  if (!created) throw new Error("Contractor insert returned no row");
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.created",
    resourceType: "contractor",
    resourceId: created.id,
    outcome: "success",
    details: { reference, ...(duplicate ? { possibleDuplicateOf: duplicate.id } : {}) },
  });
  return { id: created.id, reference };
}

const AUDITED_FIELDS = ["name", "trades", "status", "phone", "email", "website", "addressLine1", "city", "region", "postalCode", "emergencyService", "notes"] as const;

export async function updateContractor(tx: Transaction, context: AccessContext, contractorId: string, raw: unknown, rowVersion: number): Promise<void> {
  requireManage(context);
  if (!z.uuid().safeParse(contractorId).success) throw notFoundError();
  const input = parseContractor(raw);
  const [current] = await tx.select().from(contractors).where(sql`${contractors.id} = ${contractorId}::uuid`).for("update");
  if (!current) throw notFoundError();
  if (current.rowVersion !== rowVersion) throw new AppError("version_conflict", "This contractor changed. Refresh the page.");

  const changed = AUDITED_FIELDS.filter((field) => JSON.stringify(current[field] ?? null) !== JSON.stringify(input[field] ?? null));
  if (changed.length === 0) return;
  await tx
    .update(contractors)
    .set({ ...input, updatedBy: context.userId })
    .where(sql`${contractors.id} = ${contractorId}::uuid`);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: changed.includes("status") ? "contractor.status_changed" : "contractor.updated",
    resourceType: "contractor",
    resourceId: contractorId,
    outcome: "success",
    // Field names only; notes and contact details stay out of the audit log.
    details: { changed, ...(changed.includes("status") ? { from: current.status, to: input.status } : {}) },
  });
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

const contactInput = z.object({
  contractorId: z.uuid(),
  name: z.string().trim().min(1).max(200),
  role: z.enum(CONTACT_ROLES),
  phone: optionalPhone,
  email: optionalEmail,
  isPrimary: z.boolean().default(false),
});

async function requireContractor(tx: Transaction, contractorId: string): Promise<void> {
  const found = await tx.execute(sql`select 1 from contractors.contractors c where c.id = ${contractorId}::uuid`);
  if (found.rows.length === 0) throw notFoundError();
}

export async function addContact(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  requireManage(context);
  const parsed = contactInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(
      field === "email" ? "Enter a valid email address." : field === "phone" ? "Enter a 10-digit phone number." : field === "role" ? "Select a role." : "Enter a name.",
      { field },
    );
  }
  const input = parsed.data;
  await requireContractor(tx, input.contractorId);
  if (input.isPrimary) {
    await tx.execute(sql`update contractors.contacts set is_primary = false, updated_by = ${context.userId}::uuid
      where contractor_id = ${input.contractorId}::uuid and is_primary`);
  }
  const [created] = await tx
    .insert(contractorContacts)
    .values({ organizationId: context.organization.id, ...input, createdBy: context.userId, updatedBy: context.userId })
    .returning({ id: contractorContacts.id });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.contact_added",
    resourceType: "contractor",
    resourceId: input.contractorId,
    outcome: "success",
    details: { contactId: created!.id, role: input.role },
  });
  return { id: created!.id };
}

const contactUpdate = contactInput.omit({ contractorId: true }).extend({ contactId: z.uuid() });

/** Changes a contact's name, role, phone, email or primary flag. */
/** Returns the contractor's id. */
export async function updateContact(tx: Transaction, context: AccessContext, raw: unknown): Promise<string> {
  requireManage(context);
  const parsed = contactUpdate.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "contactId") throw notFoundError();
    throw validationFailed(
      field === "email" ? "Enter a valid email address." : field === "phone" ? "Enter a 10-digit phone number." : field === "role" ? "Select a role." : "Enter a name.",
      { field },
    );
  }
  const { contactId, ...input } = parsed.data;
  const found = await tx.execute<{ contractor_id: string; name: string; role: string; phone: string | null; email: string | null; is_primary: boolean }>(sql`
    select contractor_id, name, role, phone, email, is_primary from contractors.contacts where id = ${contactId}::uuid and active for update`);
  const current = found.rows[0];
  if (!current) throw notFoundError();
  const next = { name: input.name, role: input.role, phone: input.phone ?? null, email: input.email ?? null, is_primary: input.isPrimary };
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((field) => (current[field] ?? null) !== (next[field] ?? null));
  if (changed.length === 0) return current.contractor_id;
  if (input.isPrimary && !current.is_primary) {
    await tx.execute(sql`update contractors.contacts set is_primary = false, updated_by = ${context.userId}::uuid
      where contractor_id = ${current.contractor_id}::uuid and is_primary`);
  }
  await tx
    .update(contractorContacts)
    .set({ name: input.name, role: input.role, phone: input.phone, email: input.email, isPrimary: input.isPrimary, updatedBy: context.userId })
    .where(sql`${contractorContacts.id} = ${contactId}::uuid`);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.contact_updated",
    resourceType: "contractor",
    resourceId: current.contractor_id,
    outcome: "success",
    // Field names only; contact details stay out of the audit log.
    details: { contactId, changed: changed.map((field) => (field === "is_primary" ? "isPrimary" : field)) },
  });
  return current.contractor_id;
}

/** Contacts are retired, not deleted, so earlier records keep their names. */
export async function retireContact(tx: Transaction, context: AccessContext, contactId: string): Promise<void> {
  requireManage(context);
  if (!z.uuid().safeParse(contactId).success) throw notFoundError();
  const result = await tx.execute<{ contractor_id: string }>(sql`
    update contractors.contacts set active = false, is_primary = false, updated_by = ${context.userId}::uuid
    where id = ${contactId}::uuid and active returning contractor_id`);
  const row = result.rows[0];
  if (!row) throw notFoundError();
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.contact_removed",
    resourceType: "contractor",
    resourceId: row.contractor_id,
    outcome: "success",
    details: { contactId },
  });
}

// ---------------------------------------------------------------------------
// Compliance
// ---------------------------------------------------------------------------

const isoDate = z.iso.date();

const complianceInput = z
  .object({
    contractorId: z.uuid(),
    itemType: z.enum(COMPLIANCE_TYPES),
    identifier: optionalText(100),
    issuer: optionalText(200),
    expiresOn: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value : null))
      .refine((value) => value === null || isoDate.safeParse(value).success),
    verified: z.boolean().default(false),
  })
  // Tax identifiers are never stored.
  .transform((value) => (value.itemType === "w9" ? { ...value, identifier: null } : value));

export async function addComplianceItem(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  requireManage(context);
  const parsed = complianceInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    throw validationFailed(field === "expiresOn" ? "Enter a valid expiry date." : field === "itemType" ? "Select a type." : "Check the details and try again.", {
      field,
    });
  }
  const { verified, ...input } = parsed.data;
  await requireContractor(tx, input.contractorId);
  const [created] = await tx
    .insert(complianceItems)
    .values({
      organizationId: context.organization.id,
      ...input,
      verifiedAt: verified ? new Date() : null,
      verifiedBy: verified ? context.userId : null,
      createdBy: context.userId,
      updatedBy: context.userId,
    })
    .returning({ id: complianceItems.id });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.compliance_added",
    resourceType: "contractor",
    resourceId: input.contractorId,
    outcome: "success",
    details: { itemId: created!.id, type: input.itemType, expiresOn: input.expiresOn, verified },
  });
  return { id: created!.id };
}

export async function verifyComplianceItem(tx: Transaction, context: AccessContext, itemId: string): Promise<void> {
  requireManage(context);
  if (!z.uuid().safeParse(itemId).success) throw notFoundError();
  const result = await tx.execute<{ contractor_id: string }>(sql`
    update contractors.compliance_items set verified_at = now(), verified_by = ${context.userId}::uuid, updated_by = ${context.userId}::uuid
    where id = ${itemId}::uuid and active and verified_at is null returning contractor_id`);
  const row = result.rows[0];
  if (!row) throw notFoundError();
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.compliance_verified",
    resourceType: "contractor",
    resourceId: row.contractor_id,
    outcome: "success",
    details: { itemId },
  });
}

export async function retireComplianceItem(tx: Transaction, context: AccessContext, itemId: string): Promise<void> {
  requireManage(context);
  if (!z.uuid().safeParse(itemId).success) throw notFoundError();
  const result = await tx.execute<{ contractor_id: string }>(sql`
    update contractors.compliance_items set active = false, updated_by = ${context.userId}::uuid
    where id = ${itemId}::uuid and active returning contractor_id`);
  const row = result.rows[0];
  if (!row) throw notFoundError();
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contractor.compliance_removed",
    resourceType: "contractor",
    resourceId: row.contractor_id,
    outcome: "success",
    details: { itemId },
  });
}
