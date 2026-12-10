import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardList, Files, History, ListChecks, Receipt, Scale, Wrench } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { InvoiceReviewForm, VoidInvoiceForm } from "@/components/finance/InvoiceActions";
import { BalanceCard, PaymentsCard } from "@/components/finance/PaymentsCard";
import { InvoiceStatusBadge } from "@/components/finance/QuoteBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { WarrantyDetail } from "@/components/assets/WarrantyDetail";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { DocumentsCard } from "@/components/documents/DocumentsCard";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { listDocuments, staffOn } from "@/modules/documents/service";
import { coveringWarranties } from "@/modules/assets/service";
import { INVOICE_CHECK_LABELS, INVOICE_LINE_KIND_LABELS, INVOICE_REVIEW_LABELS } from "@/modules/finance/labels";
import { formatMoney, formatQuantity } from "@/modules/finance/money";
import { getInvoice, type InvoiceAllocationView, type InvoiceLineView } from "@/modules/finance/invoices";
import { invoicePayments } from "@/modules/finance/payments";
import { localToday } from "@/modules/finance/quotes";

/** One invoice: lines, work orders and variance, checks and decisions (manager and landlord portals). */
export async function InvoiceDetailScreen({ slug, portal, invoiceId }: { slug: string; portal: "manager" | "landlord"; invoiceId: string }) {
  const { context } = await requirePortal(slug, portal);
  const found = await inWorkspace(context, async (tx) => {
    const invoice = await getInvoice(tx, context, invoiceId);
    if (!invoice) return null;
    const documents = await listDocuments(tx, context, { viewer: portal === "manager" ? "staff" : "owners", target: { kind: "invoice", id: invoice.id } });
    const warranties = await coveringWarranties(
      tx,
      context,
      invoice.propertyId,
      invoice.allocations.map((allocation) => allocation.workOrderId),
    );
    return { invoice, payments: await invoicePayments(tx, context, invoice), documents, warranties };
  });
  if (!found) notFound();
  const { invoice, payments, documents, warranties } = found;
  const base = portalBase(slug, portal);
  const staff = portal === "manager" && invoice.staff;
  const money = (cents: number) => formatMoney(cents, invoice.currency);
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  const canDecide = staff && (invoice.canVerify || invoice.canVoid);

  return (
    <>
      <PageHeader
        title={invoice.contractorName}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Invoices", href: `${base}/invoices` }, { label: invoice.reference }]}
        actions={<InvoiceStatusBadge status={invoice.status} total={invoice.total} outstanding={invoice.outstanding} />}
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title="Invoice" icon={<Receipt size={16} aria-hidden="true" />}>
            <dl className="dw-details">
              <div>
                <dt>Invoice Number</dt>
                <dd>{invoice.externalReference}</dd>
              </div>
              <div>
                <dt>Reference</dt>
                <dd>{invoice.reference}</dd>
              </div>
              <div>
                <dt>Invoice Date</dt>
                <dd>{formatDay(invoice.invoiceDate)}</dd>
              </div>
              <div>
                <dt>Due Date</dt>
                <dd>
                  {formatDay(invoice.dueOn)} {invoice.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                </dd>
              </div>
              <div>
                <dt>Received</dt>
                <dd>{formatDay(invoice.receivedOn)}</dd>
              </div>
              <div>
                <dt>Property</dt>
                <dd>{invoice.propertyName}</dd>
              </div>
              <WarrantyDetail warranties={warranties} />
              <div>
                <dt>Recorded</dt>
                <dd>{[invoice.recordedByName, dateTime.format(invoice.createdAt)].filter(Boolean).join(" · ")}</dd>
              </div>
            </dl>
          </Card>

          <Card title={`Lines (${invoice.lines.length})`} icon={<ClipboardList size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <DataTable<InvoiceLineView>
                caption="Lines"
                rows={invoice.lines}
                rowKey={(line) => line.id}
                columns={[
                  { key: "kind", header: "Type", render: (line) => INVOICE_LINE_KIND_LABELS[line.kind] },
                  { key: "description", header: "Description", render: (line) => <span className="dw-table__text">{line.description}</span> },
                  { key: "quantity", header: "Quantity", align: "right", render: (line) => formatQuantity(line.quantity) },
                  { key: "price", header: "Unit Price", align: "right", render: (line) => money(line.unitPrice) },
                  { key: "amount", header: "Amount", align: "right", render: (line) => money(line.amount) },
                ]}
              />
              <dl className="dw-amounts">
                <div>
                  <dt>Subtotal</dt>
                  <dd>{money(invoice.subtotal)}</dd>
                </div>
                <div>
                  <dt>Tax</dt>
                  <dd>{money(invoice.tax)}</dd>
                </div>
                <div className="dw-amounts__total">
                  <dt>Total</dt>
                  <dd>{money(invoice.total)}</dd>
                </div>
              </dl>
            </div>
          </Card>

          <Card title={`Work Orders (${invoice.allocations.length})`} icon={<Wrench size={16} aria-hidden="true" />} padded={false}>
            <DataTable<InvoiceAllocationView>
              caption="Work Orders"
              rows={invoice.allocations}
              rowKey={(allocation) => allocation.workOrderId}
              columns={[
                {
                  key: "workOrder",
                  header: "Work Order",
                  render: (allocation) => (
                    <>
                      {staff ? (
                        <Link href={`${base}/work-orders/${allocation.workOrderId}`} className="dw-table__primary">
                          {allocation.workOrderTitle}
                        </Link>
                      ) : (
                        <span className="dw-table__primary">{allocation.workOrderTitle}</span>
                      )}
                      <span className="dw-table__secondary">{allocation.workOrderReference}</span>
                    </>
                  ),
                },
                { key: "amount", header: "Amount", align: "right", render: (allocation) => money(allocation.amount) },
                { key: "authorized", header: "Authorized", align: "right", render: (allocation) => (allocation.authorized === null ? "–" : money(allocation.authorized)) },
                { key: "invoiced", header: "Invoiced", align: "right", render: (allocation) => money(allocation.invoiced) },
                {
                  key: "variance",
                  header: "Variance",
                  align: "right",
                  render: (allocation) =>
                    allocation.variance === null ? "–" : allocation.variance > 0 ? <Badge tone="danger">{money(allocation.variance)}</Badge> : money(allocation.variance),
                },
              ]}
            />
          </Card>

          {staff ? (
            <DocumentsCard
              orgSlug={slug}
              items={documents}
              target={{ kind: "invoice", id: invoice.id }}
              canUpload={staffOn(context, "document.manage", invoice.propertyId)}
              defaultCategory="invoice"
              timezone={context.organization.timezone}
            />
          ) : documents.length > 0 ? (
            <Card title={`Documents (${documents.length})`} icon={<Files size={16} aria-hidden="true" />}>
              <DocumentTable orgSlug={slug} items={documents} showProperty={false} timezone={context.organization.timezone} />
            </Card>
          ) : null}

          {payments && payments.entries.length > 0 ? <PaymentsCard payments={payments} currency={invoice.currency} orgSlug={slug} staff={staff} /> : null}

          {invoice.reviews.length > 0 ? (
            <Card title="History" icon={<History size={16} aria-hidden="true" />}>
              <ol className="dw-timeline" aria-label="History">
                {invoice.reviews.map((review) => (
                  <li key={review.id} className="dw-timeline__item">
                    <span className="dw-timeline__marker" aria-hidden="true" />
                    <div className="dw-timeline__content">
                      <span className="dw-timeline__title">{INVOICE_REVIEW_LABELS[review.outcome]}</span>
                      <span className="dw-timeline__time">{[review.actorName, dateTime.format(review.createdAt)].filter(Boolean).join(" · ")}</span>
                      {staff && review.failed.length > 0 ? (
                        <span className="dw-inline dw-timeline__body">
                          {review.failed.map((key) => (
                            <Badge key={key} tone="danger">
                              {INVOICE_CHECK_LABELS[key]}
                            </Badge>
                          ))}
                        </span>
                      ) : null}
                      {review.note ? <div className="dw-text-block dw-timeline__body">{review.note}</div> : null}
                    </div>
                  </li>
                ))}
              </ol>
            </Card>
          ) : null}
        </div>

        <div className="dw-stack">
          {payments && invoice.status !== "voided" ? (
            <BalanceCard
              payments={payments}
              total={invoice.total}
              currency={invoice.currency}
              actions={staff ? { orgSlug: slug, invoiceId: invoice.id, rowVersion: invoice.rowVersion, today: localToday(context.organization.timezone) } : null}
            />
          ) : null}
          {staff && invoice.checks ? (
            <Card title="Checks" icon={<ListChecks size={16} aria-hidden="true" />}>
              <dl className="dw-details">
                {invoice.checks.map((check) => (
                  <div key={check.key}>
                    <dt>{INVOICE_CHECK_LABELS[check.key]}</dt>
                    <dd>{check.passed ? <Badge tone="success">Yes</Badge> : <Badge tone="danger">No</Badge>}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          ) : null}
          {canDecide ? (
            <Card title="Decision" icon={<Scale size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {invoice.canVerify ? <InvoiceReviewForm key={invoice.rowVersion} orgSlug={slug} invoiceId={invoice.id} rowVersion={invoice.rowVersion} canDispute={invoice.canDispute} /> : null}
                {invoice.canVoid ? <VoidInvoiceForm key={`void-${invoice.rowVersion}`} orgSlug={slug} invoiceId={invoice.id} rowVersion={invoice.rowVersion} /> : null}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
