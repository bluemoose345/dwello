import { Badge } from "@/components/ui/Badge";
import { APPROVAL_STATUS_LABELS, APPROVAL_STATUS_TONES, CONTRACTOR_QUOTE_LABELS, INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES, QUOTE_STATUS_LABELS, QUOTE_STATUS_TONES } from "@/modules/finance/labels";
import type { ApprovalStatus } from "@/modules/finance/approvals";
import type { InvoiceStatus } from "@/modules/finance/invoices";
import type { QuoteStatus } from "@/modules/finance/quotes";

export function QuoteStatusBadge({ status }: { status: QuoteStatus }) {
  return <Badge tone={QUOTE_STATUS_TONES[status]}>{QUOTE_STATUS_LABELS[status]}</Badge>;
}

/** Contractor portal: the company's own quote (Sent rather than Received). */
export function ContractorQuoteBadge({ status }: { status: QuoteStatus }) {
  return <Badge tone={QUOTE_STATUS_TONES[status]}>{CONTRACTOR_QUOTE_LABELS[status]}</Badge>;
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

export function ApprovalStatusBadge({ status }: { status: ApprovalStatus }) {
  return <Badge tone={APPROVAL_STATUS_TONES[status]}>{APPROVAL_STATUS_LABELS[status]}</Badge>;
}

/** Status, or Paid / Part Paid once a verified invoice has payments or credits against it. */
export function InvoiceStatusBadge({ status, total, outstanding }: { status: InvoiceStatus; total?: number; outstanding?: number }) {
  if (status === "verified" && total !== undefined && outstanding !== undefined) {
    if (outstanding <= 0) return <Badge tone="success">Paid</Badge>;
    if (outstanding < total) return <Badge tone="info">Part Paid</Badge>;
  }
  return <Badge tone={INVOICE_STATUS_TONES[status]}>{INVOICE_STATUS_LABELS[status]}</Badge>;
}
