import Link from "next/link";
import { notFound } from "next/navigation";
import { FileText } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { ContractorQuoteBadge } from "@/components/finance/QuoteBadges";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canViewQuoteRequests, listQuoteRequests, type QuoteRequestItem } from "@/modules/finance/contractor-work";
import { formatMoney } from "@/modules/finance/money";

/** Quote requests sent to the company. */
export async function QuotesScreen({ slug, view }: { slug: string; view?: string }) {
  const { context } = await requirePortal(slug, "contractor");
  if (!canViewQuoteRequests(context)) notFound();
  const showAll = view === "all";
  const items = await inWorkspace(context, (tx) => listQuoteRequests(tx, context, showAll ? "all" : "open"));
  const base = `${portalBase(slug, "contractor")}/quotes`;
  return (
    <>
      <PageHeader title="Quotes" />
      <TabLinks
        label="Quote Views"
        tabs={[
          { href: base, label: "Open", active: !showAll },
          { href: `${base}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card title={`${showAll ? "All Quotes" : "Open Quotes"} (${items.length})`} icon={<FileText size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={showAll ? "No Quotes" : "No Open Quotes"} />
        ) : (
          <DataTable<QuoteRequestItem>
            caption="Quotes"
            rows={items}
            rowKey={(item) => item.id}
            columns={[
              {
                key: "quote",
                header: "Quote",
                render: (item) => (
                  <div>
                    <Link className="dw-table__primary" href={`${base}/${item.id}`}>
                      {item.title}
                    </Link>
                    <span className="dw-table__secondary">
                      {[item.reference, item.propertyName, item.unitNumber ? `Unit ${item.unitNumber}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                ),
              },
              { key: "status", header: "Status", render: (item) => <ContractorQuoteBadge status={item.status} /> },
              { key: "due", header: "Due", render: (item) => <span className="dw-nowrap">{formatDay(item.dueOn)}</span> },
              {
                key: "total",
                header: "Total",
                align: "right",
                render: (item) => (item.latestTotal === null ? "–" : formatMoney(item.latestTotal, item.currency)),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
