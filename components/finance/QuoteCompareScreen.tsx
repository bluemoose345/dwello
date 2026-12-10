import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { QuoteBadges } from "@/components/finance/QuoteBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { MONEY_FIELD_LABELS } from "@/modules/finance/labels";
import { formatMoney } from "@/modules/finance/money";
import { MONEY_FIELDS } from "@/modules/finance/schema";
import { signed, workOrderQuotes, type QuoteVersionView, type QuoteView } from "@/modules/finance/quotes";

type Priced = QuoteView & { latest: QuoteVersionView };

/** Quotes on one work order side by side: one column per quote, one row per term. */
export async function QuoteCompareScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "manager");
  const data = await inWorkspace(context, (tx) => workOrderQuotes(tx, context, workOrderId));
  if (!data) notFound();
  const quotes = data.quotes.filter((quote): quote is Priced => quote.latest !== null);
  const base = portalBase(slug, "manager");
  const workOrderPath = `${base}/work-orders/${data.workOrder.id}`;

  const contenders = quotes.filter((quote) => quote.status !== "declined" && !(quote.latest.expired && quote.status === "received"));
  const lowest = contenders.length > 1 ? Math.min(...contenders.map((quote) => quote.latest.total)) : null;

  const rows: { label: string; render: (quote: Priced) => ReactNode }[] = [
    { label: "Status", render: (quote) => <QuoteBadges status={quote.status} expired={quote.latest.expired} /> },
    { label: "Version", render: (quote) => quote.latest.version },
    { label: "Received", render: (quote) => formatDay(quote.latest.receivedOn) },
    { label: "Valid Until", render: (quote) => formatDay(quote.latest.validUntil) },
    ...MONEY_FIELDS.map((field) => ({
      label: MONEY_FIELD_LABELS[field],
      render: (quote: Priced) => formatMoney(signed(field, quote.latest.amounts[field]), quote.latest.currency),
    })),
    {
      label: "Total",
      render: (quote) => (
        <span className="dw-inline">
          <strong>{formatMoney(quote.latest.total, quote.latest.currency)}</strong>
          {lowest !== null && quote.latest.total === lowest && contenders.includes(quote) ? <Badge tone="success">Lowest</Badge> : null}
        </span>
      ),
    },
    { label: "Start Date", render: (quote) => formatDay(quote.latest.estimatedStart) },
    { label: "Duration", render: (quote) => quote.latest.duration ?? "–" },
    { label: "Warranty", render: (quote) => quote.latest.warranty ?? "–" },
    { label: "Scope", render: (quote) => quote.latest.scope },
    { label: "Exclusions", render: (quote) => quote.latest.exclusions ?? "–" },
  ];

  return (
    <>
      <PageHeader
        title="Compare Quotes"
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: "Work Orders", href: `${base}/work-orders` },
          { label: data.workOrder.reference, href: workOrderPath },
          { label: "Compare" },
        ]}
      />
      <Card padded={false}>
        <div className="dw-table-wrap">
          <table className="dw-table dw-table--compare">
            <caption className="dw-visually-hidden">Quotes</caption>
            <thead>
              <tr>
                <td />
                {quotes.map((quote) => (
                  <th key={quote.id} scope="col">
                    <Link href={`${workOrderPath}/quotes/${quote.id}`} className="dw-table__primary">
                      {quote.contractorName}
                    </Link>
                    <span className="dw-table__secondary">{quote.reference}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  {quotes.map((quote) => (
                    <td key={quote.id} className={row.label === "Scope" || row.label === "Exclusions" ? "dw-table__text" : undefined}>
                      {row.render(quote)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
