import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";
import { automation } from "@/server/outbox/schema";

/**
 * Basic automation (spec 11): built-in reminder rules that a daily sweep runs
 * for every member, each with that member's own authorization. An
 * organization can turn a rule off or change how many days it waits; with no
 * row a rule runs with its defaults.
 */

export const AUTOMATION_RULES = [
  "unreviewed_requests",
  "overdue_work_orders",
  "overdue_quotes",
  "pending_approvals",
  "overdue_invoices",
  "follow_ups",
  "visit_reminders",
  "service_due",
  "warranties_expiring",
] as const;
export type AutomationRule = (typeof AUTOMATION_RULES)[number];
export const MAX_RULE_DAYS = 60;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const automationRuleSettings = automation.table(
  "rule_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    rule: text("rule").notNull(),
    enabled: boolean("enabled").notNull(),
    days: integer("days").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id),
  },
  (t) => [
    unique("rule_settings_org_rule_key").on(t.organizationId, t.rule),
    check("rule_settings_rule_check", sql`${t.rule} in (${inList(AUTOMATION_RULES)})`),
    check("rule_settings_days_check", sql`${t.days} between 0 and ${sql.raw(String(MAX_RULE_DAYS))}`),
  ],
);

/**
 * One row per reminder sent: the sweep's execution history and its guard
 * against sending the same reminder twice. due_key changes when the thing
 * being chased changes (a new target date, a moved visit), so a fresh
 * reminder follows. Insert-only.
 */
export const automationReminders = automation.table(
  "reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    rule: text("rule").notNull(),
    resourceId: uuid("resource_id").notNull(),
    dueKey: text("due_key").notNull().default(""),
    recipientUserId: uuid("recipient_user_id").notNull(),
    /** What the reminder was about, as the recipient saw it (a reference or contact name). */
    label: text("label").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("reminders_once_key").on(t.organizationId, t.rule, t.resourceId, t.dueKey, t.recipientUserId),
    index("reminders_org_sent_idx").on(t.organizationId, t.sentAt),
    foreignKey({ name: "reminders_recipient_fk", columns: [t.recipientUserId], foreignColumns: [users.id] }),
    check("reminders_rule_check", sql`${t.rule} in (${inList(AUTOMATION_RULES)})`),
    check("reminders_label_length", sql`char_length(${t.label}) between 1 and 120`),
    check("reminders_due_key_length", sql`char_length(${t.dueKey}) <= 40`),
  ],
);
