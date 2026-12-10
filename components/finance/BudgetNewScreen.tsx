import { notFound } from "next/navigation";
import { PiggyBank } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { BudgetForm } from "@/components/finance/BudgetActions";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { budgetProperties } from "@/modules/finance/budgets";
import { localToday } from "@/modules/finance/quotes";

/** Sets a property's budget for a period; defaults to the current calendar year. */
export async function BudgetNewScreen({ slug, portal }: { slug: string; portal: "manager" | "landlord" }) {
  const { context } = await requirePortal(slug, portal);
  const properties = await inWorkspace(context, (tx) => budgetProperties(tx, context));
  if (properties.length === 0) notFound();
  const base = portalBase(slug, portal);
  const year = localToday(context.organization.timezone).slice(0, 4);
  return (
    <>
      <PageHeader title="New Budget" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Budgets", href: `${base}/budgets` }, { label: "New Budget" }]} />
      <Card title="Budget" icon={<PiggyBank size={16} aria-hidden="true" />}>
        <BudgetForm orgSlug={slug} portal={portal} properties={properties} start={`${year}-01-01`} end={`${year}-12-31`} currency={context.organization.currency} />
      </Card>
    </>
  );
}
