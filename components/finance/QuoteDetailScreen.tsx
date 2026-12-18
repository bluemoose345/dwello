import { notFound } from "next/navigation";
import { FileText, History, Scale } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { QuoteBadges } from "@/components/finance/QuoteBadges";
import { QuoteDecisionForm, QuoteVersionForm } from "@/components/finance/QuoteActions";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { DocumentsCard } from "@/components/documents/DocumentsCard";
import { listDocuments, staffOn } from "@/modules/documents/service";
import { MONEY_FIELD_LABELS } from "@/modules/finance/labels";
import { formatMoney } from "@/modules/finance/money";
import { MONEY_FIELDS } from "@/modules/finance/schema";
import { getQuote, localToday, signed, type QuoteVersionView } from "@/modules/finance/quotes";

/** Itemized amounts and total of one quote version. */
export function QuoteAmounts({ version }: { version: QuoteVersionView }) {
  return (
    <dl className="dw-amounts">
      {MONEY_FIELDS.filter((field) => version.amounts[field] !== 0).map((field) => (
        <div key={field}>
          <dt>{MONEY_FIELD_LABELS[field]}</dt>
          <dd>{formatMoney(signed(field, version.amounts[field]), version.currency)}</dd>
        </div>
      ))}
      <div className="dw-amounts__total">
        <dt>Total</dt>
        <dd>{formatMoney(version.total, version.currency)}</dd>
      </div>
    </dl>
  );
}

export async function QuoteDetailScreen({ slug, workOrderId, quoteId }: { slug: string; workOrderId: string; quoteId: string }) {
  const { context } = await requirePortal(slug, "manager");
  const data = await inWorkspace(context, async (tx) => {
    const quote = await getQuote(tx, context, quoteId);
    if (!quote) return null;
    return { quote, documents: await listDocuments(tx, context, { viewer: "staff", target: { kind: "quote", id: quote.id } }) };
  });
  if (!data || data.quote.workOrder.id !== workOrderId) notFound();
  const { quote, documents } = data;

  const base = portalBase(slug, "manager");
  const workOrderPath = `${base}/work-orders/${quote.workOrder.id}`;
  const timezone = context.organization.timezone;
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const latest = quote.latest;
  const open = quote.status === "requested" || quote.status === "received";
  const canChange = quote.canManage && open;

  return (
    <>
      <PageHeader
        title={quote.contractorName}
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: "Work Orders", href: `${base}/work-orders` },
          { label: quote.workOrder.title, href: workOrderPath },
          { label: quote.contractorName },
        ]}
        actions={<QuoteBadges status={quote.status} expired={latest?.expired} />}
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          {latest ? (
            <Card title={quote.versions.length > 1 ? `Quote · Version ${latest.version}` : "Quote"} icon={<FileText size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                <dl className="dw-details">
                  <div>
                    <dt>Received</dt>
                    <dd>{formatDay(latest.receivedOn)}</dd>
                  </div>
                  <div>
                    <dt>Valid Until</dt>
                    <dd>
                      {formatDay(latest.validUntil)} {latest.expired && open ? <Badge tone="warning">Expired</Badge> : null}
                    </dd>
                  </div>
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
                {canChange ? (
                  <QuoteVersionForm key={latest.id} orgSlug={slug} quoteId={quote.id} latest={latest} today={localToday(timezone)} currency={context.organization.currency} />
                ) : null}
              </div>
            </Card>
          ) : canChange ? (
            <Card title="Record Quote" icon={<FileText size={16} aria-hidden="true" />}>
              <QuoteVersionForm orgSlug={slug} quoteId={quote.id} latest={null} today={localToday(timezone)} currency={context.organization.currency} />
            </Card>
          ) : null}

          <DocumentsCard
            orgSlug={slug}
            items={documents}
            target={{ kind: "quote", id: quote.id }}
            canUpload={staffOn(context, "document.manage", quote.workOrder.propertyId)}
            defaultCategory="quote"
            timezone={timezone}
          />

          {quote.versions.length > 1 ? (
            <Card title={`Versions (${quote.versions.length})`} icon={<History size={16} aria-hidden="true" />}>
              <DataTable
                caption="Versions"
                rows={quote.versions}
                rowKey={(version) => version.id}
                columns={[
                  { key: "version", header: "Version", render: (version) => `Version ${version.version}` },
                  { key: "received", header: "Received", render: (version) => formatDay(version.receivedOn) },
                  { key: "total", header: "Total", align: "right", render: (version) => formatMoney(version.total, version.currency) },
                  { key: "by", header: "Recorded By", render: (version) => [version.createdByName, dateTime.format(version.createdAt)].filter(Boolean).join(" · ") },
                ]}
              />
            </Card>
          ) : null}
        </div>

        <div className="dw-stack">
          <Card title="Decision" icon={<Scale size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <dl className="dw-details">
                <div>
                  <dt>Requested</dt>
                  <dd>{dateTime.format(quote.requestedAt)}</dd>
                </div>
                {quote.dueOn ? (
                  <div>
                    <dt>Due Date</dt>
                    <dd>{formatDay(quote.dueOn)}</dd>
                  </div>
                ) : null}
                {quote.decidedAt ? (
                  <div>
                    <dt>Decided</dt>
                    <dd>{[quote.decidedByName, dateTime.format(quote.decidedAt)].filter(Boolean).join(" · ")}</dd>
                  </div>
                ) : null}
              </dl>
              {quote.decisionNote ? (
                <div className="dw-field">
                  <span className="dw-field__label">Reason</span>
                  <div className="dw-text-block">{quote.decisionNote}</div>
                </div>
              ) : null}
              {canChange ? (
                <QuoteDecisionForm
                  key={quote.rowVersion}
                  orgSlug={slug}
                  quoteId={quote.id}
                  versionId={quote.status === "received" && latest && !latest.expired ? latest.id : null}
                  rowVersion={quote.rowVersion}
                />
              ) : null}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
