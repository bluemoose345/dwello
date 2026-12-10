import Link from "next/link";
import { notFound } from "next/navigation";
import { PiggyBank } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { BudgetMeter, periodLabel } from "@/components/finance/BudgetMeter";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere } from "@/server/authz/policy";
import { formatMoney } from "@/modules/finance/money";
import { budgetProperties, listBudgets, type BudgetListItem } from "@/modules/finance/budgets";

/** Remaining, flagged once spend and commitments pass the budget. */
export function Remaining({ cents, currency }: { cents: number; currency: string }) {
  return cents < 0 ? <Badge tone="danger">{formatMoney(cents, currency)}</Badge> : <>{formatMoney(cents, currency)}</>;
}

/** Property budgets with spend (manager and landlord portals). */
export async function BudgetsScreen({ slug, portal, view }: { slug: string; portal: "manager" | "landlord"; view?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!holdsAnywhere(context, "budget.view")) notFound();
  const showAll = view === "all";
  const { items, canCreate } = await inWorkspace(context, async (tx) => ({
    items: await listBudgets(tx, context, { current: !showAll }),
    canCreate: holdsAnywhere(context, "budget.manage") && (await budgetProperties(tx, context)).length > 0,
  }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/budgets`;
  return (
    <>
      <PageHeader
        title="Budgets"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Budgets" }]}
        actions={canCreate ? <ButtonLink href={`${listPath}/new`}>New Budget</ButtonLink> : undefined}
      />
      <TabLinks
        label="Budget Views"
        tabs={[
          { href: listPath, label: "Current", active: !showAll },
          { href: `${listPath}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card
        title={`${showAll ? "All Budgets" : "Current Budgets"} (${items.length})`}
        icon={<PiggyBank size={16} aria-hidden="true" />}
        padded={items.length === 0}
      >
        {items.length === 0 ? <EmptyState title={showAll ? "No Budgets" : "No Current Budgets"} /> : <BudgetTable items={items} listPath={listPath} />}
      </Card>
    </>
  );
}

/** Budgets with property, period, amounts and the Used bar. */
export function BudgetTable({ items, listPath }: { items: BudgetListItem[]; listPath: string }) {
  return (
    <DataTable<BudgetListItem>
      caption="Budgets"
      rows={items}
      rowKey={(item) => item.id}
      columns={[
        {
          key: "property",
          header: "Property",
          render: (item) => (
            <>
              <Link href={`${listPath}/${item.id}`} className="dw-table__primary">
                {item.propertyName}
              </Link>
              <span className="dw-table__secondary">{periodLabel(item.periodStart, item.periodEnd)}</span>
            </>
          ),
        },
        {
          key: "budget",
          header: "Budget",
          align: "right",
          render: (item) => formatMoney(item.budget, item.currency),
        },
        {
          key: "spent",
          header: "Spent",
          align: "right",
          render: (item) => formatMoney(item.spent, item.currency),
        },
        {
          key: "committed",
          header: "Committed",
          align: "right",
          render: (item) => formatMoney(item.committed, item.currency),
        },
        {
          key: "remaining",
          header: "Remaining",
          align: "right",
          render: (item) => <Remaining cents={item.remaining} currency={item.currency} />,
        },
        {
          key: "used",
          header: "Used",
          render: (item) => <BudgetMeter usage={item} />,
        },
      ]}
    />
  );
}
