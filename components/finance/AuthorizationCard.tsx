import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { AuthorizeForm } from "@/components/finance/ApprovalActions";
import { ApprovalStatusBadge } from "@/components/finance/QuoteBadges";
import { Card } from "@/components/ui/Card";
import { AUTHORIZATION_KIND_LABELS } from "@/modules/finance/labels";
import { formatMoney } from "@/modules/finance/money";
import type { ApprovalStatus, WorkOrderAuthorization } from "@/modules/finance/approvals";

/** What is authorized for a work order, and the way to authorize it or ask for approval. */
export function AuthorizationCard({
  orgSlug,
  basePath,
  workOrderId,
  rowVersion,
  data,
  currency,
  timezone,
}: {
  orgSlug: string;
  basePath: string;
  workOrderId: string;
  rowVersion: number;
  data: WorkOrderAuthorization;
  currency: string;
  timezone: string;
}) {
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const showForm = data.canAuthorize || data.canRequest;
  return (
    <Card title="Authorization" icon={<ShieldCheck size={16} aria-hidden="true" />}>
      <div className="dw-stack">
        <dl className="dw-details">
          <div>
            <dt>Authorized</dt>
            <dd>{data.total !== null ? formatMoney(data.total, currency) : data.authorized ? "Unpriced" : "–"}</dd>
          </div>
          <div>
            <dt>Approval Limit</dt>
            <dd>{data.limit === null ? "None" : formatMoney(data.limit, currency)}</dd>
          </div>
          {data.quote && !data.authorized ? (
            <div>
              <dt>Selected Quote</dt>
              <dd>{`${data.quote.reference} · ${formatMoney(data.quote.total, data.quote.currency)}`}</dd>
            </div>
          ) : null}
        </dl>
        {data.entries.length > 0 ? (
          <ul className="dw-list">
            {data.entries.map((entry) => (
              <li key={entry.id} className="dw-stack-sm">
                <div className="dw-between">
                  <strong>{AUTHORIZATION_KIND_LABELS[entry.kind]}</strong>
                  <span>{entry.amount === null ? "Unpriced" : formatMoney(entry.amount, entry.currency)}</span>
                </div>
                <span className="dw-muted">{[entry.changeOrderNumber ? `Change ${entry.changeOrderNumber}` : null, entry.approvalReference ?? entry.quoteReference, entry.authorizedByName, dateTime.format(entry.createdAt)].filter(Boolean).join(" · ")}</span>
                {entry.conditions ? <div className="dw-text-block">{entry.conditions}</div> : null}
                {entry.note ? <div className="dw-text-block">{entry.note}</div> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {data.open ? (
          <div className="dw-between">
            <Link href={`${basePath}/approvals/${data.open.id}`}>{data.open.reference}</Link>
            <ApprovalStatusBadge status={data.open.status as ApprovalStatus} />
          </div>
        ) : null}
        {showForm ? (
          <AuthorizeForm
            key={rowVersion}
            orgSlug={orgSlug}
            workOrderId={workOrderId}
            rowVersion={rowVersion}
            needsAmount={!data.quote}
            canAuthorize={data.canAuthorize}
            canRequest={data.canRequest}
          />
        ) : null}
      </div>
    </Card>
  );
}
