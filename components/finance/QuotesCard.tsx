import Link from "next/link";
import { FileText } from "lucide-react";
import { QuoteBadges } from "@/components/finance/QuoteBadges";
import { RequestQuoteForm } from "@/components/finance/QuoteActions";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { formatMoney } from "@/modules/finance/money";
import type { QuoteView } from "@/modules/finance/quotes";

/** Quotes on a work order (manager work order detail). */
export function QuotesCard({
  orgSlug,
  workOrderPath,
  workOrderId,
  quotes,
  contractors,
}: {
  orgSlug: string;
  workOrderPath: string;
  workOrderId: string;
  quotes: QuoteView[];
  /** Active contractors without a quote here; null when the caller can't request quotes now. */
  contractors: { id: string; name: string }[] | null;
}) {
  const priced = quotes.filter((quote) => quote.latest);
  return (
    <Card
      title={`Quotes (${quotes.length})`}
      icon={<FileText size={16} aria-hidden="true" />}
      actions={
        priced.length > 1 ? (
          <ButtonLink href={`${workOrderPath}/quotes/compare`} variant="secondary" size="small">
            Compare
          </ButtonLink>
        ) : undefined
      }
    >
      <div className="dw-stack">
        {quotes.length > 0 ? (
          <DataTable
            caption="Quotes"
            rows={quotes}
            rowKey={(quote) => quote.id}
            columns={[
              { key: "reference", header: "Quote", render: (quote) => <Link href={`${workOrderPath}/quotes/${quote.id}`}>{quote.reference}</Link> },
              { key: "contractor", header: "Contractor", render: (quote) => quote.contractorName },
              { key: "total", header: "Total", align: "right", render: (quote) => (quote.latest ? formatMoney(quote.latest.total, quote.latest.currency) : "–") },
              { key: "valid", header: "Valid Until", render: (quote) => formatDay(quote.latest?.validUntil ?? null) },
              { key: "status", header: "Status", render: (quote) => <QuoteBadges status={quote.status} expired={quote.latest?.expired} /> },
            ]}
          />
        ) : null}
        {contractors && contractors.length > 0 ? <RequestQuoteForm key={quotes.length} orgSlug={orgSlug} workOrderId={workOrderId} contractors={contractors} /> : null}
      </div>
    </Card>
  );
}

