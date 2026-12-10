import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardList } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PriorityBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { formatWindow } from "@/components/maintenance/format";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canViewJobs, listJobs, type JobListItem } from "@/modules/maintenance/jobs";

/** Contractor portal home: the company's jobs. */
export async function JobsScreen({ slug, view }: { slug: string; view?: string }) {
  const { context } = await requirePortal(slug, "contractor");
  if (!canViewJobs(context)) notFound();
  const showAll = view === "all";
  const items = await inWorkspace(context, (tx) => listJobs(tx, context, showAll ? "all" : "open"));
  const base = portalBase(slug, "contractor");
  const timezone = context.organization.timezone;
  return (
    <>
      <PageHeader title="Jobs" />
      <TabLinks
        label="Job Views"
        tabs={[
          { href: base, label: "Open", active: !showAll },
          { href: `${base}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card title={`${showAll ? "All Jobs" : "Open Jobs"} (${items.length})`} icon={<ClipboardList size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={showAll ? "No Jobs" : "No Open Jobs"} />
        ) : (
          <DataTable<JobListItem>
            caption="Jobs"
            rows={items}
            rowKey={(item) => item.id}
            columns={[
              {
                key: "job",
                header: "Job",
                render: (item) => (
                  <div>
                    <Link className="dw-table__primary" href={`${base}/jobs/${item.id}`}>
                      {item.title}
                    </Link>
                    <span className="dw-table__secondary">
                      {[item.reference, item.propertyName, item.unitNumber ? `Unit ${item.unitNumber}` : null].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                ),
              },
              { key: "priority", header: "Priority", render: (item) => <PriorityBadge priority={item.priority} /> },
              { key: "status", header: "Status", render: (item) => <WorkOrderStatusBadge status={item.status} /> },
              {
                key: "visit",
                header: "Next Visit",
                render: (item) =>
                  item.nextVisitStartsAt && item.nextVisitEndsAt ? (
                    <span className="dw-nowrap">{formatWindow(item.nextVisitStartsAt, item.nextVisitEndsAt, timezone)}</span>
                  ) : (
                    "–"
                  ),
              },
              {
                key: "target",
                header: "Target",
                render: (item) => (
                  <span className="dw-inline dw-nowrap">
                    {formatDay(item.targetDate)}
                    {item.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
