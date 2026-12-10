import { notFound } from "next/navigation";
import { PiggyBank } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ReviseBudgetForm } from "@/components/finance/BudgetActions";
import { periodLabel } from "@/components/finance/BudgetMeter";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { getBudget } from "@/modules/finance/budgets";

/** Revises a budget's amounts with a reason (manager and landlord portals). */
export async function BudgetEditScreen({ slug, portal, budgetId }: { slug: string; portal: "manager" | "landlord"; budgetId: string }) {
  const { context } = await requirePortal(slug, portal);
  const budget = await inWorkspace(context, (tx) => getBudget(tx, context, budgetId));
  if (!budget?.canManage) notFound();
  const base = portalBase(slug, portal);
  const detailPath = `${base}/budgets/${budget.id}`;
  return (
    <>
      <PageHeader
        title="Edit Budget"
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: "Budgets", href: `${base}/budgets` },
          { label: `${budget.propertyName} · ${periodLabel(budget.periodStart, budget.periodEnd)}`, href: detailPath },
          { label: "Edit Budget" },
        ]}
      />
      <Card title={budget.propertyName} icon={<PiggyBank size={16} aria-hidden="true" />}>
        <ReviseBudgetForm
          orgSlug={slug}
          portal={portal}
          budgetId={budget.id}
          rowVersion={budget.rowVersion}
          amounts={budget.amounts}
          currency={budget.currency}
          cancelHref={detailPath}
        />
      </Card>
    </>
  );
}
