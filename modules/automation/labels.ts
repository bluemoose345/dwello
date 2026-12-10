import type { AutomationRule } from "@/modules/automation/schema";

export const AUTOMATION_RULE_LABELS: Record<AutomationRule, string> = {
  unreviewed_requests: "Unreviewed Requests",
  overdue_work_orders: "Overdue Work Orders",
  overdue_quotes: "Overdue Quotes",
  pending_approvals: "Pending Approvals",
  overdue_invoices: "Overdue Invoices",
  follow_ups: "Follow Ups",
  visit_reminders: "Visit Reminders",
  service_due: "Service Due",
  warranties_expiring: "Expiring Warranties",
};
