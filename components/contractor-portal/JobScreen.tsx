import { notFound } from "next/navigation";
import { CalendarClock, ClipboardList } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { AppointmentStatusBadge, PriorityBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { formatWindow } from "@/components/maintenance/format";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { CATEGORY_LABELS, label } from "@/modules/maintenance/labels";
import { getJob, type JobVisit } from "@/modules/maintenance/jobs";

/** One of the company's jobs: where, how to get in, what to do, and its visits. */
export async function JobScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "contractor");
  const job = await inWorkspace(context, (tx) => getJob(tx, context, workOrderId));
  if (!job) notFound();
  const base = portalBase(slug, "contractor");
  const timezone = context.organization.timezone;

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
              <div>
                <dt>Target Date</dt>
                <dd>
                  {formatDay(job.targetDate)} {job.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                </dd>
              </div>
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
          </div>
        </Card>
        <Card title={`Visits (${job.visits.length})`} icon={<CalendarClock size={16} aria-hidden="true" />} padded={job.visits.length === 0}>
          {job.visits.length === 0 ? (
            <EmptyState title="No Visits" />
          ) : (
            <DataTable<JobVisit>
              caption="Visits"
              rows={job.visits}
              rowKey={(visit) => visit.id}
              columns={[
                { key: "when", header: "When", render: (visit) => <span className="dw-nowrap">{formatWindow(visit.startsAt, visit.endsAt, timezone)}</span> },
                { key: "status", header: "Status", render: (visit) => <AppointmentStatusBadge status={visit.status} /> },
              ]}
            />
          )}
        </Card>
      </div>
    </>
  );
}
