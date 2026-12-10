import { sql } from "drizzle-orm";
import { z } from "zod";
import { accessBasis, holdsAsStaff, ORGANIZATION_TARGET, type AccessContext } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { forbidden, validationFailed } from "@/server/http/errors";
import { headerKey, readTable } from "@/server/files/table";
import { phoneDigits, validPhone } from "@/server/format/phone";
import { parties } from "@/modules/identity/schema";
import { addContact, createContractor, normalizeCompanyName } from "@/modules/contractors/service";
import { guessTrades } from "@/modules/contractors/trades";

/**
 * Contacts from a Google Contacts export (Google CSV), Administrators only
 * (organization.import). The person picks which rows to bring in and whether
 * each is a contractor (company directory, with the person as its contact) or
 * a person (an owner or tenant record). Rows already in Dwellorz are marked
 * and skipped.
 */

export type ContactKind = "contractor" | "person";
export type ContactOutcome = "new" | "add_contact" | "exists";

export interface ContactLine {
  line: number;
  personName: string | null;
  organization: string | null;
  nickname: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  addressLine1: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  notes: string | null;
}

export interface ContactPreviewRow {
  line: number;
  name: string;
  detail: string | null;
  phone: string | null;
  email: string | null;
  suggested: ContactKind;
  contractor: ContactOutcome;
  person: ContactOutcome;
}

const ROW_LIMIT = 2000;

/** Google exports several values in one cell as "a ::: b"; the first is kept. */
function first(value: string): string {
  return (value.split(" ::: ")[0] ?? "").trim();
}

function columnFinder(header: string[]) {
  const keys = header.map(headerKey);
  return (...names: string[]) => {
    for (const name of names) {
      const index = keys.indexOf(headerKey(name));
      if (index >= 0) return index;
    }
    return -1;
  };
}

const validEmail = (value: string) => z.email().safeParse(value).success;

/** Reads a Google Contacts CSV (or a simple Name/Company/Phone/Email sheet). */
export function parseContacts(bytes: Uint8Array): { ok: true; lines: ContactLine[] } | { ok: false; error: string } {
  const table = readTable(bytes);
  if (!table.ok) return table;
  const [header, ...rows] = table.rows;
  if (!header) return { ok: false, error: "No contacts found." };
  const find = columnFinder(header);
  const col = {
    first: find("First Name", "Given Name"),
    middle: find("Middle Name", "Additional Name"),
    last: find("Last Name", "Family Name"),
    name: find("Name", "Full Name", "Display Name"),
    nickname: find("Nickname"),
    organization: find("Organization Name", "Organization 1 - Name", "Company", "Business"),
    notes: find("Notes"),
    email: find("E-mail 1 - Value", "Email 1 - Value", "E-mail Address", "Email Address", "Email"),
    phone: find("Phone 1 - Value", "Mobile Phone", "Business Phone", "Primary Phone", "Phone"),
    street: find("Address 1 - Street", "Business Street", "Street"),
    extended: find("Address 1 - Extended Address"),
    city: find("Address 1 - City", "Business City", "City"),
    region: find("Address 1 - Region", "Business State", "State"),
    postal: find("Address 1 - Postal Code", "Business Postal Code", "Zip", "Postal Code"),
    website: find("Website 1 - Value", "Web Page", "Website"),
  };
  if (col.first < 0 && col.name < 0 && col.organization < 0) return { ok: false, error: "No Name column found." };

  const lines: ContactLine[] = [];
  rows.forEach((row, index) => {
    const get = (column: number, max: number) => (column < 0 ? "" : first(row[column] ?? "").replace(/\s+/g, " ").slice(0, max));
    const personName = [get(col.first, 100), get(col.middle, 100), get(col.last, 100)].filter(Boolean).join(" ") || get(col.name, 200);
    const organization = get(col.organization, 200);
    const nickname = get(col.nickname, 100);
    if (!personName && !organization && !nickname) return;
    const phoneText = get(col.phone, 40);
    const email = get(col.email, 320).toLowerCase();
    const street = [get(col.street, 150), get(col.extended, 50)].filter(Boolean).join(", ");
    const notesText = col.notes < 0 ? "" : (row[col.notes] ?? "").trim();
    const notes = [notesText, phoneText && !validPhone(phoneText) ? `Phone: ${phoneText}` : ""].filter(Boolean).join("\n").slice(0, 4000);
    lines.push({
      line: index + 2,
      personName: personName || null,
      organization: organization || null,
      nickname: nickname || null,
      phone: validPhone(phoneText) ? phoneDigits(phoneText) || null : null,
      email: email && validEmail(email) ? email : null,
      website: get(col.website, 300) || null,
      addressLine1: street.slice(0, 200) || null,
      city: get(col.city, 100) || null,
      region: get(col.region, 100) || null,
      postalCode: get(col.postal, 20) || null,
      notes: notes || null,
    });
  });
  if (lines.length === 0) return { ok: false, error: "No contacts found." };
  if (lines.length > ROW_LIMIT) return { ok: false, error: `Import ${ROW_LIMIT} contacts or fewer at a time.` };
  return { ok: true, lines };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const personKey = (name: string | null) => (name ?? "").toLowerCase().replace(/[^a-z]+/g, "");

interface Directory {
  contractors: { id: string; name: string; phone: string | null; email: string | null; contacts: { name: string; phone: string | null; email: string | null }[] }[];
  parties: { name: string; phone: string | null; email: string | null }[];
}

async function directory(tx: Transaction): Promise<Directory> {
  const contractorRows = await tx.execute<{ id: string; name: string; phone: string | null; email: string | null }>(sql`
    select c.id, c.name, c.phone, c.email from contractors.contractors c order by c.name`);
  const contactRows = await tx.execute<{ contractor_id: string; name: string; phone: string | null; email: string | null }>(sql`
    select k.contractor_id, k.name, k.phone, k.email from contractors.contacts k where k.active`);
  const partyRows = await tx.execute<{ display_name: string; phone: string | null; email: string | null }>(sql`
    select p.display_name, p.phone, p.email from identity.parties p where p.archived_at is null`);
  return {
    contractors: contractorRows.rows.map((c) => ({ ...c, contacts: contactRows.rows.filter((k) => k.contractor_id === c.id) })),
    parties: partyRows.rows.map((p) => ({ name: p.display_name, phone: p.phone, email: p.email })),
  };
}

const samePhone = (a: string | null, b: string | null) => Boolean(a && b && phoneDigits(a).length >= 7 && phoneDigits(a) === phoneDigits(b));
const sameEmail = (a: string | null, b: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

function companyName(line: ContactLine): string {
  return line.organization ?? line.personName ?? line.nickname ?? "";
}

/** The person to add as the company's contact: someone named apart from the company ("Acme" at "Acme Plumbing" is the company). */
function contactPerson(line: ContactLine): string | null {
  if (!line.organization || !line.personName) return null;
  const person = personKey(line.personName);
  const company = personKey(line.organization);
  return person && !company.includes(person) && !person.includes(company) ? line.personName : null;
}

function findCompany(line: ContactLine, data: Directory) {
  const name = normalizeCompanyName(companyName(line));
  return (
    data.contractors.find((c) => name.length > 0 && normalizeCompanyName(c.name) === name) ??
    (line.organization
      ? null
      : data.contractors.find((c) => samePhone(c.phone, line.phone) || sameEmail(c.email, line.email) || c.contacts.some((k) => samePhone(k.phone, line.phone) || sameEmail(k.email, line.email)))) ??
    null
  );
}

function contractorOutcome(line: ContactLine, data: Directory): ContactOutcome {
  const company = findCompany(line, data);
  if (!company) return "new";
  const person = contactPerson(line);
  if (!person) return "exists";
  const known = company.contacts.some((k) => personKey(k.name) === personKey(person) || samePhone(k.phone, line.phone) || sameEmail(k.email, line.email));
  return known ? "exists" : "add_contact";
}

function personOutcome(line: ContactLine, data: Directory): ContactOutcome {
  const name = personKey(line.personName ?? line.organization ?? line.nickname);
  const known = data.parties.some((p) => (name.length > 0 && personKey(p.name) === name) || samePhone(p.phone, line.phone) || sameEmail(p.email, line.email));
  return known ? "exists" : "new";
}

// ---------------------------------------------------------------------------
// Preview and import
// ---------------------------------------------------------------------------

export function canImportContacts(context: AccessContext): boolean {
  return accessBasis(context, "organization.import", ORGANIZATION_TARGET) === "staff" && holdsAsStaff(context, "contractor.manage");
}

function requireImport(context: AccessContext): void {
  if (!canImportContacts(context)) throw forbidden("You can't import contacts.");
}

function parseOrFail(bytes: Uint8Array) {
  const parsed = parseContacts(bytes);
  if (!parsed.ok) throw validationFailed(parsed.error, { field: "file" });
  return parsed.lines;
}

export async function previewContactImport(tx: Transaction, context: AccessContext, bytes: Uint8Array): Promise<{ rows: ContactPreviewRow[]; canAddPeople: boolean }> {
  requireImport(context);
  const lines = parseOrFail(bytes);
  const data = await directory(tx);
  const rows = lines.map((line): ContactPreviewRow => {
    const name = companyName(line);
    const detail = [contactPerson(line), line.nickname && line.nickname !== name ? line.nickname : null].filter(Boolean).join(" · ") || null;
    return {
      line: line.line,
      name,
      detail,
      phone: line.phone,
      email: line.email,
      suggested: line.organization ? "contractor" : "person",
      contractor: contractorOutcome(line, data),
      person: personOutcome(line, data),
    };
  });
  return { rows, canAddPeople: accessBasis(context, "party.manage", ORGANIZATION_TARGET) === "staff" };
}

export interface ContactImportResult {
  contractors: number;
  contacts: number;
  people: number;
  skipped: number;
}

/** Adds the picked rows. Each row is checked again, so a row added twice is skipped the second time. */
export async function importContacts(
  tx: Transaction,
  context: AccessContext,
  bytes: Uint8Array,
  picks: Map<number, ContactKind>,
  fileName: string | null,
): Promise<ContactImportResult> {
  requireImport(context);
  const lines = parseOrFail(bytes);
  const canAddPeople = accessBasis(context, "party.manage", ORGANIZATION_TARGET) === "staff";
  const result: ContactImportResult = { contractors: 0, contacts: 0, people: 0, skipped: 0 };
  for (const line of lines) {
    const kind = picks.get(line.line);
    if (!kind) continue;
    const data = await directory(tx);
    if (kind === "contractor") {
      const outcome = contractorOutcome(line, data);
      const person = contactPerson(line);
      if (outcome === "exists") {
        result.skipped++;
        continue;
      }
      let contractorId: string;
      if (outcome === "add_contact") contractorId = findCompany(line, data)!.id;
      else {
        const name = companyName(line).slice(0, 200);
        const created = await createContractor(
          tx,
          context,
          {
            name,
            trades: guessTrades(name),
            phone: line.phone ?? undefined,
            email: line.email ?? undefined,
            website: line.website ?? undefined,
            addressLine1: line.addressLine1 ?? undefined,
            city: line.city ?? undefined,
            region: line.region ?? undefined,
            postalCode: line.postalCode ?? undefined,
            notes: line.notes ?? undefined,
          },
          { allowDuplicate: true },
        );
        contractorId = created.id;
        result.contractors++;
      }
      if (person) {
        await addContact(tx, context, {
          contractorId,
          name: person,
          role: "other",
          phone: line.phone ?? undefined,
          email: line.email ?? undefined,
          isPrimary: outcome === "new",
        });
        result.contacts++;
      }
    } else {
      if (!canAddPeople || personOutcome(line, data) === "exists") {
        result.skipped++;
        continue;
      }
      const [party] = await tx
        .insert(parties)
        .values({
          organizationId: context.organization.id,
          partyType: line.personName ? "person" : "company",
          displayName: (line.personName ?? line.organization ?? line.nickname ?? "").slice(0, 200),
          email: line.email,
          phone: line.phone,
          createdBy: context.userId,
          updatedBy: context.userId,
        })
        .returning({ id: parties.id });
      if (!party) throw new Error("Party insert returned no row.");
      await recordAudit(tx, {
        organizationId: context.organization.id,
        actorUserId: context.userId,
        action: "party.created",
        resourceType: "party",
        resourceId: party.id,
        outcome: "success",
        details: { imported: true },
      });
      result.people++;
    }
  }
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "contact.imported",
    resourceType: "organization",
    resourceId: context.organization.id,
    outcome: "success",
    details: { ...result, fileName },
  });
  return result;
}
