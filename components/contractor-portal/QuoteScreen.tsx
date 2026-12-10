import { notFound } from "next/navigation";
import { ClipboardList, FileText } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { QuoteVersionForm } from "@/components/finance/QuoteActions";
import { ContractorQuoteBadge } from "@/components/finance/QuoteBadges";
import { QuoteAmounts } from "@/components/finance/QuoteDetailScreen";
import { Card } from "@/components/ui/Card";
import { submitQuoteAction } from "@/app/o/[orgSlug]/contractor/actions";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { CATEGORY_LABELS, label } from "@/modules/maintenance/labels";
import { getContractorQuote } from "@/modules/finance/contractor-work";

/** One quote request: the work, the company's latest figures, and the form to send or revise them. */
export async function QuoteScreen({ slug, quoteId }: { slug: string; quoteId: string }) {
  const { context } = await requirePortal(slug, "contractor");
  const quote = await inWorkspace(context, (tx) => getContractorQuote(tx, context, quoteId));
  if (!quote) notFound();
  const base = portalBase(slug, "contractor");
  const latest = quote.versions[0] ?? null;

  return (
    <>
      <PageHeader
        title={quote.title}
        breadcrumbs={[{ label: "Quotes", href: `${base}/quotes` }, { label: quote.reference }]}
        actions={<ContractorQuoteBadge status={quote.status} />}
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          {latest ? (
            <Card title={quote.versions.length > 1 ? `Quote · Version ${latest.version}` : "Quote"} icon={<FileText size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                <dl className="dw-details">
                  <div>
                    <dt>Sent</dt>
                    <dd>{formatDay(latest.receivedOn)}</dd>
                  </div>
                  {latest.validUntil ? (
                    <div>
                      <dt>Valid Until</dt>
                      <dd>{formatDay(latest.validUntil)}</dd>
                    </div>
                  ) : null}
                  {latest.externalReference ? (
                    <div>
                      <dt>Quote Number</dt>
                      <dd>{latest.externalReference}</dd>
                    </div>
                  ) : null}
                  {latest.estimatedStart ? (
                    <div>
                      <dt>Start Date</dt>
                      <dd>{formatDay(latest.estimatedStart)}</dd>
                    </div>
                  ) : null}
                  {latest.duration ? (
                    <div>
                      <dt>Duration</dt>
                      <dd>{latest.duration}</dd>
                    </div>
                  ) : null}
                  {latest.warranty ? (
                    <div>
                      <dt>Warranty</dt>
                      <dd>{latest.warranty}</dd>
                    </div>
                  ) : null}
                </dl>
                <QuoteAmounts version={latest} />
                <div className="dw-field">
                  <span className="dw-field__label">Scope</span>
                  <div className="dw-text-block">{latest.scope}</div>
                </div>
                {latest.exclusions ? (
                  <div className="dw-field">
                    <span className="dw-field__label">Exclusions</span>
                    <div className="dw-text-block">{latest.exclusions}</div>
                  </div>
                ) : null}
                {quote.open ? (
                  <QuoteVersionForm
                    key={latest.id}
                    orgSlug={slug}
                    quoteId={quote.id}
                    latest={latest}
                    today={quote.today}
                    currency={quote.currency}
                    contractor
                    submit={submitQuoteAction}
                  />
                ) : null}
              </div>
            </Card>
          ) : quote.open ? (
            <Card title="Send Quote" icon={<FileText size={16} aria-hidden="true" />}>
              <QuoteVersionForm orgSlug={slug} quoteId={quote.id} latest={null} today={quote.today} currency={quote.currency} contractor submit={submitQuoteAction} />
            </Card>
          ) : null}
        </div>
        <Card title="Work" icon={<ClipboardList size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            <dl className="dw-details">
              <div>
                <dt>Address</dt>
                <dd>{quote.address}</dd>
              </div>
              {quote.unitNumber ? (
                <div>
                  <dt>Unit</dt>
                  <dd>{quote.unitNumber}</dd>
                </div>
              ) : null}
              <div>
                <dt>Category</dt>
                <dd>{label(CATEGORY_LABELS, quote.category)}</dd>
              </div>
              {quote.dueOn ? (
                <div>
                  <dt>Due</dt>
                  <dd>{formatDay(quote.dueOn)}</dd>
                </div>
              ) : null}
            </dl>
            <div className="dw-field">
              <span className="dw-field__label">Scope</span>
              <div className="dw-text-block">{quote.description}</div>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}
