import Link from "next/link";
import { notFound } from "next/navigation";
import { Receipt } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { InvoiceStatusBadge } from "@/components/finance/QuoteBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere } from "@/server/authz/policy";
import { formatMoney } from "@/modules/finance/money";
import { listInvoices, type InvoiceListItem } from "@/modules/finance/invoices";

/** Contractor invoices (manager and landlord portals). */
export async function InvoicesScreen({ slug, portal, view }: { slug: string; portal: "manager" | "landlord"; view?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!holdsAnywhere(context, "invoice.view")) notFound();
  const showAll = view === "all";
  const items = await inWorkspace(context, (tx) => listInvoices(tx, context, { open: !showAll }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/invoices`;
  return (
    <>
      <PageHeader title="Invoices" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Invoices" }]} />
      <TabLinks
        label="Invoice Views"
        tabs={[
          { href: listPath, label: "Open", active: !showAll },
          { href: `${listPath}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card title={`${showAll ? "All Invoices" : "Open Invoices"} (${items.length})`} icon={<Receipt size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={showAll ? "No Invoices" : "No Open Invoices"} />
        ) : (
          <DataTable<InvoiceListItem>
            caption="Invoices"
            rows={items}
            rowKey={(item) => item.id}
            columns={[
              {
                key: "invoice",
                header: "Invoice",
                render: (item) => (
                  <>
                    <Link href={`${listPath}/${item.id}`} className="dw-table__primary">
                      {item.contractorName}
                    </Link>
                    <span className="dw-table__secondary">{`${item.reference} · ${item.externalReference}`}</span>
                  </>
                ),
              },
              { key: "property", header: "Property", render: (item) => item.propertyName },
              { key: "date", header: "Date", render: (item) => formatDay(item.invoiceDate) },
              {
                key: "due",
                header: "Due",
                render: (item) => (
                  <span className="dw-inline">
                    {formatDay(item.dueOn)}
                    {item.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                  </span>
                ),
              },
              { key: "total", header: "Total", align: "right", render: (item) => formatMoney(item.total, item.currency) },
              { key: "balance", header: "Balance", align: "right", render: (item) => (item.status === "voided" ? "–" : formatMoney(item.outstanding, item.currency)) },
              { key: "status", header: "Status", render: (item) => <InvoiceStatusBadge status={item.status} total={item.total} outstanding={item.outstanding} /> },
            ]}
          />
        )}
      </Card>
    </>
  );
}
