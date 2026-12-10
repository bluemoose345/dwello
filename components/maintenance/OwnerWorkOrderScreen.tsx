import { notFound } from "next/navigation";
import { ClipboardList, Files, MessageSquare } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PriorityBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { eventTitle } from "@/components/maintenance/work-order-events";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { InvoicesCard } from "@/components/finance/InvoicesCard";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { listDocuments } from "@/modules/documents/service";
import { CATEGORY_LABELS, label } from "@/modules/maintenance/labels";
import { getOwnerWorkOrder } from "@/modules/maintenance/work-orders";
import { workOrderInvoices } from "@/modules/finance/invoices";

/** A work order on one of the owner's properties (landlord portal, read-only). */
export async function OwnerWorkOrderScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "landlord");
  const data = await inWorkspace(context, async (tx) => {
    const workOrder = await getOwnerWorkOrder(tx, context, workOrderId);
    if (!workOrder) return null;
    return {
      workOrder,
      invoices: await workOrderInvoices(tx, context, { id: workOrder.id, propertyId: workOrder.propertyId, contractorId: null }),
      documents: await listDocuments(tx, context, { viewer: "owners", target: { kind: "work_order", id: workOrder.id } }),
    };
  });
  if (!data) notFound();
  const { workOrder, invoices, documents } = data;
  const base = portalBase(slug, "landlord");
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  const place = workOrder.unitNumber ? `${workOrder.propertyName}, Unit ${workOrder.unitNumber}` : workOrder.propertyName;

  return (
    <>
      <PageHeader
        title={workOrder.title}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Work Orders", href: `${base}/work-orders` }, { label: workOrder.reference }]}
        actions={
          <span className="dw-inline">
            <PriorityBadge priority={workOrder.priority} />
            <WorkOrderStatusBadge status={workOrder.status} />
          </span>
        }
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title="Details" icon={<ClipboardList size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <dl className="dw-details">
                <div>
                  <dt>Reference</dt>
                  <dd>{workOrder.reference}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{place}</dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{label(CATEGORY_LABELS, workOrder.category)}</dd>
                </div>
                <div>
                  <dt>Contractor</dt>
                  <dd>{workOrder.contractorName ?? "–"}</dd>
                </div>
                <div>
                  <dt>Target Date</dt>
                  <dd>
                    {formatDay(workOrder.targetDate)} {workOrder.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                  </dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{dateTime.format(workOrder.createdAt)}</dd>
                </div>
                {workOrder.completedAt ? (
                  <div>
                    <dt>Completed</dt>
                    <dd>{dateTime.format(workOrder.completedAt)}</dd>
                  </div>
                ) : null}
              </dl>
              <div className="dw-field">
                <span className="dw-field__label">Description</span>
                <div className="dw-text-block">{workOrder.description}</div>
              </div>
            </div>
          </Card>
          {invoices && invoices.items.length > 0 ? <InvoicesCard basePath={base} workOrderId={workOrder.id} data={invoices} currency={context.organization.currency} /> : null}
          {documents.length > 0 ? (
            <Card title={`Documents (${documents.length})`} icon={<Files size={16} aria-hidden="true" />}>
              <DocumentTable orgSlug={slug} items={documents} showProperty={false} timezone={context.organization.timezone} />
            </Card>
          ) : null}
        </div>
        <Card title="Activity" icon={<MessageSquare size={16} aria-hidden="true" />}>
          <ol className="dw-timeline" aria-label="Activity">
            {workOrder.events.map((event) => (
              <li key={event.id} className="dw-timeline__item">
                <span className="dw-timeline__marker" aria-hidden="true" />
                <div className="dw-timeline__content">
                  <span className="dw-timeline__title">{eventTitle(event)}</span>
                  <span className="dw-timeline__time">{[event.actorName, dateTime.format(event.createdAt)].filter(Boolean).join(" · ")}</span>
                </div>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </>
  );
}
