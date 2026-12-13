import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardCheck, FileText, History, Scale } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { DecisionForm, RespondForm, WithdrawForm } from "@/components/finance/ApprovalActions";
import { ApprovalStatusBadge } from "@/components/finance/QuoteBadges";
import { QuoteCompareTable } from "@/components/finance/QuoteCompareScreen";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { WarrantyDetail } from "@/components/assets/WarrantyDetail";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { accessBasis } from "@/server/authz/policy";
import { APPROVAL_ACTION_LABELS } from "@/modules/finance/labels";
import { centsToDecimal, formatMoney } from "@/modules/finance/money";
import { coveringWarranties } from "@/modules/assets/service";
import { getApproval } from "@/modules/finance/approvals";
import { quotesForWorkOrder } from "@/modules/finance/quotes";
import { CATEGORY_LABELS, PRIORITY_LABELS, label } from "@/modules/maintenance/labels";

/** One approval request with the quotes behind it (manager and landlord portals). */
export async function ApprovalDetailScreen({ slug, portal, approvalId }: { slug: string; portal: "manager" | "landlord"; approvalId: string }) {
  const { context } = await requirePortal(slug, portal);
  const data = await inWorkspace(context, async (tx) => {
    const approval = await getApproval(tx, context, approvalId);
    if (!approval) return null;
    const quotes = await quotesForWorkOrder(tx, context, { id: approval.workOrderId, propertyId: approval.propertyId });
    const warranties = await coveringWarranties(tx, context, approval.propertyId, [approval.workOrderId]);
    return { approval, quotes, warranties };
  });
  if (!data) notFound();
  const { approval, quotes, warranties } = data;

  const base = portalBase(slug, portal);
  const staff = portal === "manager" && accessBasis(context, "work_order.view", { kind: "property", propertyId: approval.propertyId }) === "staff";
  const workOrderPath = `${base}/work-orders/${approval.workOrderId}`;
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  const place = approval.unitNumber ? `${approval.propertyName}, Unit ${approval.unitNumber}` : approval.propertyName;
  const priced = quotes.filter((quote) => quote.latest);

  return (
    <>
      <PageHeader
        title={approval.workOrderTitle}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Approvals", href: `${base}/approvals` }, { label: approval.workOrderTitle }]}
        actions={<ApprovalStatusBadge status={approval.status} />}
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title="Request" icon={<ClipboardCheck size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <dl className="dw-details">
                {approval.changeOrder ? (
                  <div>
                    <dt>Change</dt>
                    <dd>{`Change ${approval.changeOrder.number}`}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Amount</dt>
                  <dd>{formatMoney(approval.amount, approval.currency)}</dd>
                </div>
                {approval.changeOrder ? (
                  <>
                    <div>
                      <dt>Authorized</dt>
                      <dd>{approval.authorizedTotal === null ? "Unpriced" : formatMoney(approval.authorizedTotal, approval.currency)}</dd>
                    </div>
                    <div>
                      <dt>New Total</dt>
                      <dd>{formatMoney((approval.authorizedTotal ?? 0) + approval.amount, approval.currency)}</dd>
                    </div>
                  </>
                ) : null}
                <div>
                  <dt>Work Order</dt>
                  <dd>{staff ? <Link href={workOrderPath}>{approval.workOrderTitle}</Link> : approval.workOrderTitle}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{place}</dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{label(CATEGORY_LABELS, approval.workOrderCategory)}</dd>
                </div>
                <div>
                  <dt>Priority</dt>
                  <dd>{label(PRIORITY_LABELS, approval.workOrderPriority)}</dd>
                </div>
                <WarrantyDetail warranties={warranties} />
                {approval.quoteReference ? (
                  <div>
                    <dt>Quote</dt>
                    <dd>
                      {staff && approval.quoteId ? (
                        <Link href={`${workOrderPath}/quotes/${approval.quoteId}`}>{`${approval.quoteReference} v${approval.quoteVersion}`}</Link>
                      ) : (
                        `${approval.quoteReference} v${approval.quoteVersion}`
                      )}
                    </dd>
                  </div>
                ) : null}
                {approval.contractorName ? (
                  <div>
                    <dt>Contractor</dt>
                    <dd>{approval.contractorName}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Requested</dt>
                  <dd>{[approval.requestedByName, dateTime.format(approval.requestedAt)].filter(Boolean).join(" · ")}</dd>
                </div>
                {approval.dueOn ? (
                  <div>
                    <dt>Due Date</dt>
                    <dd>{formatDay(approval.dueOn)}</dd>
                  </div>
                ) : null}
              </dl>
              {approval.changeOrder ? (
                <div className="dw-field">
                  <span className="dw-field__label">Scope</span>
                  <div className="dw-text-block">{approval.changeOrder.scope}</div>
                </div>
              ) : null}
              <div className="dw-field">
                <span className="dw-field__label">Description</span>
                <div className="dw-text-block">{approval.workOrderDescription}</div>
              </div>
            </div>
          </Card>

          {priced.length > 0 && !approval.changeOrder ? (
            <Card title={`Quotes (${priced.length})`} icon={<FileText size={16} aria-hidden="true" />} padded={false}>
              <QuoteCompareTable quotes={quotes} quoteHref={staff ? (id) => `${workOrderPath}/quotes/${id}` : undefined} />
            </Card>
          ) : null}

          <Card title="History" icon={<History size={16} aria-hidden="true" />}>
            <ol className="dw-timeline" aria-label="History">
              {approval.entries.map((entry) => (
                <li key={entry.id} className="dw-timeline__item">
                  <span className="dw-timeline__marker" aria-hidden="true" />
                  <div className="dw-timeline__content">
                    <span className="dw-timeline__title">
                      {entry.approvedAmount === null ? APPROVAL_ACTION_LABELS[entry.action] : `${APPROVAL_ACTION_LABELS[entry.action]} · ${formatMoney(entry.approvedAmount, approval.currency)}`}
                    </span>
                    <span className="dw-timeline__time">{[entry.actorName, dateTime.format(entry.createdAt)].filter(Boolean).join(" · ")}</span>
                    {entry.conditions ? <div className="dw-text-block dw-timeline__body">{entry.conditions}</div> : null}
                    {entry.note ? <div className="dw-text-block dw-timeline__body">{entry.note}</div> : null}
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="dw-stack">
          {approval.canDecide || approval.canRespond || approval.canWithdraw ? (
            <Card title="Decision" icon={<Scale size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {approval.canDecide ? (
                  <DecisionForm
                    key={approval.rowVersion}
                    orgSlug={slug}
                    portal={portal}
                    approvalId={approval.id}
                    rowVersion={approval.rowVersion}
                    amount={centsToDecimal(approval.amount)}
                    withdrawRowVersion={approval.canWithdraw ? approval.rowVersion : undefined}
                  />
                ) : null}
                {approval.canRespond ? (
                  <RespondForm
                    key={`respond-${approval.rowVersion}`}
                    orgSlug={slug}
                    approvalId={approval.id}
                    rowVersion={approval.rowVersion}
                    withdrawRowVersion={approval.canWithdraw && !approval.canDecide ? approval.rowVersion : undefined}
                  />
                ) : null}
                {approval.canWithdraw && !approval.canDecide && !approval.canRespond ? (
                  <WithdrawForm key={`withdraw-${approval.rowVersion}`} orgSlug={slug} approvalId={approval.id} rowVersion={approval.rowVersion} />
                ) : null}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
