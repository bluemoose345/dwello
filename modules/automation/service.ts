import { eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { loadAccessContext } from "@/server/authz/access-context";
import type { PermissionCode, Portal } from "@/server/authz/catalog";
import { accessBasis, ORGANIZATION_TARGET, propertyFilter, type AccessContext } from "@/server/authz/policy";
import { withSchedulerScope, withScope, type Transaction } from "@/server/db/scope";
import type { Database } from "@/server/db/client";
import { forbidden, validationFailed } from "@/server/http/errors";
import { AUTOMATION_RULES, MAX_RULE_DAYS, automationReminders, automationRuleSettings, type AutomationRule } from "@/modules/automation/schema";
import { notifications } from "@/modules/notifications/schema";
import type { NotificationResource } from "@/modules/notifications/service";
import { creditedSql, paidSql } from "@/modules/finance/balances";
import { localToday, QUOTABLE_STATUSES } from "@/modules/finance/quotes";
import { canDecideApprovals } from "@/modules/finance/approvals";
import { requestBasis } from "@/modules/maintenance/requests";
import { ACTIVE_ASSIGNMENT_STATUSES, OPEN_WORK_ORDER_STATUSES } from "@/modules/maintenance/work-orders";
import { staffOnLog } from "@/modules/messaging/contact-log";
import { generateOccurrences } from "@/modules/preventive/service";
import { formatWindow } from "@/components/maintenance/format";

/**
 * Basic automation (spec 11): a daily sweep of built-in reminder rules. The
 * sweep finds active members with the scheduler role, then runs as each
 * member in turn, so a reminder only ever goes to someone who may open the
 * record, with text they may see. Each reminder is sent once per state
 * (automation.reminders), and anything resolved before the sweep simply isn't
 * found, so stale reminders are never sent.
 */

export const RULE_DEFAULT_DAYS: Record<AutomationRule, number> = {
  unreviewed_requests: 1,
  overdue_work_orders: 1,
  overdue_quotes: 3,
  pending_approvals: 2,
  overdue_invoices: 1,
  follow_ups: 0,
  visit_reminders: 1,
  service_due: 7,
  warranties_expiring: 30,
};

/** At most this many reminders per rule per person per run; the rest follow on later runs. */
const PER_RULE = 25;
const MAX_DETAIL = 300;

export interface RuleSetting {
  rule: AutomationRule;
  enabled: boolean;
  days: number;
}

export interface ReminderHistoryItem {
  id: string;
  sentAt: Date;
  rule: AutomationRule;
  label: string;
  recipientName: string | null;
}

export interface RunSummary {
  members: number;
  /** Preventive maintenance occurrences created. */
  generated: number;
  sent: number;
  failed: number;
}

interface Due {
  rule: AutomationRule;
  /** What is being chased: the request, work order, quote, approval, invoice, contact or visit. */
  resourceId: string;
  dueKey: string;
  label: string;
  portal: Portal;
  title: string;
  detail: string;
  target: { type: NotificationResource; id: string };
}

const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const textArray = (values: readonly string[]) => `{${values.join(",")}}`;
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

export function canViewAutomation(context: AccessContext): boolean {
  return accessBasis(context, "automation.view", ORGANIZATION_TARGET) === "staff";
}

export function canManageAutomation(context: AccessContext): boolean {
  return accessBasis(context, "automation.manage", ORGANIZATION_TARGET) === "staff";
}

/** Properties where the caller holds `permission` on a staff grant, as a condition on `column`; null when none. */
function staffClause(context: AccessContext, permission: PermissionCode, column: SQL): SQL | null {
  const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, permission);
  if (filter.all) return sql`true`;
  if (filter.propertyIds.size === 0) return null;
  return sql`${column} = any(${uuidArray(filter.propertyIds)}::uuid[])`;
}

/** Every rule with the organization's settings, or its defaults. */
export async function ruleSettings(tx: Transaction, organizationId: string): Promise<RuleSetting[]> {
  const rows = await tx
    .select({ rule: automationRuleSettings.rule, enabled: automationRuleSettings.enabled, days: automationRuleSettings.days })
    .from(automationRuleSettings)
    .where(eq(automationRuleSettings.organizationId, organizationId));
  const saved = new Map(rows.map((row) => [row.rule, row]));
  return AUTOMATION_RULES.map((rule) => {
    const row = saved.get(rule);
    return { rule, enabled: row?.enabled ?? true, days: row?.days ?? RULE_DEFAULT_DAYS[rule] };
  });
}

// ---------------------------------------------------------------------------
// Rules: each returns what the caller should be reminded about.
// ---------------------------------------------------------------------------

interface RuleInput {
  context: AccessContext;
  days: number;
  now: Date;
  today: string;
}

async function unreviewedRequests(tx: Transaction, { context, days, now }: RuleInput): Promise<Due[]> {
  const scope = staffClause(context, "request.triage", sql`r.property_id`);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; reference: string; title: string }>(sql`
    select r.id, r.reference, r.title from maintenance.requests r
    where r.status = 'submitted' and r.created_at <= ${now.toISOString()}::timestamptz - make_interval(days => ${days}::int) and ${scope}
    order by r.created_at limit ${PER_RULE}`);
  return result.rows.map((row) => ({
    rule: "unreviewed_requests",
    resourceId: row.id,
    dueKey: "",
    label: row.reference,
    portal: "manager",
    title: "Request Waiting",
    detail: `${row.reference} · ${row.title}`,
    target: { type: "maintenance_request", id: row.id },
  }));
}

async function overdueWorkOrders(tx: Transaction, { context, days, today }: RuleInput): Promise<Due[]> {
  const scope = staffClause(context, "work_order.manage", sql`w.property_id`);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; reference: string; title: string; target_date: string }>(sql`
    select w.id, w.reference, w.title, w.target_date::text as target_date from maintenance.work_orders w
    where w.status = any(${textArray(OPEN_WORK_ORDER_STATUSES)}::text[]) and w.target_date <= ${today}::date - ${days}::int and ${scope}
    order by w.target_date, w.reference limit ${PER_RULE}`);
  return result.rows.map((row) => ({
    rule: "overdue_work_orders",
    resourceId: row.id,
    dueKey: row.target_date,
    label: row.reference,
    portal: "manager",
    title: "Work Order Overdue",
    detail: `${row.reference} · ${row.title}`,
    target: { type: "work_order", id: row.id },
  }));
}

async function overdueQuotes(tx: Transaction, { context, days, today }: RuleInput): Promise<Due[]> {
  const scope = staffClause(context, "quote.manage", sql`w.property_id`);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; reference: string; due_on: string | null; work_order_id: string; title: string; contractor_name: string }>(sql`
    select q.id, q.reference, q.due_on::text as due_on, w.id as work_order_id, w.title, c.name as contractor_name
    from finance.quotes q
    join maintenance.work_orders w on w.id = q.work_order_id
    join contractors.contractors c on c.id = q.contractor_id
    where q.status = 'requested' and w.status = any(${textArray(QUOTABLE_STATUSES)}::text[])
      and (q.requested_at at time zone ${context.organization.timezone})::date <= ${today}::date - ${days}::int
      and (q.due_on is null or q.due_on < ${today}::date)
      and ${scope}
    order by q.requested_at limit ${PER_RULE}`);
  return result.rows.map((row) => ({
    rule: "overdue_quotes",
    resourceId: row.id,
    dueKey: row.due_on ?? "",
    label: row.reference,
    portal: "manager",
    title: "Quote Overdue",
    detail: `${row.reference} · ${row.contractor_name} · ${row.title}`,
    target: { type: "work_order", id: row.work_order_id },
  }));
}

async function pendingApprovals(tx: Transaction, { context, days, now }: RuleInput): Promise<Due[]> {
  const filter = propertyFilter(context, "approval.decide");
  if (!filter.all && filter.propertyIds.size === 0) return [];
  const scope = filter.all ? sql`true` : sql`w.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`;
  const result = await tx.execute<{ id: string; reference: string; title: string; property_id: string }>(sql`
    select a.id, a.reference, w.title, w.property_id from finance.approval_requests a
    join maintenance.work_orders w on w.id = a.work_order_id
    where a.status = 'pending' and a.requested_at <= ${now.toISOString()}::timestamptz - make_interval(days => ${days}::int) and ${scope}
    order by a.requested_at limit ${PER_RULE}`);
  return result.rows
    .filter((row) => canDecideApprovals(context, row.property_id))
    .map((row) => ({
      rule: "pending_approvals",
      resourceId: row.id,
      dueKey: "",
      label: row.reference,
      portal: accessBasis(context, "approval.decide", { kind: "property", propertyId: row.property_id }) === "staff" ? "manager" : "landlord",
      title: "Approval Waiting",
      detail: `${row.reference} · ${row.title}`,
      target: { type: "approval_request", id: row.id },
    }));
}

async function overdueInvoices(tx: Transaction, { context, days, today }: RuleInput): Promise<Due[]> {
  const scope = staffClause(context, "payment.manage", sql`i.property_id`);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; reference: string; due_on: string; contractor_name: string }>(sql`
    select i.id, i.reference, i.due_on::text as due_on, c.name as contractor_name
    from finance.invoices i
    join contractors.contractors c on c.id = i.contractor_id
    where i.status in ('received', 'verified') and i.due_on <= ${today}::date - ${days}::int
      and i.total - ${paidSql(sql`i.id`)} - ${creditedSql(sql`i.id`)} > 0
      and ${scope}
    order by i.due_on, i.reference limit ${PER_RULE}`);
  return result.rows.map((row) => ({
    rule: "overdue_invoices",
    resourceId: row.id,
    dueKey: row.due_on,
    label: row.reference,
    portal: "manager",
    title: "Invoice Overdue",
    detail: `${row.reference} · ${row.contractor_name}`,
    target: { type: "invoice", id: row.id },
  }));
}

async function followUps(tx: Transaction, { context, days, today }: RuleInput): Promise<Due[]> {
  if (!context.grants.some((grant) => grant.relationship === null && grant.permissions.has("message.view"))) return [];
  const result = await tx.execute<{ id: string; contact_name: string; summary: string; property_id: string | null; follow_up_on: string }>(sql`
    select l.id, l.contact_name, l.summary, l.property_id, l.follow_up_on::text as follow_up_on from messaging.communication_logs l
    where l.follow_up_done_at is null and l.follow_up_on <= ${today}::date - ${days}::int
      and coalesce(l.follow_up_user_id, l.created_by) = ${context.userId}::uuid
    order by l.follow_up_on, l.occurred_at limit ${PER_RULE}`);
  return result.rows
    .filter((row) => staffOnLog(context, "message.view", row.property_id))
    .map((row) => ({
      rule: "follow_ups",
      resourceId: row.id,
      dueKey: row.follow_up_on,
      label: row.contact_name,
      portal: "manager",
      title: "Follow Up Due",
      detail: clip(`${row.contact_name} · ${row.summary}`, MAX_DETAIL),
      target: { type: "communication_log", id: row.id },
    }));
}

async function visitReminders(tx: Transaction, { context, days, now, today }: RuleInput): Promise<Due[]> {
  const occupancyIds = [...context.occupancies.keys()];
  if (occupancyIds.length === 0) return [];
  const timezone = context.organization.timezone;
  const result = await tx.execute<{
    id: string;
    starts_at: Date | string;
    ends_at: Date | string;
    request_id: string;
    reference: string;
    title: string;
    property_id: string;
    unit_id: string | null;
    occupancy_id: string | null;
  }>(sql`
    select distinct on (a.id) a.id, a.starts_at, a.ends_at, r.id as request_id, r.reference, r.title, r.property_id, r.unit_id, r.occupancy_id
    from maintenance.requests r
    join maintenance.work_order_requests l on l.request_id = r.id
    join maintenance.work_orders w on w.id = l.work_order_id
    join maintenance.appointments a on a.work_order_id = w.id
    where r.occupancy_id = any(${uuidArray(occupancyIds)}::uuid[]) and a.status = 'scheduled'
      and w.status = any(${textArray(ACTIVE_ASSIGNMENT_STATUSES)}::text[])
      and (a.starts_at at time zone ${timezone})::date = ${today}::date + ${days}::int
      and a.starts_at > ${now.toISOString()}::timestamptz
    order by a.id, r.created_at
    limit ${PER_RULE}`);
  const title = days === 0 ? "Visit Today" : days === 1 ? "Visit Tomorrow" : "Upcoming Visit";
  return result.rows
    .filter((row) => requestBasis(context, "request.view", { propertyId: row.property_id, unitId: row.unit_id, occupancyId: row.occupancy_id }) === "occupant")
    .map((row) => {
      const startsAt = new Date(row.starts_at);
      return {
        rule: "visit_reminders",
        resourceId: row.id,
        dueKey: startsAt.toISOString(),
        label: row.reference,
        portal: "tenant",
        title,
        detail: clip(`${row.reference} · ${row.title} · ${formatWindow(startsAt, new Date(row.ends_at), timezone)}`, MAX_DETAIL),
        target: { type: "maintenance_request", id: row.request_id },
      } satisfies Due;
    });
}

/** Preventive maintenance due within `days` that has no work order yet. */
async function serviceDue(tx: Transaction, { context, days, today }: RuleInput): Promise<Due[]> {
  const scope = staffClause(context, "preventive.manage", sql`s.property_id`);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; schedule_id: string; name: string; due_on: string; place: string }>(sql`
    select o.id, s.id as schedule_id, s.name, o.due_on::text as due_on, p.name || coalesce(' · ' || u.unit_number, '') as place
    from preventive.service_occurrences o
    join preventive.service_schedules s on s.id = o.schedule_id
    join portfolio.properties p on p.id = s.property_id
    left join portfolio.units u on u.id = s.unit_id
    where o.status = 'open' and o.due_on <= ${today}::date + ${days}::int and s.status = 'active' and ${scope}
    order by o.due_on, s.name limit ${PER_RULE}`);
  return result.rows.map((row) => ({
    rule: "service_due",
    resourceId: row.id,
    dueKey: row.due_on,
    label: clip(row.name, 120),
    portal: "manager",
    title: row.due_on < today ? "Service Overdue" : "Service Due",
    detail: clip(`${row.name} · ${row.place}`, MAX_DETAIL),
    target: { type: "service_schedule", id: row.schedule_id },
  }));
}

/** Warranties ending within `days` on current assets, unless a later warranty already follows. */
async function warrantiesExpiring(tx: Transaction, { context, days, today }: RuleInput): Promise<Due[]> {
  const scope = staffClause(context, "asset.manage", sql`a.property_id`);
  if (!scope) return [];
  const result = await tx.execute<{ id: string; asset_id: string; reference: string; name: string; provider: string; ends_on: string }>(sql`
    select w.id, a.id as asset_id, a.reference, a.name, w.provider, w.ends_on::text as ends_on
    from assets.warranties w join assets.assets a on a.id = w.asset_id
    where a.status <> 'retired' and w.ends_on between ${today}::date and ${today}::date + ${days}::int and ${scope}
      and not exists (select 1 from assets.warranties later where later.asset_id = w.asset_id and later.ends_on > w.ends_on)
    order by w.ends_on, a.reference limit ${PER_RULE}`);
  return result.rows.map((row) => ({
    rule: "warranties_expiring",
    resourceId: row.id,
    dueKey: row.ends_on,
    label: row.reference,
    portal: "manager",
    title: "Warranty Expiring",
    detail: clip(`${row.reference} · ${row.name} · ${row.provider}`, MAX_DETAIL),
    target: { type: "asset", id: row.asset_id },
  }));
}

const RULES: Record<AutomationRule, (tx: Transaction, input: RuleInput) => Promise<Due[]>> = {
  unreviewed_requests: unreviewedRequests,
  overdue_work_orders: overdueWorkOrders,
  overdue_quotes: overdueQuotes,
  pending_approvals: pendingApprovals,
  overdue_invoices: overdueInvoices,
  follow_ups: followUps,
  visit_reminders: visitReminders,
  service_due: serviceDue,
  warranties_expiring: warrantiesExpiring,
};

/**
 * Sends the caller's reminders that are due and not yet sent. Runs inside the
 * caller's own scope; returns how many were sent.
 */
export async function remindMember(tx: Transaction, context: AccessContext, now: Date = new Date()): Promise<number> {
  const today = localToday(context.organization.timezone, now);
  const due: Due[] = [];
  for (const setting of await ruleSettings(tx, context.organization.id)) {
    if (!setting.enabled) continue;
    due.push(...(await RULES[setting.rule](tx, { context, days: setting.days, now, today })));
  }
  if (due.length === 0) return 0;

  const key = (item: { rule: string; resourceId: string; dueKey: string }) => `${item.rule}|${item.resourceId}|${item.dueKey}`;
  const unique = [...new Map(due.map((item) => [key(item), item])).values()];
  const inserted = await tx
    .insert(automationReminders)
    .values(
      unique.map((item) => ({
        organizationId: context.organization.id,
        rule: item.rule,
        resourceId: item.resourceId,
        dueKey: item.dueKey,
        recipientUserId: context.userId,
        label: clip(item.label, 120),
      })),
    )
    .onConflictDoNothing()
    .returning({ rule: automationReminders.rule, resourceId: automationReminders.resourceId, dueKey: automationReminders.dueKey });
  const fresh = new Set(inserted.map(key));
  const rows = unique
    .filter((item) => fresh.has(key(item)))
    .map((item) => ({
      organizationId: context.organization.id,
      recipientUserId: context.userId,
      portal: item.portal,
      eventType: `automation.${item.rule}`,
      title: item.title,
      detail: clip(item.detail, MAX_DETAIL),
      resourceType: item.target.type,
      resourceId: item.target.id,
      actorUserId: null,
    }));
  if (rows.length > 0) await tx.insert(notifications).values(rows);
  return rows.length;
}

/**
 * The daily sweep: every active member of every active organization (or of
 * one organization), each in their own transaction and scope. One member's
 * failure doesn't stop the others.
 */
export async function runReminders(options: { organizationId?: string; now?: Date } = {}, database?: Database): Promise<RunSummary> {
  const now = options.now ?? new Date();
  const members = await withSchedulerScope(async (tx) => {
    const result = await tx.execute<{ organization_id: string; user_id: string }>(
      sql`select organization_id, user_id from automation.scheduled_members(${options.organizationId ?? null}::uuid)`,
    );
    return result.rows;
  }, database);
  const summary: RunSummary = { members: members.length, generated: 0, sent: 0, failed: 0 };
  for (const member of members) {
    // Due preventive work first, so it can be reminded about in the same run.
    try {
      summary.generated += await withScope(
        { userId: member.user_id, organizationId: member.organization_id },
        async (tx) => {
          const context = await loadAccessContext(tx, member.user_id, member.organization_id);
          return context ? generateOccurrences(tx, context, now) : 0;
        },
        database,
      );
    } catch (error) {
      summary.failed += 1;
      console.error("automation: preventive run failed for a member", { organizationId: member.organization_id, error: error instanceof Error ? error.message : "unknown" });
    }
    try {
      summary.sent += await withScope(
        { userId: member.user_id, organizationId: member.organization_id },
        async (tx) => {
          const context = await loadAccessContext(tx, member.user_id, member.organization_id);
          return context ? remindMember(tx, context, now) : 0;
        },
        database,
      );
    } catch (error) {
      summary.failed += 1;
      console.error("automation: reminders failed for a member", { organizationId: member.organization_id, error: error instanceof Error ? error.message : "unknown" });
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Settings and history (manager portal)
// ---------------------------------------------------------------------------

const daysField = z.coerce.number().int().min(0).max(MAX_RULE_DAYS);

/** Saves every rule's on/off and days from the settings form (fields on_<rule>, days_<rule>). */
export async function saveRuleSettings(tx: Transaction, context: AccessContext, raw: Record<string, unknown>): Promise<void> {
  if (!canManageAutomation(context)) throw forbidden();
  const rows: RuleSetting[] = [];
  for (const rule of AUTOMATION_RULES) {
    const days = daysField.safeParse(raw[`days_${rule}`]);
    if (!days.success) throw validationFailed(`Enter 0 to ${MAX_RULE_DAYS} days.`, { field: `days_${rule}` });
    rows.push({ rule, enabled: raw[`on_${rule}`] === "on", days: days.data });
  }
  const before = await ruleSettings(tx, context.organization.id);
  const changed = rows.filter((row) => {
    const old = before.find((item) => item.rule === row.rule);
    return !old || old.enabled !== row.enabled || old.days !== row.days;
  });
  if (changed.length === 0) return;
  await tx
    .insert(automationRuleSettings)
    .values(changed.map((row) => ({ organizationId: context.organization.id, rule: row.rule, enabled: row.enabled, days: row.days, updatedBy: context.userId })))
    .onConflictDoUpdate({
      target: [automationRuleSettings.organizationId, automationRuleSettings.rule],
      set: { enabled: sql`excluded.enabled`, days: sql`excluded.days`, updatedAt: sql`now()`, updatedBy: sql`excluded.updated_by` },
    });
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "automation.rules_updated",
    resourceType: "automation_rules",
    outcome: "success",
    details: { rules: changed },
  });
}

/** Recent reminders across the organization, newest first. */
export async function reminderHistory(tx: Transaction, context: AccessContext, limit = 100): Promise<ReminderHistoryItem[]> {
  if (!canViewAutomation(context)) return [];
  const result = await tx.execute<{ id: string; sent_at: Date | string; rule: AutomationRule; label: string; recipient_name: string | null }>(sql`
    select r.id, r.sent_at, r.rule, r.label, up.display_name as recipient_name
    from automation.reminders r
    left join identity.user_profiles up on up.user_id = r.recipient_user_id
    order by r.sent_at desc, r.id
    limit ${Math.min(Math.max(limit, 1), 200)}`);
  return result.rows.map((row) => ({ id: row.id, sentAt: new Date(row.sent_at), rule: row.rule, label: row.label, recipientName: row.recipient_name }));
}

/** Records that someone ran the sweep by hand. */
export async function auditManualRun(tx: Transaction, context: AccessContext, summary: RunSummary): Promise<void> {
  await recordAudit(tx, {
    organizationId: context.organization.id,
    actorUserId: context.userId,
    action: "automation.run",
    resourceType: "automation_rules",
    outcome: summary.failed > 0 ? "failure" : "success",
    details: { ...summary },
  });
}
