import { notFound } from "next/navigation";
import { ClipboardCheck, History, PiggyBank, Receipt, Wallet } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { BudgetMeter, periodLabel } from "@/components/finance/BudgetMeter";
import { Remaining } from "@/components/finance/BudgetsScreen";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { CATEGORY_LABELS } from "@/modules/maintenance/labels";
import { formatMoney } from "@/modules/finance/money";
import { getBudget, type BudgetLineView } from "@/modules/finance/budgets";

/** One budget: totals, categories with spend, and its revisions (manager and landlord portals). */
export async function BudgetDetailScreen({ slug, portal, budgetId }: { slug: string; portal: "manager" | "landlord"; budgetId: string }) {
  const { context } = await requirePortal(slug, portal);
  const budget = await inWorkspace(context, (tx) => getBudget(tx, context, budgetId));
  if (!budget) notFound();
  const base = portalBase(slug, portal);
  const money = (cents: number) => formatMoney(cents, budget.currency);
  const period = periodLabel(budget.periodStart, budget.periodEnd);
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });

  return (
    <>
      <PageHeader
        title={budget.propertyName}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Budgets", href: `${base}/budgets` }, { label: period }]}
        actions={budget.canManage ? <ButtonLink href={`${base}/budgets/${budget.id}/edit`} variant="secondary">Edit Budget</ButtonLink> : undefined}
      />
      <div className="dw-stack">
        <div className="dw-grid dw-grid--4">
          <Kpi icon={<PiggyBank size={18} />} value={money(budget.budget)} label="Budget" />
          <Kpi icon={<Receipt size={18} />} value={money(budget.spent)} label="Spent" />
          <Kpi icon={<ClipboardCheck size={18} />} value={money(budget.committed)} label="Committed" />
          <Kpi icon={<Wallet size={18} />} value={money(budget.remaining)} label="Remaining" tone={budget.remaining < 0 ? "danger" : undefined} />
        </div>

        <Card title="Categories" icon={<PiggyBank size={16} aria-hidden="true" />} padded={budget.lines.length === 0}>
          {budget.lines.length === 0 ? (
            <EmptyState title="No Amounts" />
          ) : (
            <DataTable<BudgetLineView>
              caption="Categories"
              rows={budget.lines}
              rowKey={(line) => line.category}
              columns={[
                { key: "category", header: "Category", render: (line) => CATEGORY_LABELS[line.category] },
                { key: "budget", header: "Budget", align: "right", render: (line) => money(line.budget) },
                { key: "spent", header: "Spent", align: "right", render: (line) => money(line.spent) },
                { key: "committed", header: "Committed", align: "right", render: (line) => money(line.committed) },
                { key: "remaining", header: "Remaining", align: "right", render: (line) => <Remaining cents={line.remaining} currency={budget.currency} /> },
                { key: "used", header: "Used", render: (line) => <BudgetMeter usage={line} /> },
              ]}
            />
          )}
        </Card>

        <Card title="History" icon={<History size={16} aria-hidden="true" />}>
          <ol className="dw-timeline" aria-label="History">
            {budget.revisions.map((revision) => (
              <li key={revision.number} className="dw-timeline__item">
                <span className="dw-timeline__marker" aria-hidden="true" />
                <div className="dw-timeline__content">
                  <span className="dw-timeline__title">{revision.number === 1 ? `Created · ${money(revision.total)}` : `Revised · ${money(revision.total)}`}</span>
                  <span className="dw-timeline__time">{[revision.actorName, dateTime.format(revision.createdAt)].filter(Boolean).join(" · ")}</span>
                  {revision.changes.length > 0 ? (
                    <ul className="dw-list dw-timeline__body">
                      {revision.changes.map((change) => (
                        <li key={change.category}>{`${CATEGORY_LABELS[change.category]}: ${money(change.from)} → ${money(change.to)}`}</li>
                      ))}
                    </ul>
                  ) : null}
                  {revision.note ? <div className="dw-text-block dw-timeline__body">{revision.note}</div> : null}
                </div>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </>
  );
}
