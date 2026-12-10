import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { AppError, forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { REQUEST_CATEGORIES } from "@/modules/maintenance/schema";
import { centsToDecimal, decimalToCents, MAX_CENTS, parseCents } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";

/**
 * Property budgets (spec 6). A budget covers one property for one period, with
 * an amount per maintenance category. Changes are new revisions with a reason;
 * the old figures stay on record. Spend is read, never stored:
 *
 * - Spent: invoices that aren't void, dated in the period, by the category of
 *   the work order they're allocated to.
 * - Committed: for work orders first authorized in the period that aren't
 *   cancelled or closed, what is authorized but not yet invoiced (never below
 *   zero). Whatever is invoiced moves from Committed to Spent, so nothing is
 *   counted twice.
 * - Remaining: budget - spent - committed.
 */

export type BudgetCategory = (typeof REQUEST_CATEGORIES)[number];
export const BUDGET_CATEGORIES: readonly BudgetCategory[] = REQUEST_CATEGORIES;
const CLOSED_WORK = ["cancelled", "closed"];

export interface BudgetUsage {
  budget: number;
  spent: number;
  committed: number;
  remaining: number;
}

export interface BudgetListItem extends BudgetUsage {
  id: string;
  propertyId: string;
  propertyName: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  current: boolean;
}

export interface BudgetLineView extends BudgetUsage {
  category: BudgetCategory;
}

export interface BudgetRevisionView {
  number: number;
  total: number;
  note: string | null;
  actorName: string | null;
  createdAt: Date;
  changes: { category: BudgetCategory; from: number; to: number }[];
}

export interface BudgetDetail extends BudgetListItem {
  rowVersion: number;
  currentRevision: number;
  /** Budgeted categories plus any with spend or commitments. */
  lines: BudgetLineView[];
  amounts: Partial<Record<BudgetCategory, number>>;
  revisions: BudgetRevisionView[];
  canManage: boolean;
}

export type BudgetProperty = { id: string; name: string };

const property = (propertyId: string) => ({ kind: "property" as const, propertyId });
const versionConflict = () => new AppError("version_conflict", "This budget changed. Refresh the page.");

function canView(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "budget.view", property(propertyId));
  return basis === "staff" || basis === "owner";
}

function canManage(context: AccessContext, propertyId: string): boolean {
  const basis = accessBasis(context, "budget.manage", property(propertyId));
  return basis === "staff" || basis === "owner";
}

function propertyClause(context: AccessContext, permission: "budget.view" | "budget.manage", column: SQL): SQL {
  const filter = propertyFilter(context, permission);
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return sql`false`;
  return sql`${column} in (${sql.join(
    [...filter.propertyIds].map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

type UsageRow = { budget_id: string; category: BudgetCategory; budget: string; spent: string; committed: string };

/** Budget, spent and committed per budget and category, for the given budgets (alias b in the filter). */
async function usage(tx: Transaction, context: AccessContext, budgetFilter: SQL): Promise<UsageRow[]> {
  const closed = sql.join(
    CLOSED_WORK.map((status) => sql`${status}`),
    sql`, `,
  );
  const result = await tx.execute<UsageRow>(sql`
    with chosen as (
      select b.id, b.property_id, b.period_start, b.period_end, b.current_revision from finance.budgets b where ${budgetFilter}
    ),
    budgeted as (
      select c.id as budget_id, l.category, l.amount from chosen c
      join finance.budget_lines l on l.budget_id = c.id and l.revision_number = c.current_revision
    ),
    spent as (
      select c.id as budget_id, w.category, sum(ia.amount) as amount from chosen c
      join finance.invoices i on i.property_id = c.property_id and i.status <> 'voided' and i.invoice_date between c.period_start and c.period_end
      join finance.invoice_allocations ia on ia.invoice_id = i.id
      join maintenance.work_orders w on w.id = ia.work_order_id
      group by c.id, w.category
    ),
    committed as (
      select c.id as budget_id, w.category, sum(greatest(auth.amount - inv.amount, 0)) as amount from chosen c
      join maintenance.work_orders w on w.property_id = c.property_id and w.authorized_at is not null and w.status not in (${closed})
        and (w.authorized_at at time zone ${context.organization.timezone})::date between c.period_start and c.period_end
      cross join lateral (select coalesce(sum(a.amount), 0) as amount from finance.work_authorizations a where a.work_order_id = w.id) auth
      cross join lateral (
        select coalesce(sum(ia.amount), 0) as amount from finance.invoice_allocations ia
        join finance.invoices i on i.id = ia.invoice_id and i.status <> 'voided' where ia.work_order_id = w.id
      ) inv
      group by c.id, w.category
    ),
    keys as (
      select budget_id, category from budgeted union select budget_id, category from spent union select budget_id, category from committed
    )
    select k.budget_id, k.category, coalesce(bd.amount, 0)::text as budget, coalesce(s.amount, 0)::text as spent, coalesce(cm.amount, 0)::text as committed
    from keys k
    left join budgeted bd on bd.budget_id = k.budget_id and bd.category = k.category
    left join spent s on s.budget_id = k.budget_id and s.category = k.category
    left join committed cm on cm.budget_id = k.budget_id and cm.category = k.category
    where coalesce(bd.amount, 0) <> 0 or coalesce(s.amount, 0) <> 0 or coalesce(cm.amount, 0) <> 0`);
  return result.rows;
}

function toUsage(budget: number, spent: number, committed: number): BudgetUsage {
  return { budget, spent, committed, remaining: budget - spent - committed };
}

function sumUsage(rows: UsageRow[]): BudgetUsage {
  const total = rows.reduce(
    (sum, row) => ({ budget: sum.budget + decimalToCents(row.budget), spent: sum.spent + decimalToCents(row.spent), committed: sum.committed + decimalToCents(row.committed) }),
    { budget: 0, spent: 0, committed: 0 },
  );
  return toUsage(total.budget, total.spent, total.committed);
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

type HeaderRow = { id: string; property_id: string; property_name: string; period_start: string; period_end: string; currency: string };

function header(row: HeaderRow, rows: UsageRow[], today: string): BudgetListItem {
  return {
    id: row.id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    currency: row.currency,
    current: row.period_start <= today && today <= row.period_end,
    ...sumUsage(rows),
  };
}

/** Budgets the caller may see: current ones (period includes today) or all, newest period first. */
export async function listBudgets(tx: Transaction, context: AccessContext, options: { current?: boolean; propertyId?: string } = {}): Promise<BudgetListItem[]> {
  const today = localToday(context.organization.timezone);
  const filter = sql`${propertyClause(context, "budget.view", sql`b.property_id`)}
    ${options.current ? sql`and ${today}::date between b.period_start and b.period_end` : sql``}
    ${options.propertyId ? sql`and b.property_id = ${options.propertyId}::uuid` : sql``}`;
  const result = await tx.execute<HeaderRow>(sql`
    select b.id, b.property_id, p.name as property_name, b.period_start::text as period_start, b.period_end::text as period_end, b.currency
    from finance.budgets b join portfolio.properties p on p.id = b.property_id
    where ${filter}
    order by b.period_start desc, p.name, b.id
    limit 200`);
  if (result.rows.length === 0) return [];
  const rows = await usage(tx, context, sql`b.id in (${sql.join(result.rows.map((row) => sql`${row.id}::uuid`), sql`, `)})`);
  return result.rows.map((row) =>
    header(
      row,
      rows.filter((usageRow) => usageRow.budget_id === row.id),
      today,
    ),
  );
}

/** One budget with its lines, usage and revisions. */
export async function getBudget(tx: Transaction, context: AccessContext, budgetId: string): Promise<BudgetDetail | null> {
  if (!z.uuid().safeParse(budgetId).success) return null;
  const result = await tx.execute<HeaderRow & { row_version: number; current_revision: number }>(sql`
    select b.id, b.property_id, p.name as property_name, b.period_start::text as period_start, b.period_end::text as period_end, b.currency,
      b.row_version, b.current_revision
    from finance.budgets b join portfolio.properties p on p.id = b.property_id
    where b.id = ${budgetId}::uuid`);
  const row = result.rows[0];
  if (!row || !canView(context, row.property_id)) return null;
  const rows = await usage(tx, context, sql`b.id = ${row.id}::uuid`);
  const order = new Map(BUDGET_CATEGORIES.map((category, index) => [category, index]));
  const lines = rows
    .map((line) => ({ category: line.category, ...toUsage(decimalToCents(line.budget), decimalToCents(line.spent), decimalToCents(line.committed)) }))
    .sort((a, b) => (order.get(a.category) ?? 0) - (order.get(b.category) ?? 0));
  const revisions = await tx.execute<{ revision_number: number; total: string; note: string | null; actor_name: string | null; created_at: string | Date; lines: { category: BudgetCategory; amount: string }[] | null }>(sql`
    select r.revision_number, r.total::text as total, r.note, r.created_at,
      (select up.display_name from identity.user_profiles up where up.user_id = r.created_by) as actor_name,
      (select json_agg(json_build_object('category', l.category, 'amount', l.amount::text)) from finance.budget_lines l
        where l.budget_id = r.budget_id and l.revision_number = r.revision_number) as lines
    from finance.budget_revisions r where r.budget_id = ${row.id}::uuid order by r.revision_number`);
  const snapshots = revisions.rows.map((revision) => new Map((revision.lines ?? []).map((line) => [line.category, decimalToCents(line.amount)])));
  const amounts: Partial<Record<BudgetCategory, number>> = Object.fromEntries(snapshots[snapshots.length - 1] ?? new Map());
  return {
    ...header(row, rows, localToday(context.organization.timezone)),
    rowVersion: Number(row.row_version),
    currentRevision: Number(row.current_revision),
    lines,
    amounts,
    revisions: revisions.rows
      .map((revision, index) => {
        const before = snapshots[index - 1] ?? new Map<BudgetCategory, number>();
        const after = snapshots[index]!;
        const changes = BUDGET_CATEGORIES.filter((category) => (before.get(category) ?? 0) !== (after.get(category) ?? 0)).map((category) => ({
          category,
          from: before.get(category) ?? 0,
          to: after.get(category) ?? 0,
        }));
        return {
          number: Number(revision.revision_number),
          total: decimalToCents(revision.total),
          note: revision.note,
          actorName: revision.actor_name,
          createdAt: new Date(revision.created_at),
          changes: index === 0 ? [] : changes,
        };
      })
      .reverse(),
    canManage: canManage(context, row.property_id),
  };
}

/** Properties the caller may set budgets for (New Budget). */
export async function budgetProperties(tx: Transaction, context: AccessContext): Promise<BudgetProperty[]> {
  const result = await tx.execute<BudgetProperty>(sql`
    select p.id, p.name from portfolio.properties p
    where p.archived_at is null and ${propertyClause(context, "budget.manage", sql`p.id`)}
    order by p.name`);
  return result.rows.filter((row) => canManage(context, row.id));
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

const optionalText = (max: number) => z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(max).optional());
const amountsInput = z.record(z.string(), z.string().max(20)).default({});

/** Parses the category amounts; blank or zero leaves a category out. */
function parseAmounts(raw: Record<string, string>): Map<BudgetCategory, number> {
  const amounts = new Map<BudgetCategory, number>();
  for (const category of BUDGET_CATEGORIES) {
    const value = raw[category]?.trim() ?? "";
    if (!value) continue;
    const cents = parseCents(value);
    if (cents === null) throw validationFailed("Enter amounts like 1250.00.", { field: category });
    if (cents > 0) amounts.set(category, cents);
  }
  if (amounts.size === 0) throw validationFailed("Enter at least one amount.");
  const total = [...amounts.values()].reduce((sum, cents) => sum + cents, 0);
  if (total > MAX_CENTS) throw validationFailed("The total is too large.");
  return amounts;
}

async function writeRevision(tx: Transaction, context: AccessContext, budgetId: string, number: number, amounts: Map<BudgetCategory, number>, note: string | null) {
  const total = [...amounts.values()].reduce((sum, cents) => sum + cents, 0);
  await tx.execute(sql`
    insert into finance.budget_revisions (organization_id, budget_id, revision_number, total, note, created_by)
    values (${context.organization.id}::uuid, ${budgetId}::uuid, ${number}, ${centsToDecimal(total)}::numeric, ${note}, ${context.userId}::uuid)`);
  await tx.execute(sql`
    insert into finance.budget_lines (organization_id, budget_id, revision_number, category, amount)
    values ${sql.join(
      [...amounts].map(([category, cents]) => sql`(${context.organization.id}::uuid, ${budgetId}::uuid, ${number}, ${category}, ${centsToDecimal(cents)}::numeric)`),
      sql`, `,
    )}`);
  return total;
}

const createInput = z.object({
  propertyId: z.uuid(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  amounts: amountsInput,
});

/** Sets a property's budget for a period that doesn't overlap another of its budgets. */
export async function createBudget(tx: Transaction, context: AccessContext, raw: unknown): Promise<{ id: string }> {
  const parsed = createInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "propertyId") throw validationFailed("Choose a property.", { field });
    if (field === "periodStart") throw validationFailed("Enter the start date.", { field });
    if (field === "periodEnd") throw validationFailed("Enter the end date.", { field });
    throw validationFailed("Check the budget and try again.", { field });
  }
  const input = parsed.data;
  if (!canManage(context, input.propertyId)) {
    if (!canView(context, input.propertyId) && accessBasis(context, "property.view", property(input.propertyId)) === null) throw notFoundError();
    throw forbidden();
  }
  if (input.periodEnd < input.periodStart) throw validationFailed("The end can't be before the start.", { field: "periodEnd" });
  const amounts = parseAmounts(input.amounts);
  // One budget per property per period: serialize creation per property, then check for overlap.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`dwello.budget:${input.propertyId}`}, 0))`);
  const overlap = await tx.execute<{ id: string }>(sql`
    select b.id from finance.budgets b
    where b.property_id = ${input.propertyId}::uuid and b.period_start <= ${input.periodEnd}::date and b.period_end >= ${input.periodStart}::date`);
  if (overlap.rows.length > 0) throw new AppError("conflict", "This property already has a budget for these dates.");
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into finance.budgets (organization_id, property_id, period_start, period_end, currency, current_revision, created_by, updated_by)
    values (${context.organization.id}::uuid, ${input.propertyId}::uuid, ${input.periodStart}::date, ${input.periodEnd}::date, ${context.organization.currency}, 1,
      ${context.userId}::uuid, ${context.userId}::uuid)
    returning id`);
  const id = inserted.rows[0]!.id;
  const total = await writeRevision(tx, context, id, 1, amounts, null);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "budget.created",
    resourceType: "budget",
    resourceId: id,
    outcome: "success",
    details: { propertyId: input.propertyId, periodStart: input.periodStart, periodEnd: input.periodEnd, total: centsToDecimal(total) },
  });
  return { id };
}

const reviseInput = z.object({
  budgetId: z.uuid(),
  rowVersion: z.number().int().positive(),
  amounts: amountsInput,
  note: optionalText(2000),
});

/** Revises a budget's amounts with a reason; the previous figures stay on record. */
export async function reviseBudget(tx: Transaction, context: AccessContext, raw: unknown): Promise<void> {
  const parsed = reviseInput.safeParse(raw);
  if (!parsed.success) throw validationFailed("Check the budget and try again.", { field: String(parsed.error.issues[0]?.path[0] ?? "") });
  const input = parsed.data;
  const result = await tx.execute<{ id: string; property_id: string; row_version: number; current_revision: number }>(sql`
    select b.id, b.property_id, b.row_version, b.current_revision from finance.budgets b where b.id = ${input.budgetId}::uuid for update`);
  const budget = result.rows[0];
  if (!budget || !canView(context, budget.property_id)) throw notFoundError();
  if (!canManage(context, budget.property_id)) throw forbidden();
  if (Number(budget.row_version) !== input.rowVersion) throw versionConflict();
  const amounts = parseAmounts(input.amounts);
  if (!input.note) throw validationFailed("Give the reason.", { field: "note" });
  const current = await tx.execute<{ category: BudgetCategory; amount: string }>(sql`
    select l.category, l.amount::text as amount from finance.budget_lines l
    where l.budget_id = ${budget.id}::uuid and l.revision_number = ${budget.current_revision}`);
  const before = new Map(current.rows.map((line) => [line.category, decimalToCents(line.amount)]));
  const unchanged = before.size === amounts.size && [...amounts].every(([category, cents]) => before.get(category) === cents);
  if (unchanged) throw validationFailed("Nothing changed.");
  const number = Number(budget.current_revision) + 1;
  const total = await writeRevision(tx, context, budget.id, number, amounts, input.note);
  await tx.execute(sql`update finance.budgets set current_revision = ${number}, updated_by = ${context.userId}::uuid where id = ${budget.id}::uuid`);
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "budget.revised",
    resourceType: "budget",
    resourceId: budget.id,
    outcome: "success",
    details: {
      revision: number,
      total: centsToDecimal(total),
      before: Object.fromEntries([...before].map(([category, cents]) => [category, centsToDecimal(cents)])),
      after: Object.fromEntries([...amounts].map(([category, cents]) => [category, centsToDecimal(cents)])),
      reason: input.note,
    },
  });
}
