import { notFound } from "next/navigation";
import { AlarmClock, History } from "lucide-react";
import { RulesForm, RunForm, type RuleRow } from "@/components/automation/AutomationForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AUTOMATION_RULE_LABELS } from "@/modules/automation/labels";
import { canManageAutomation, canViewAutomation, reminderHistory, ruleSettings, type ReminderHistoryItem } from "@/modules/automation/service";

/** Reminder rules and what they sent (manager portal, organization-wide staff). */
export async function AutomationScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canViewAutomation(context)) notFound();
  const canManage = canManageAutomation(context);
  const { settings, history } = await inWorkspace(context, async (tx) => ({
    settings: await ruleSettings(tx, context.organization.id),
    history: await reminderHistory(tx, context),
  }));
  const rules: RuleRow[] = settings.map((setting) => ({ ...setting, label: AUTOMATION_RULE_LABELS[setting.rule] }));
  const base = portalBase(slug, "manager");
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  return (
    <>
      <PageHeader title="Automation" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Automation" }]} />
      <Card title="Rules" icon={<AlarmClock size={16} aria-hidden="true" />} padded={canManage}>
        {canManage ? (
          <RulesForm orgSlug={slug} rules={rules} />
        ) : (
          <DataTable<RuleRow>
            caption="Rules"
            rows={rules}
            rowKey={(row) => row.rule}
            columns={[
              { key: "rule", header: "Rule", render: (row) => <span className="dw-table__primary">{row.label}</span> },
              { key: "days", header: "Days", render: (row) => row.days },
              { key: "on", header: "Status", render: (row) => (row.enabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>) },
            ]}
          />
        )}
      </Card>
      <Card
        title={`History (${history.length})`}
        icon={<History size={16} aria-hidden="true" />}
        padded={history.length === 0}
        footer={canManage ? <RunForm orgSlug={slug} /> : undefined}
      >
        {history.length === 0 ? (
          <EmptyState title="No Reminders" />
        ) : (
          <DataTable<ReminderHistoryItem>
            caption="History"
            rows={history}
            rowKey={(item) => item.id}
            columns={[
              { key: "when", header: "Sent", render: (item) => <span className="dw-nowrap">{when.format(item.sentAt)}</span> },
              { key: "rule", header: "Rule", render: (item) => AUTOMATION_RULE_LABELS[item.rule] },
              { key: "record", header: "Record", render: (item) => <span className="dw-table__primary">{item.label}</span> },
              { key: "recipient", header: "Recipient", render: (item) => item.recipientName ?? "Former Member" },
            ]}
          />
        )}
      </Card>
    </>
  );
}
