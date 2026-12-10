import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardCheck } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ApprovalStatusBadge } from "@/components/finance/QuoteBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere } from "@/server/authz/policy";
import { formatMoney } from "@/modules/finance/money";
import { listApprovals, type ApprovalListItem } from "@/modules/finance/approvals";

/** Approval requests (manager and landlord portals). */
export async function ApprovalsScreen({ slug, portal, view }: { slug: string; portal: "manager" | "landlord"; view?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!holdsAnywhere(context, "approval.view")) notFound();
  const showAll = view === "all";
  const items = await inWorkspace(context, (tx) => listApprovals(tx, context, { open: !showAll }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/approvals`;
  return (
    <>
      <PageHeader title="Approvals" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Approvals" }]} />
      <TabLinks
        label="Approval Views"
        tabs={[
          { href: listPath, label: "Open", active: !showAll },
          { href: `${listPath}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card
        title={`${showAll ? "All Approvals" : "Open Approvals"} (${items.length})`}
        icon={<ClipboardCheck size={16} aria-hidden="true" />}
        padded={items.length === 0}
      >
        {items.length === 0 ? <EmptyState title={showAll ? "No Approvals" : "No Open Approvals"} /> : <ApprovalTable items={items} listPath={listPath} />}
      </Card>
    </>
  );
}

/** Approvals with work order, place, contractor, amount, due date and status. */
export function ApprovalTable({ items, listPath }: { items: ApprovalListItem[]; listPath: string }) {
  return (
    <DataTable<ApprovalListItem>
      caption="Approvals"
      rows={items}
      rowKey={(item) => item.id}
      columns={[
        {
          key: "approval",
          header: "Approval",
          render: (item) => (
            <>
              <Link href={`${listPath}/${item.id}`} className="dw-table__primary">
                {item.workOrderTitle}
              </Link>
              <span className="dw-table__secondary">{item.reference}</span>
            </>
          ),
        },
        {
          key: "property",
          header: "Property",
          render: (item) => (item.unitNumber ? `${item.propertyName}, Unit ${item.unitNumber}` : item.propertyName),
        },
        {
          key: "contractor",
          header: "Contractor",
          render: (item) => item.contractorName ?? "–",
        },
        {
          key: "amount",
          header: "Amount",
          align: "right",
          render: (item) => formatMoney(item.amount, item.currency),
        },
        { key: "due", header: "Due", render: (item) => formatDay(item.dueOn) },
        {
          key: "status",
          header: "Status",
          render: (item) => <ApprovalStatusBadge status={item.status} />,
        },
      ]}
    />
  );
}
