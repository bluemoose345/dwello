import { Badge } from "@/components/ui/Badge";
import { QUOTE_STATUS_LABELS, QUOTE_STATUS_TONES } from "@/modules/finance/labels";
import type { QuoteStatus } from "@/modules/finance/quotes";

export function QuoteStatusBadge({ status }: { status: QuoteStatus }) {
  return <Badge tone={QUOTE_STATUS_TONES[status]}>{QUOTE_STATUS_LABELS[status]}</Badge>;
}

/** Status, plus Expired while the latest version is past its Valid Until date and still open. */
export function QuoteBadges({ status, expired }: { status: QuoteStatus; expired?: boolean }) {
  return (
    <span className="dw-inline">
      <QuoteStatusBadge status={status} />
      {expired && (status === "received" || status === "requested") ? <Badge tone="warning">Expired</Badge> : null}
    </span>
  );
}
