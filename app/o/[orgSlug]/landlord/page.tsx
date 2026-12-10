import type { Metadata } from "next";
import { AlarmClock, Building2, CalendarCheck, ClipboardCheck, ClipboardList, Gauge, PiggyBank, Receipt, Wallet } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PropertyTable } from "@/components/portfolio/PropertyTable";
import { ApprovalTable } from "@/components/finance/ApprovalsScreen";
import { BudgetTable } from "@/components/finance/BudgetsScreen";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { OpenRequestsCard } from "@/components/maintenance/OpenRequestsCard";
import { WorkOrderTable } from "@/components/maintenance/WorkOrderTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere } from "@/server/authz/policy";
import { listApprovals } from "@/modules/finance/approvals";
import { listBudgets } from "@/modules/finance/budgets";
import { invoiceTotals } from "@/modules/finance/invoices";
import { formatMoney } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import { listRequests, requestSummary } from "@/modules/maintenance/requests";
import { listWorkOrders, workOrderSummary } from "@/modules/maintenance/work-orders";
import { listProperties, type PropertyView } from "@/modules/portfolio/service";

export const metadata: Metadata = { title: "Dashboard" };

const percent = (part: number, whole: number) => (whole > 0 ? `${Math.round((part * 100) / whole)}%` : "–");

/**
 * Owner dashboard (spec 7): what needs a decision, open and overdue work,
 * on-time completion, this year's spend, what is still owed and budget use,
 * across the owner's own properties only.
 */
export default async function LandlordDashboard({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context } = await requirePortal(orgSlug, "landlord");
  const sees = {
    requests: holdsAnywhere(context, "request.view"),
    workOrders: holdsAnywhere(context, "work_order.view"),
    approvals: holdsAnywhere(context, "approval.view"),
    invoices: holdsAnywhere(context, "invoice.view"),
    budgets: holdsAnywhere(context, "budget.view"),
  };
  const today = localToday(context.organization.timezone);
  const year = today.slice(0, 4);
  const data = await inWorkspace(context, async (tx) => ({
    page: await listProperties(tx, context, { limit: 10 }),
    requests: sees.requests ? await listRequests(tx, context, { limit: 5 }) : [],
    requestCounts: sees.requests ? await requestSummary(tx, context) : null,
    workOrders: sees.workOrders ? await listWorkOrders(tx, context, { limit: 5, owners: true }) : [],
    workOrderCounts: sees.workOrders ? await workOrderSummary(tx, context, { owners: true }) : null,
    approvals: sees.approvals ? await listApprovals(tx, context, { open: true }) : [],
    totals: sees.invoices ? await invoiceTotals(tx, context, { from: `${year}-01-01`, to: `${year}-12-31` }) : null,
    budgets: sees.budgets ? await listBudgets(tx, context, { current: true }) : [],
  }));
  const properties = data.page.items.filter((item): item is PropertyView => item.basis !== "occupant");
  const base = portalBase(orgSlug, "landlord");
  const money = (cents: number) => formatMoney(cents, context.organization.currency);
  const counts = data.workOrderCounts;
  const budgeted = data.budgets.reduce((sum, item) => sum + item.budget, 0);
  const used = data.budgets.reduce((sum, item) => sum + item.spent + item.committed, 0);
  const viewAll = (href: string) => (
    <ButtonLink href={href} variant="quiet" size="small">
      View All
    </ButtonLink>
  );

  return (
    <>
      <PageHeader title="Dashboard" />
      <section className="dw-grid dw-grid--4" aria-label="Maintenance Summary">
        <Kpi icon={<ClipboardCheck size={19} />} value={data.approvals.length} label="Pending Approvals" tone={data.approvals.length > 0 ? "danger" : undefined} />
        <Kpi icon={<ClipboardList size={19} />} value={counts?.open ?? 0} label="Open Work Orders" />
        <Kpi icon={<AlarmClock size={19} />} value={counts?.overdue ?? 0} label="Overdue" tone={counts && counts.overdue > 0 ? "danger" : undefined} />
        <Kpi icon={<CalendarCheck size={19} />} value={counts ? percent(counts.completedOnTime, counts.completedWithTarget) : "–"} label="On Time" />
      </section>
      {data.totals ? (
        <section className="dw-grid dw-grid--4" aria-label="Spending Summary">
          <Kpi icon={<Receipt size={19} />} value={money(data.totals.invoiced)} label="Spent This Year" />
          <Kpi icon={<Wallet size={19} />} value={money(data.totals.outstanding)} label="Outstanding" />
          <Kpi icon={<PiggyBank size={19} />} value={budgeted > 0 ? money(budgeted) : "–"} label="Budget" />
          <Kpi icon={<Gauge size={19} />} value={percent(used, budgeted)} label="Budget Used" tone={budgeted > 0 && used > budgeted ? "danger" : undefined} />
        </section>
      ) : null}

      {data.approvals.length > 0 ? (
        <Card title={`Pending Approvals (${data.approvals.length})`} icon={<ClipboardCheck size={16} aria-hidden="true" />} padded={false} actions={viewAll(`${base}/approvals`)}>
          <ApprovalTable items={data.approvals.slice(0, 5)} listPath={`${base}/approvals`} />
        </Card>
      ) : null}

      {counts && counts.open > 0 ? (
        <Card title={`Open Work Orders (${counts.open})`} icon={<ClipboardList size={16} aria-hidden="true" />} padded={false} actions={viewAll(`${base}/work-orders`)}>
          <WorkOrderTable workOrders={data.workOrders} basePath={`${base}/work-orders`} />
        </Card>
      ) : null}

      {data.budgets.length > 0 ? (
        <Card title={`Current Budgets (${data.budgets.length})`} icon={<PiggyBank size={16} aria-hidden="true" />} padded={false} actions={viewAll(`${base}/budgets`)}>
          <BudgetTable items={data.budgets} listPath={`${base}/budgets`} />
        </Card>
      ) : null}

      {data.requestCounts ? (
        <OpenRequestsCard requests={data.requests} total={data.requestCounts.open} requestsPath={`${base}/requests`} timezone={context.organization.timezone} />
      ) : null}

      <Card title="My Properties" icon={<Building2 size={16} aria-hidden="true" />} padded={properties.length === 0}>
        {properties.length === 0 ? <EmptyState title="No Properties" /> : <PropertyTable properties={properties} basePath={`${base}/properties`} />}
      </Card>
    </>
  );
}
