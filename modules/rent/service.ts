import { sql, type SQL } from "drizzle-orm";
import type { PermissionCode } from "@/server/authz/catalog";
import { propertyFilter, type AccessContext } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { forbidden, validationFailed } from "@/server/http/errors";
import { centsToDecimal, decimalToCents } from "@/modules/finance/money";
import { normalizeAddress, readApartmentsExport, type RentLine } from "@/modules/rent/apartments-csv";

/** Statuses that count toward a balance; anything else (failed, pending, cancelled) does not. */
const COUNTED_CHARGES = ["posted", "completed", "paid"];
const COUNTED_PAYMENTS = ["completed"];

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const textArray = (values: readonly string[]) => `{${values.join(",")}}`;

/** Staff grants only: owners and tenants don't see the rent ledger here. */
function staffScope(context: AccessContext, permission: PermissionCode, column: SQL): SQL | null {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, permission);
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return null;
  return sql`${column} = any(${uuidArray(filter.propertyIds)}::uuid[])`;
}

export function canViewRent(context: AccessContext): boolean {
  return staffScope(context, "rent.view", sql`true`) !== null;
}

export function canImportRent(context: AccessContext): boolean {
  return staffScope(context, "rent.import", sql`true`) !== null;
}

export type RentOutcome = "new" | "updated" | "duplicate" | "unmatched" | "invalid";

export interface RentPreviewRow {
  line: number;
  outcome: RentOutcome;
  initiatedOn: string | null;
  place: string;
  entryType: string;
  memo: string | null;
  status: string;
  charge: number;
  payment: number;
}

export interface RentPreview {
  rows: RentPreviewRow[];
  counts: Record<RentOutcome, number>;
}

interface Matched {
  line: RentLine;
  propertyId: string;
  unitId: string | null;
  place: string;
  existing: { id: string; status: string; completedOn: string | null } | null;
}

/**
 * True when a later export moved a line on (pending to completed, completed
 * to returned). An older export, without the completion date the stored line
 * already has, never moves it back.
 */
function moved(known: { status: string; completedOn: string | null }, line: RentLine): boolean {
  if (known.status === line.status && known.completedOn === line.completedOn) return false;
  return !(known.completedOn && !line.completedOn);
}

/** Works out what an import would do with each line, without writing anything. */
async function plan(tx: Transaction, context: AccessContext, text: string) {
  const scope = staffScope(context, "rent.import", sql`p.id`);
  if (!scope) throw forbidden("You can't import rent.");
  const read = readApartmentsExport(text);
  if (!read.ok) throw validationFailed(read.error, { field: "file" });

  const places = await tx.execute<{ property_id: string; name: string; address_line1: string; city: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name, p.address_line1, p.city, u.id as unit_id, u.unit_number
    from portfolio.properties p
    left join portfolio.units u on u.property_id = p.id and u.archived_at is null
    where p.archived_at is null and ${scope}`);
  const properties = new Map<string, { id: string; name: string; address: string; name_key: string; city: string; units: Map<string, { id: string; number: string }> }>();
  for (const row of places.rows) {
    const entry = properties.get(row.property_id) ?? {
      id: row.property_id,
      name: row.name,
      address: normalizeAddress(row.address_line1),
      name_key: normalizeAddress(row.name),
      city: row.city.trim().toLowerCase(),
      units: new Map(),
    };
    if (row.unit_id && row.unit_number) entry.units.set(row.unit_number.trim().toLowerCase(), { id: row.unit_id, number: row.unit_number });
    properties.set(row.property_id, entry);
  }

  function matchProperty(propertyText: string) {
    const [street = "", city = ""] = propertyText.split(",").map((part) => part.trim());
    const key = normalizeAddress(street);
    let found = [...properties.values()].filter((property) => property.address === key);
    if (found.length === 0) found = [...properties.values()].filter((property) => property.name_key === normalizeAddress(propertyText) || property.name_key === key);
    if (found.length > 1 && city) found = found.filter((property) => property.city === city.toLowerCase());
    return found.length === 1 ? found[0]! : null;
  }

  const keys = read.lines.map((line) => line.dedupeKey);
  const existingRows = keys.length
    ? await tx.execute<{ id: string; dedupe_key: string; status: string; completed_on: string | null }>(sql`
        select id, dedupe_key, status, completed_on::text as completed_on from finance.rent_entries
        where organization_id = ${context.organization.id}::uuid and source = 'apartments_com' and dedupe_key in (${sql.join(keys.map((key) => sql`${key}`), sql`, `)})`)
    : { rows: [] };
  const existing = new Map(existingRows.rows.map((row) => [row.dedupe_key, { id: row.id, status: row.status, completedOn: row.completed_on }]));

  const matched: Matched[] = [];
  const rows: RentPreviewRow[] = [];
  const counts: Record<RentOutcome, number> = { new: 0, updated: 0, duplicate: 0, unmatched: 0, invalid: read.invalid.length };
  for (const line of read.lines) {
    const property = matchProperty(line.propertyText);
    const unit = property && line.unitText ? property.units.get(line.unitText.toLowerCase()) : null;
    const known = existing.get(line.dedupeKey) ?? null;
    let outcome: RentOutcome;
    if (!property || (line.unitText && !unit)) outcome = "unmatched";
    else if (!known) outcome = "new";
    else if (moved(known, line)) outcome = "updated";
    else outcome = "duplicate";
    counts[outcome]++;
    const unitLabel = unit ? `Unit ${unit.number}` : line.unitText ? `Unit ${line.unitText}` : null;
    const place = [property ? property.name : line.propertyText.split(",")[0], unitLabel].filter(Boolean).join(", ");
    rows.push({ line: line.line, outcome, initiatedOn: line.initiatedOn, place, entryType: line.entryType, memo: line.memo, status: line.status, charge: line.charge, payment: line.payment });
    if (property && (outcome === "new" || outcome === "updated")) matched.push({ line, propertyId: property.id, unitId: unit?.id ?? null, place, existing: known });
  }
  for (const bad of read.invalid) {
    rows.push({ line: bad.line, outcome: "invalid", initiatedOn: null, place: "", entryType: bad.reason, memo: null, status: "", charge: 0, payment: 0 });
  }
  rows.sort((a, b) => a.line - b.line);
  return { preview: { rows, counts } satisfies RentPreview, matched };
}

/** What an import of this file would add, update and skip. */
export async function previewRentImport(tx: Transaction, context: AccessContext, text: string): Promise<RentPreview> {
  return (await plan(tx, context, text)).preview;
}

export interface RentImportResult {
  added: number;
  updated: number;
  skipped: number;
}

/** Adds new lines and moves changed statuses. Lines already imported are skipped. */
export async function importRent(tx: Transaction, context: AccessContext, text: string, fileName: string | null): Promise<RentImportResult> {
  const { preview, matched } = await plan(tx, context, text);
  let added = 0;
  let updated = 0;
  for (const { line, propertyId, unitId, existing } of matched) {
    if (existing) {
      await tx.execute(sql`
        update finance.rent_entries set status = ${line.status}, completed_on = ${line.completedOn}::date, updated_at = now()
        where id = ${existing.id}::uuid`);
      updated++;
      continue;
    }
    const inserted = await tx.execute(sql`
      insert into finance.rent_entries (organization_id, property_id, unit_id, source, entry_type, memo, status, initiated_on, completed_on,
        charge, payment, party_name, transaction_id, reference_id, dedupe_key, created_by)
      values (${context.organization.id}::uuid, ${propertyId}::uuid, ${unitId}::uuid, 'apartments_com', ${line.entryType}, ${line.memo}, ${line.status},
        ${line.initiatedOn}::date, ${line.completedOn}::date, ${centsToDecimal(line.charge)}::numeric, ${centsToDecimal(line.payment)}::numeric,
        ${line.partyName}, ${line.transactionId}, ${line.referenceId}, ${line.dedupeKey}, ${context.userId}::uuid)
      on conflict (organization_id, source, dedupe_key) do nothing`);
    added += inserted.rowCount ?? 0;
  }
  const skipped = preview.rows.length - added - updated;
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "rent.imported",
    resourceType: "rent_import",
    outcome: "success",
    details: { source: "apartments_com", fileName, added, updated, skipped, duplicates: preview.counts.duplicate, unmatched: preview.counts.unmatched, invalid: preview.counts.invalid },
  });
  return { added, updated, skipped };
}

export interface RentBalance {
  propertyId: string;
  unitId: string | null;
  place: string;
  tenant: string | null;
  charges: number;
  payments: number;
  balance: number;
  lastPaymentOn: string | null;
}

export interface RentEntryView {
  id: string;
  initiatedOn: string;
  place: string;
  entryType: string;
  memo: string | null;
  status: string;
  charge: number;
  payment: number;
  partyName: string | null;
}

/** Balance per unit and the ledger, limited to the properties the person may see. */
export async function rentOverview(tx: Transaction, context: AccessContext, unitId: string | null): Promise<{ balances: RentBalance[]; entries: RentEntryView[] }> {
  const scope = staffScope(context, "rent.view", sql`e.property_id`);
  if (!scope) throw forbidden("You can't see rent.");
  const balances = await tx.execute<{
    property_id: string;
    unit_id: string | null;
    property_name: string;
    unit_number: string | null;
    tenant: string | null;
    charges: string;
    payments: string;
    last_payment_on: string | null;
  }>(sql`
    select e.property_id, e.unit_id, p.name as property_name, u.unit_number,
      (array_agg(e.party_name order by e.initiated_on desc) filter (where e.payment > 0 and e.party_name is not null and e.status = any(${textArray(COUNTED_PAYMENTS)}::text[])))[1] as tenant,
      coalesce(sum(e.charge) filter (where e.status = any(${textArray(COUNTED_CHARGES)}::text[])), 0)::text as charges,
      coalesce(sum(e.payment) filter (where e.status = any(${textArray(COUNTED_PAYMENTS)}::text[])), 0)::text as payments,
      max(e.initiated_on) filter (where e.payment > 0 and e.status = any(${textArray(COUNTED_PAYMENTS)}::text[]))::text as last_payment_on
    from finance.rent_entries e
    join portfolio.properties p on p.id = e.property_id
    left join portfolio.units u on u.id = e.unit_id
    where ${scope}
    group by e.property_id, e.unit_id, p.name, u.unit_number
    order by p.name, u.unit_number nulls first`);

  const unitClause = unitId ? sql`and e.unit_id = ${unitId}::uuid` : sql``;
  const entries = await tx.execute<{
    id: string;
    initiated_on: string;
    property_name: string;
    unit_number: string | null;
    entry_type: string;
    memo: string | null;
    status: string;
    charge: string;
    payment: string;
    party_name: string | null;
  }>(sql`
    select e.id, e.initiated_on::text as initiated_on, p.name as property_name, u.unit_number, e.entry_type, e.memo, e.status,
      e.charge::text as charge, e.payment::text as payment, e.party_name
    from finance.rent_entries e
    join portfolio.properties p on p.id = e.property_id
    left join portfolio.units u on u.id = e.unit_id
    where ${scope} ${unitClause}
    order by e.initiated_on desc, e.payment desc, e.created_at desc
    limit 500`);

  const place = (propertyName: string, unitNumber: string | null) => [propertyName, unitNumber ? `Unit ${unitNumber}` : null].filter(Boolean).join(", ");
  return {
    balances: balances.rows.map((row) => {
      const charges = decimalToCents(row.charges);
      const payments = decimalToCents(row.payments);
      return {
        propertyId: row.property_id,
        unitId: row.unit_id,
        place: place(row.property_name, row.unit_number),
        tenant: row.tenant,
        charges,
        payments,
        balance: charges - payments,
        lastPaymentOn: row.last_payment_on,
      };
    }),
    entries: entries.rows.map((row) => ({
      id: row.id,
      initiatedOn: row.initiated_on,
      place: place(row.property_name, row.unit_number),
      entryType: row.entry_type,
      memo: row.memo,
      status: row.status,
      charge: decimalToCents(row.charge),
      payment: decimalToCents(row.payment),
      partyName: row.party_name,
    })),
  };
}
