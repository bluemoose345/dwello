import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, Camera, ClipboardList, HardHat, MessageSquare, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { AppointmentResponseBadge, PriorityBadge, RequestStatusBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { VisitResponseForm } from "@/components/maintenance/AppointmentActions";
import { AddPhotosForm } from "@/components/maintenance/AddPhotosForm";
import { PhotoGrid } from "@/components/maintenance/PhotoGrid";
import { formatWindow } from "@/components/maintenance/format";
import { CancelRequestForm, CommentForm, TriageForms } from "@/components/maintenance/RequestActions";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ContactLogCard } from "@/components/messaging/ContactLogCard";
import { canUseContactLog, listContactLog } from "@/modules/messaging/contact-log";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { accessBasis } from "@/server/authz/policy";
import type { Portal } from "@/server/authz/catalog";
import { CATEGORY_LABELS, PRIORITY_LABELS, SOURCE_LABELS, STATUS_LABELS, label } from "@/modules/maintenance/labels";
import { getRequest, isOpenStatus, type RequestEventView } from "@/modules/maintenance/requests";
import { workOrdersForRequest } from "@/modules/maintenance/work-orders";
import { appointmentsForRequest } from "@/modules/maintenance/appointments";
import { listRequestPhotos } from "@/modules/maintenance/photos";

function eventTitle(event: RequestEventView): string {
  switch (event.eventType) {
    case "created":
      return "Submitted";
    case "status_changed":
      return label(STATUS_LABELS, event.toValue ?? "");
    case "priority_changed":
      return `Priority ${label(PRIORITY_LABELS, event.toValue ?? "")}`;
    case "comment":
      return event.visibility === "internal" ? "Internal Note" : "Message";
    default:
      return "Updated";
  }
}

const yesNo = (value: boolean) => (value ? "Yes" : "No");

/** One request with its timeline, shared by every portal. What each person sees is decided by the service. */
export async function RequestDetailScreen({ slug, portal, requestId }: { slug: string; portal: Portal; requestId: string }) {
  const { context } = await requirePortal(slug, portal);
  const data = await inWorkspace(context, async (tx) => {
    const request = await getRequest(tx, context, requestId);
    if (!request) return null;
    const workOrders = await workOrdersForRequest(tx, context, { id: request.id, propertyId: request.propertyId, basis: request.basis });
    const visits = request.basis === "staff" ? [] : await appointmentsForRequest(tx, context, request.id);
    const photos = await listRequestPhotos(tx, context, request.id);
    const contacts = request.basis === "staff" && portal === "manager" && canUseContactLog(context) ? await listContactLog(tx, context, { target: { kind: "request", id: request.id } }) : [];
    return { request, workOrders, visits, photos, contacts };
  });
  if (!data) notFound();
  const { request, workOrders, visits, photos, contacts } = data;

  const base = portalBase(slug, portal);
  const timezone = context.organization.timezone;
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const staff = request.basis === "staff";
  const target = { orgSlug: slug, portal, requestId: request.id };
  const staffOn = (permission: "work_order.view" | "work_order.manage") =>
    staff && portal === "manager" && accessBasis(context, permission, { kind: "property", propertyId: request.propertyId }) === "staff";
  const showWorkOrders = staffOn("work_order.view");
  const canCreateWorkOrder = staffOn("work_order.manage") && isOpenStatus(request.status);
  const place = request.unitNumber ? `${request.propertyName}, Unit ${request.unitNumber}` : request.propertyName;

  return (
    <>
      <PageHeader
        title={request.title}
        breadcrumbs={[
          { label: portal === "tenant" ? "My Home" : "Dashboard", href: base },
          { label: "Requests", href: `${base}/requests` },
          { label: request.reference },
        ]}
        actions={
          <span className="dw-inline">
            <PriorityBadge priority={request.priority} />
            <RequestStatusBadge status={request.status} />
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
                  <dd>{request.reference}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{place}</dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{label(CATEGORY_LABELS, request.category)}</dd>
                </div>
                <div>
                  <dt>Reported</dt>
                  <dd>{dateTime.format(request.createdAt)}</dd>
                </div>
                {staff ? (
                  <>
                    <div>
                      <dt>Reported By</dt>
                      <dd>{request.reporterName ?? "–"}</dd>
                    </div>
                    <div>
                      <dt>Source</dt>
                      <dd>{label(SOURCE_LABELS, request.source)}</dd>
                    </div>
                    <div>
                      <dt>Reported Urgency</dt>
                      <dd>{label(PRIORITY_LABELS, request.reportedPriority)}</dd>
                    </div>
                  </>
                ) : null}
                <div>
                  <dt>Permission to Enter</dt>
                  <dd>{yesNo(request.entryPermitted)}</dd>
                </div>
                <div>
                  <dt>Pets in Home</dt>
                  <dd>{yesNo(request.petsPresent)}</dd>
                </div>
                {request.preferredTimes ? (
                  <div>
                    <dt>Preferred Times</dt>
                    <dd>{request.preferredTimes}</dd>
                  </div>
                ) : null}
              </dl>
              <div className="dw-field">
                <span className="dw-field__label">Description</span>
                <div className="dw-text-block">{request.description}</div>
              </div>
            </div>
          </Card>
          {photos.length > 0 || request.canComment ? (
            <Card title={`Photos (${photos.length})`} icon={<Camera size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {photos.length > 0 ? <PhotoGrid photos={photos} orgSlug={slug} /> : null}
                {request.canComment ? <AddPhotosForm orgSlug={slug} portal={portal} requestId={request.id} /> : null}
              </div>
            </Card>
          ) : null}
          {staff && portal === "manager" ? (
            <ContactLogCard
              orgSlug={slug}
              target={{ kind: "request", id: request.id }}
              entries={contacts}
              canLog={accessBasis(context, "message.send", { kind: "property", propertyId: request.propertyId }) === "staff"}
              timezone={timezone}
            />
          ) : null}
          <Card title="Activity" icon={<MessageSquare size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <ol className="dw-timeline" aria-label="Activity">
                {request.events.map((event) => (
                  <li key={event.id} className={event.visibility === "internal" ? "dw-timeline__item dw-timeline__item--internal" : "dw-timeline__item"}>
                    <span className="dw-timeline__marker" aria-hidden="true" />
                    <div className="dw-timeline__content">
                      <span className="dw-timeline__title">
                        {eventTitle(event)} {event.visibility === "internal" ? <Badge tone="warning">Internal</Badge> : null}
                      </span>
                      <span className="dw-timeline__time">
                        {[event.actorName, dateTime.format(event.createdAt)].filter(Boolean).join(" · ")}
                      </span>
                      {event.body ? <div className="dw-text-block dw-timeline__body">{event.body}</div> : null}
                    </div>
                  </li>
                ))}
              </ol>
              {request.canComment ? <CommentForm target={target} allowInternal={request.canTriage} /> : null}
            </div>
          </Card>
        </div>
        <div className="dw-stack">
          {request.canTriage ? (
            <Card title="Triage" icon={<SlidersHorizontal size={16} aria-hidden="true" />}>
              <TriageForms
                target={target}
                rowVersion={request.rowVersion}
                status={request.status}
                nextStatuses={request.nextStatuses}
                priority={request.priority}
              />
            </Card>
          ) : null}
          {showWorkOrders ? (
            <Card
              title={`Work Orders (${workOrders.length})`}
              icon={<HardHat size={16} aria-hidden="true" />}
              actions={canCreateWorkOrder ? <ButtonLink href={`${base}/work-orders/new?request=${request.id}`} variant="secondary" size="small">Create Work Order</ButtonLink> : undefined}
            >
              {workOrders.length > 0 ? (
                <ul className="dw-list">
                  {workOrders.map((order) => (
                    <li key={order.id ?? order.reference} className="dw-between">
                      <span>
                        <Link href={`${base}/work-orders/${order.id}`}>{order.reference}</Link> · {order.contractorName ?? "Unassigned"}
                      </span>
                      <WorkOrderStatusBadge status={order.status} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}
          {visits.length > 0 ? (
            <Card title={visits.length === 1 ? "Visit" : `Visits (${visits.length})`} icon={<CalendarDays size={16} aria-hidden="true" />}>
              <ul className="dw-list">
                {visits.map((visit) => (
                  <li key={visit.id} className="dw-stack-sm">
                    <div className="dw-between">
                      <strong>{formatWindow(visit.startsAt, visit.endsAt, timezone)}</strong>
                      <AppointmentResponseBadge response={visit.tenantResponse} />
                    </div>
                    {visit.canRespond ? (
                      <VisitResponseForm
                        key={visit.tenantResponse}
                        orgSlug={slug}
                        portal={portal}
                        requestId={request.id}
                        appointmentId={visit.id}
                        confirmed={visit.tenantResponse === "confirmed"}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          {!staff && workOrders.length > 0 ? (
            <Card title="Contractor" icon={<HardHat size={16} aria-hidden="true" />}>
              <ul className="dw-list">
                {workOrders.map((order, index) => (
                  <li key={index} className="dw-between">
                    <span>{order.contractorName}</span>
                    {order.contractorPhone ? <a href={`tel:${order.contractorPhone}`}>{order.contractorPhone}</a> : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          {request.canCancel ? (
            <Card>
              <CancelRequestForm target={target} />
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
