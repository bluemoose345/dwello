import { notFound } from "next/navigation";
import Link from "next/link";
import { CalendarClock, ClipboardList, Receipt } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { JobProgress, VisitReply } from "@/components/contractor-portal/JobActions";
import { AppointmentResponseBadge, AppointmentStatusBadge, PriorityBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { formatWindow } from "@/components/maintenance/format";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { CATEGORY_LABELS, label } from "@/modules/maintenance/labels";
import { getJob } from "@/modules/maintenance/jobs";
import { InvoiceStatusBadge } from "@/components/finance/QuoteBadges";
import { canInvoiceJob, jobInvoices } from "@/modules/finance/contractor-work";
import { formatMoney } from "@/modules/finance/money";

/** One of the company's jobs: where, how to get in, what to do, and its visits. */
export async function JobScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "contractor");
  const data = await inWorkspace(context, async (tx) => {
    const job = await getJob(tx, context, workOrderId);
    return job ? { job, invoices: await jobInvoices(tx, context, job) } : null;
  });
  if (!data) notFound();
  const { job, invoices } = data;
  const canInvoice = canInvoiceJob(context, job);
  const base = portalBase(slug, "contractor");
  const timezone = context.organization.timezone;
  const target = { orgSlug: slug, workOrderId: job.id };

  return (
    <>
      <PageHeader
        title={job.title}
        breadcrumbs={[{ label: "Jobs", href: base }, { label: job.reference }]}
        actions={
          <span className="dw-inline">
            <PriorityBadge priority={job.priority} />
            <WorkOrderStatusBadge status={job.status} />
          </span>
        }
      />
      <div className="dw-grid dw-grid--main-aside">
        <Card title="Details" icon={<ClipboardList size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            <dl className="dw-details">
              <div>
                <dt>Reference</dt>
                <dd>{job.reference}</dd>
              </div>
              {job.propertyName !== job.addressLine1 ? (
                <div>
                  <dt>Property</dt>
                  <dd>{job.propertyName}</dd>
                </div>
              ) : null}
              <div>
                <dt>Address</dt>
                <dd>{job.address}</dd>
              </div>
              {job.unitNumber ? (
                <div>
                  <dt>Unit</dt>
                  <dd>{job.unitNumber}</dd>
                </div>
              ) : null}
              <div>
                <dt>Category</dt>
                <dd>{label(CATEGORY_LABELS, job.category)}</dd>
              </div>
              {job.targetDate ? (
                <div>
                  <dt>Target Date</dt>
                  <dd>
                    {formatDay(job.targetDate)} {job.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                  </dd>
                </div>
              ) : null}
            </dl>
            <div className="dw-field">
              <span className="dw-field__label">Scope</span>
              <div className="dw-text-block">{job.description}</div>
            </div>
            {job.accessNotes ? (
              <div className="dw-field">
                <span className="dw-field__label">Access</span>
                <div className="dw-text-block">{job.accessNotes}</div>
              </div>
            ) : null}
            <JobProgress target={target} rowVersion={job.rowVersion} canStart={job.canStart} canComplete={job.canComplete} />
          </div>
        </Card>
        <div className="dw-stack">
          <Card title={`Visits (${job.visits.length})`} icon={<CalendarClock size={16} aria-hidden="true" />}>
            {job.visits.length === 0 ? (
              <EmptyState title="No Visits" />
            ) : (
              <ul className="dw-list">
                {job.visits.map((visit) => (
                  <li key={visit.id} className="dw-stack-sm">
                    <div className="dw-between">
                      <span className={visit.status === "cancelled" ? "dw-muted" : undefined}>{formatWindow(visit.startsAt, visit.endsAt, timezone)}</span>
                      {visit.status === "scheduled" ? <AppointmentResponseBadge response={visit.response} /> : <AppointmentStatusBadge status={visit.status} />}
                    </div>
                    {visit.canRespond ? <VisitReply target={target} appointmentId={visit.id} confirmed={visit.response === "confirmed"} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {invoices.length > 0 || canInvoice ? (
            <Card
              title={`Invoices (${invoices.length})`}
              icon={<Receipt size={16} aria-hidden="true" />}
              actions={
                canInvoice ? (
                  <Link className="dw-button dw-button--secondary dw-button--small" href={`${base}/jobs/${job.id}/invoice`}>
                    Send Invoice
                  </Link>
                ) : undefined
              }
            >
              {invoices.length > 0 ? (
                <ul className="dw-list">
                  {invoices.map((invoice) => (
                    <li key={invoice.id} className="dw-between">
                      <span>
                        {invoice.externalReference} · {formatDay(invoice.invoiceDate)} · {formatMoney(invoice.total, invoice.currency)}
                      </span>
                      <InvoiceStatusBadge status={invoice.status} total={invoice.total} outstanding={invoice.outstanding} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
