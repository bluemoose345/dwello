import { sql } from "drizzle-orm";
import { accessBasis, ORGANIZATION_TARGET, type AccessContext } from "@/server/authz/policy";
import { recordAudit } from "@/server/audit/record";
import type { Transaction } from "@/server/db/scope";
import { forbidden, validationFailed } from "@/server/http/errors";
import { cellCents, cellDate, headerKey, readTable } from "@/server/files/table";
import { centsToDecimal } from "@/modules/finance/money";
import { createContractor, normalizeCompanyName } from "@/modules/contractors/service";
import { guessTrades } from "@/modules/contractors/trades";
import { REQUEST_CATEGORIES, REQUEST_PRIORITIES, workOrders, type WORK_ORDER_STATUSES } from "@/modules/maintenance/schema";
import { CATEGORY_LABELS, PRIORITY_LABELS, WORK_ORDER_STATUS_LABELS } from "@/modules/maintenance/labels";
import { workOrderEvent } from "@/modules/maintenance/work-orders";

/**
 * Work orders from a spreadsheet (Administrators only, organization.import):
 * a work list with one job per row. Columns are found by their headings, so
 * "Work Item", "Contractor", "Date Started", "Date Completed", "Expected",
 * "Actual Cost" and "Status/Notes" all work, plus optional Property, Unit,
 * Category, Priority and Description. Rows already in Dwellorz (same title at
 * the same property) are skipped. Imported work is history: nobody is
 * notified and no approval is asked for.
 */

type Status = (typeof WORK_ORDER_STATUSES)[number];
type Category = (typeof REQUEST_CATEGORIES)[number];
type Priority = (typeof REQUEST_PRIORITIES)[number];

const COLUMNS = {
  title: ["workitem", "item", "title", "task", "job", "work", "workorder", "project", "name"],
  contractor: ["contractor", "vendor", "company", "contractorname", "assignedto"],
  started: ["datestarted", "started", "startdate", "start", "startedon", "begun"],
  completed: ["datecompleted", "completed", "completedon", "completeddate", "finished", "datefinished", "enddate", "datedone"],
  expected: ["expected", "expectedcost", "estimate", "estimated", "estimatedcost", "budget", "quote", "quoted"],
  actual: ["actualcost", "actual", "cost", "finalcost", "paid", "amountpaid", "totalcost"],
  status: ["statusnotes", "status"],
  notes: ["notes", "note", "comments", "comment"],
  property: ["property", "address", "propertyaddress", "building"],
  unit: ["unit", "apt", "apartment", "unitnumber"],
  category: ["category", "trade", "type"],
  priority: ["priority", "urgency"],
  description: ["description", "details", "scope", "scopeofwork"],
} as const;
type Column = keyof typeof COLUMNS;

const TITLE_MAX = 120;
const DESCRIPTION_MAX = 4000;
const ROW_LIMIT = 1000;

export interface WorkListLine {
  line: number;
  title: string;
  fullTitle: string;
  contractorText: string | null;
  startedOn: string | null;
  completedOn: string | null;
  expected: number | null;
  actual: number | null;
  statusText: string | null;
  notes: string | null;
  propertyText: string | null;
  unitText: string | null;
  categoryText: string | null;
  priorityText: string | null;
  description: string | null;
  problem: string | null;
}

export type WorkListResult = { ok: true; lines: WorkListLine[]; hasProperty: boolean } | { ok: false; error: string };

function findColumns(header: string[]): Partial<Record<Column, number>> {
  const keys = header.map(headerKey);
  const found: Partial<Record<Column, number>> = {};
  const used = new Set<number>();
  for (const column of Object.keys(COLUMNS) as Column[]) {
    for (const name of COLUMNS[column]) {
      const index = keys.findIndex((key, i) => key === name && !used.has(i));
      if (index >= 0) {
        found[column] = index;
        used.add(index);
        break;
      }
    }
  }
  return found;
}

function isTotalRow(title: string): boolean {
  return /^(sub)?totals?\b/i.test(title) || /^grand total/i.test(title);
}

/** Reads a work list. The heading row is the first of the top ten rows that names a title column. */
export function parseWorkList(bytes: Uint8Array): WorkListResult {
  const table = readTable(bytes);
  if (!table.ok) return table;
  let headerIndex = -1;
  let columns: Partial<Record<Column, number>> = {};
  for (let i = 0; i < Math.min(10, table.rows.length); i++) {
    const found = findColumns(table.rows[i]!);
    if (found.title !== undefined && Object.keys(found).length >= 2) {
      headerIndex = i;
      columns = found;
      break;
    }
  }
  if (headerIndex < 0) return { ok: false, error: "No Work Item column found." };

  const cell = (row: string[], column: Column) => {
    const index = columns[column];
    return index === undefined ? "" : (row[index] ?? "").trim();
  };
  const lines: WorkListLine[] = [];
  for (let i = headerIndex + 1; i < table.rows.length; i++) {
    const row = table.rows[i]!;
    const fullTitle = cell(row, "title").replace(/\s+/g, " ");
    if (!fullTitle || isTotalRow(fullTitle)) continue;
    if (lines.length >= ROW_LIMIT) return { ok: false, error: `Import ${ROW_LIMIT} rows or fewer at a time.` };
    const started = cellDate(cell(row, "started"));
    const completed = cellDate(cell(row, "completed"));
    const expected = cellCents(cell(row, "expected"));
    const actual = cellCents(cell(row, "actual"));
    const problem =
      started === undefined ? "Check Date Started" : completed === undefined ? "Check Date Completed" : expected === undefined ? "Check Expected" : actual === undefined ? "Check Actual Cost" : null;
    const statusText = cell(row, "status") || null;
    const notesText = columns.notes !== undefined && columns.notes !== columns.status ? cell(row, "notes") || null : null;
    lines.push({
      line: i + 1,
      title: fullTitle.length > TITLE_MAX ? `${fullTitle.slice(0, TITLE_MAX - 1).trimEnd()}…` : fullTitle,
      fullTitle,
      contractorText: cell(row, "contractor").replace(/\s+/g, " ") || null,
      startedOn: started ?? null,
      completedOn: completed ?? null,
      expected: expected ?? null,
      actual: actual ?? null,
      statusText,
      notes: notesText,
      propertyText: cell(row, "property") || null,
      unitText: cell(row, "unit") || null,
      categoryText: cell(row, "category") || null,
      priorityText: cell(row, "priority") || null,
      description: cell(row, "description") || null,
      problem,
    });
  }
  if (lines.length === 0) return { ok: false, error: "No work items found." };
  return { ok: true, lines, hasProperty: columns.property !== undefined };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const DONE = /\b(done|complete|completed|finished|paid)\b/i;
const CANCELLED = /\b(cancel+ed|cancel)\b/i;
const STATUS_ONLY = /^(done|complete|completed|finished|paid|cancel+ed)\.?$/i;

/** Done rows are closed (finished history); open rows with a contractor are assigned, or in progress once started. */
export function importedStatus(line: Pick<WorkListLine, "statusText" | "completedOn" | "startedOn">, hasContractor: boolean): Status {
  const text = line.statusText ?? "";
  if (DONE.test(text) || line.completedOn) return "closed";
  if (CANCELLED.test(text)) return "cancelled";
  if (hasContractor) return line.startedOn ? "in_progress" : "assigned";
  return "draft";
}

const CATEGORY_WORDS: [Category, RegExp][] = [
  ["roofing", /roof/i],
  ["heating_cooling", /furnace|hvac|heat|boiler|\bac\b|air condition|cooling/i],
  ["plumbing", /plumb|pipe|drain|leak|shower|toilet|sink|faucet|water heater/i],
  ["electrical", /electric|wir(e|ing)|outlet|breaker|panel/i],
  ["appliances", /appliance|fridge|refrigerator|stove|oven|washer|dryer|dishwasher/i],
  ["snow_removal", /snow/i],
  ["landscaping", /tree|yard|lawn|landscap|shrub|garden/i],
  ["pest_control", /pest|rodent|mice|roach|bed ?bug|extermin/i],
  ["fire_safety", /smoke|fire|carbon monoxide/i],
  ["cleaning", /clean|junk|trash|haul/i],
  ["flooring", /floor|carpet|tile/i],
  ["exterior", /siding|gutter|porch|step|railing|fence|foundation|repoint|masonry|brick|exterior|deck|driveway/i],
  ["doors_windows", /door|window/i],
  ["locks_keys", /\block|\bkey/i],
  ["walls_ceilings", /wall|ceiling|drywall|plaster|paint/i],
];

function matchLabel<K extends string>(text: string | null, labels: Record<K, string>): K | null {
  if (!text) return null;
  const key = headerKey(text);
  for (const [value, label] of Object.entries(labels) as [K, string][]) {
    if (headerKey(value) === key || headerKey(label) === key) return value;
  }
  return null;
}

export function importedCategory(line: Pick<WorkListLine, "categoryText" | "fullTitle">): Category {
  const named = matchLabel(line.categoryText, CATEGORY_LABELS);
  if (named) return named;
  const text = `${line.categoryText ?? ""} ${line.fullTitle}`;
  return CATEGORY_WORDS.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}

function importedPriority(line: Pick<WorkListLine, "priorityText">): Priority {
  return matchLabel(line.priorityText, PRIORITY_LABELS) ?? "normal";
}

/** "Stack?" is a maybe: not assigned unless the person picks a contractor for it. */
function contractorName(text: string): { name: string; uncertain: boolean } {
  const uncertain = /\?\s*$/.test(text);
  return { name: text.replace(/\?+\s*$/, "").trim(), uncertain };
}

const personKey = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, "");

interface Lookup {
  properties: { id: string; name: string; address: string; units: { id: string; unitNumber: string }[] }[];
  contractors: { id: string; name: string; contactNames: string[] }[];
  existingTitles: Set<string>;
}

async function lookup(tx: Transaction): Promise<Lookup> {
  const props = await tx.execute<{ id: string; name: string; address_line1: string }>(sql`
    select p.id, p.name, p.address_line1 from portfolio.properties p where p.archived_at is null order by p.name`);
  const units = await tx.execute<{ id: string; property_id: string; unit_number: string }>(sql`
    select u.id, u.property_id, u.unit_number from portfolio.units u where u.archived_at is null order by u.unit_number`);
  const contractorRows = await tx.execute<{ id: string; name: string; contacts: string[] | null }>(sql`
    select c.id, c.name, array_remove(array_agg(k.name), null) as contacts
    from contractors.contractors c left join contractors.contacts k on k.contractor_id = c.id and k.active
    where c.status <> 'do_not_use' group by c.id, c.name order by c.name`);
  const titles = await tx.execute<{ property_id: string; title: string }>(sql`
    select w.property_id, lower(btrim(w.title)) as title from maintenance.work_orders w where w.status <> 'cancelled'`);
  return {
    properties: props.rows.map((p) => ({
      id: p.id,
      name: p.name,
      address: p.address_line1,
      units: units.rows.filter((u) => u.property_id === p.id).map((u) => ({ id: u.id, unitNumber: u.unit_number })),
    })),
    contractors: contractorRows.rows.map((c) => ({ id: c.id, name: c.name, contactNames: c.contacts ?? [] })),
    existingTitles: new Set(titles.rows.map((t) => `${t.property_id}|${t.title}`)),
  };
}

function matchProperty(text: string, properties: Lookup["properties"]) {
  const key = headerKey(text);
  if (!key) return null;
  return (
    properties.find((p) => headerKey(p.name) === key || headerKey(p.address) === key) ??
    properties.find((p) => key.startsWith(headerKey(p.address)) || key.startsWith(headerKey(p.name))) ??
    null
  );
}

function matchContractor(name: string, contractors: Lookup["contractors"]) {
  const company = normalizeCompanyName(name);
  const person = personKey(name);
  return (
    contractors.find((c) => company.length > 0 && normalizeCompanyName(c.name) === company) ??
    contractors.find((c) => person.length > 0 && c.contactNames.some((contact) => personKey(contact) === person)) ??
    null
  );
}

// ---------------------------------------------------------------------------
// Preview and import
// ---------------------------------------------------------------------------

export function canImportWorkOrders(context: AccessContext): boolean {
  return accessBasis(context, "organization.import", ORGANIZATION_TARGET) === "staff" && accessBasis(context, "work_order.manage", ORGANIZATION_TARGET) === "staff";
}

export type ImportOutcome = "new" | "duplicate" | "unmatched" | "invalid";

export interface WorkOrderPreviewRow {
  line: number;
  title: string;
  place: string | null;
  contractor: string | null;
  status: Status;
  statusLabel: string;
  startedOn: string | null;
  completedOn: string | null;
  expected: number | null;
  actual: number | null;
  outcome: ImportOutcome;
  reason: string | null;
}

/** One contractor name from the file and what it becomes: an existing contractor's id, "new" or "none". */
export interface ContractorChoice {
  text: string;
  choice: string;
}

export interface WorkOrderPreview {
  rows: WorkOrderPreviewRow[];
  counts: Record<ImportOutcome, number>;
  contractors: ContractorChoice[];
  contractorOptions: { id: string; name: string }[];
  properties: { id: string; name: string }[];
  needsProperty: boolean;
}

interface Plan {
  line: WorkListLine;
  row: WorkOrderPreviewRow;
  propertyId: string | null;
  unitId: string | null;
  contractorText: string | null;
}

function plan(list: Extract<WorkListResult, { ok: true }>, data: Lookup, propertyId: string | null, choices: Map<string, string>): { plans: Plan[]; contractors: ContractorChoice[] } {
  const chosenProperty = propertyId ? (data.properties.find((p) => p.id === propertyId) ?? null) : null;
  const contractors: ContractorChoice[] = [];
  const choiceFor = new Map<string, string>();
  for (const line of list.lines) {
    if (!line.contractorText || choiceFor.has(line.contractorText)) continue;
    const given = choices.get(line.contractorText);
    const { name, uncertain } = contractorName(line.contractorText);
    const valid = given && (given === "new" || given === "none" || data.contractors.some((c) => c.id === given)) ? given : null;
    const choice = valid ?? (uncertain || !name ? "none" : (matchContractor(name, data.contractors)?.id ?? "new"));
    choiceFor.set(line.contractorText, choice);
    contractors.push({ text: line.contractorText, choice });
  }

  const seen = new Set<string>();
  const plans = list.lines.map((line): Plan => {
    const property = list.hasProperty && line.propertyText ? matchProperty(line.propertyText, data.properties) : chosenProperty;
    const unit = property && line.unitText ? (property.units.find((u) => u.unitNumber.toLowerCase() === line.unitText!.toLowerCase()) ?? null) : null;
    const choice = line.contractorText ? (choiceFor.get(line.contractorText) ?? "none") : "none";
    const contractor = choice === "none" ? null : choice === "new" ? contractorName(line.contractorText!).name : (data.contractors.find((c) => c.id === choice)?.name ?? null);
    const status = importedStatus(line, contractor !== null);
    let outcome: ImportOutcome = "new";
    let reason: string | null = null;
    if (line.problem) {
      outcome = "invalid";
      reason = line.problem;
    } else if (!property) {
      outcome = "unmatched";
      reason = list.hasProperty && line.propertyText ? "Property Not Found" : "Choose Property";
    } else if (line.unitText && !unit) {
      outcome = "unmatched";
      reason = "Unit Not Found";
    } else {
      const key = `${property.id}|${line.title.toLowerCase()}`;
      if (data.existingTitles.has(key) || seen.has(key)) outcome = "duplicate";
      seen.add(key);
    }
    return {
      line,
      propertyId: property?.id ?? null,
      unitId: unit?.id ?? null,
      contractorText: choice === "none" ? null : line.contractorText,
      row: {
        line: line.line,
        title: line.title,
        place: property ? [property.name, unit?.unitNumber].filter(Boolean).join(" · ") : (line.propertyText ?? null),
        contractor,
        status,
        statusLabel: WORK_ORDER_STATUS_LABELS[status],
        startedOn: line.startedOn,
        completedOn: line.completedOn,
        expected: line.expected,
        actual: line.actual,
        outcome,
        reason,
      },
    };
  });
  return { plans, contractors };
}

function requireImport(context: AccessContext): void {
  if (!canImportWorkOrders(context)) throw forbidden("You can't import work orders.");
}

function parseOrFail(bytes: Uint8Array) {
  const list = parseWorkList(bytes);
  if (!list.ok) throw validationFailed(list.error, { field: "file" });
  return list;
}

/** What an import would add and skip; nothing is saved. */
export async function previewWorkOrderImport(
  tx: Transaction,
  context: AccessContext,
  bytes: Uint8Array,
  options: { propertyId: string | null; choices: Map<string, string> },
): Promise<WorkOrderPreview> {
  requireImport(context);
  const list = parseOrFail(bytes);
  const data = await lookup(tx);
  const { plans, contractors } = plan(list, data, options.propertyId, options.choices);
  const counts: Record<ImportOutcome, number> = { new: 0, duplicate: 0, unmatched: 0, invalid: 0 };
  for (const item of plans) counts[item.row.outcome]++;
  return {
    rows: plans.map((item) => item.row),
    counts,
    contractors,
    contractorOptions: data.contractors.map((c) => ({ id: c.id, name: c.name })),
    properties: data.properties.map((p) => ({ id: p.id, name: p.name })),
    needsProperty: !list.hasProperty,
  };
}

export interface WorkOrderImportResult {
  added: number;
  skipped: number;
  contractorsAdded: number;
}

/** Adds the new rows as work orders, creating contractors chosen as "new". */
export async function importWorkOrders(
  tx: Transaction,
  context: AccessContext,
  bytes: Uint8Array,
  options: { propertyId: string | null; choices: Map<string, string>; fileName: string | null },
): Promise<WorkOrderImportResult> {
  requireImport(context);
  const list = parseOrFail(bytes);
  const data = await lookup(tx);
  const { plans } = plan(list, data, options.propertyId, options.choices);
  const timezone = context.organization.timezone;
  const contractorIds = new Map<string, string>();
  let added = 0;
  let contractorsAdded = 0;

  for (const item of plans) {
    if (item.row.outcome !== "new" || !item.propertyId) continue;
    if (accessBasis(context, "work_order.manage", { kind: "property", propertyId: item.propertyId }) !== "staff") continue;
    let contractorId: string | null = null;
    if (item.contractorText) {
      const choice = options.choices.get(item.contractorText) ?? "";
      const known = contractorIds.get(item.contractorText);
      if (known) contractorId = known;
      else if (data.contractors.some((c) => c.id === choice)) contractorId = choice;
      else {
        const existing = matchContractor(contractorName(item.contractorText).name, data.contractors);
        if (choice !== "new" && existing) contractorId = existing.id;
        else {
          const name = contractorName(item.contractorText).name;
          const created = await createContractor(tx, context, { name, trades: guessTrades(name) }, { allowDuplicate: true });
          contractorId = created.id;
          contractorsAdded++;
        }
      }
      contractorIds.set(item.contractorText, contractorId);
    }

    const line = item.line;
    const status = importedStatus(line, contractorId !== null);
    const notes = line.statusText && !STATUS_ONLY.test(line.statusText) ? line.statusText : null;
    const uncertain = line.contractorText && !contractorId ? `Contractor: ${line.contractorText}` : null;
    const description =
      [line.fullTitle !== line.title ? line.fullTitle : null, line.description, notes, line.notes, uncertain].filter(Boolean).join("\n\n").slice(0, DESCRIPTION_MAX) || line.title;
    const doneOn = line.completedOn ?? line.startedOn;
    const doneAt = status === "closed" ? (doneOn ? sql`(${doneOn}::date + time '12:00') at time zone ${timezone}` : sql`now()`) : null;

    const ref = await tx.execute<{ reference: string }>(sql`select reference.next_reference(${context.organization.id}::uuid, 'WO') as reference`);
    const reference = ref.rows[0]?.reference;
    if (!reference) throw new Error("Could not allocate a work order reference");
    const [created] = await tx
      .insert(workOrders)
      .values({
        organizationId: context.organization.id,
        reference,
        propertyId: item.propertyId,
        unitId: item.unitId,
        category: importedCategory(line),
        title: line.title,
        description,
        priority: importedPriority(line),
        status,
        contractorId,
        startedOn: line.startedOn,
        estimatedCost: line.expected === null ? null : centsToDecimal(line.expected),
        actualCost: line.actual === null ? null : centsToDecimal(line.actual),
        completedAt: doneAt,
        closedAt: doneAt,
        createdBy: context.userId,
        updatedBy: context.userId,
      })
      .returning({ id: workOrders.id });
    if (!created) throw new Error("Work order insert returned no row");
    await workOrderEvent(tx, context, created.id, { eventType: "created", toValue: status });
    await recordAudit(tx, {
      organizationId: context.organization.id,
      actorUserId: context.userId,
      action: "work_order.created",
      resourceType: "work_order",
      resourceId: created.id,
      outcome: "success",
      details: { reference, status, imported: true },
    });
    added++;
  }

  const skipped = plans.length - added;
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "work_order.imported",
    resourceType: "organization",
    resourceId: context.organization.id,
    outcome: "success",
    details: { added, skipped, contractorsAdded, fileName: options.fileName },
  });
  return { added, skipped, contractorsAdded };
}
