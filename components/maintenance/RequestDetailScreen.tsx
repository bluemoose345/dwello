import { notFound } from "next/navigation";
import { ClipboardList, MessageSquare, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PriorityBadge, RequestStatusBadge } from "@/components/maintenance/RequestBadges";
import { CancelRequestForm, CommentForm, TriageForms } from "@/components/maintenance/RequestActions";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { CATEGORY_LABELS, PRIORITY_LABELS, SOURCE_LABELS, STATUS_LABELS, label } from "@/modules/maintenance/labels";
import { getRequest, type RequestEventView } from "@/modules/maintenance/requests";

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
  const request = await inWorkspace(context, (tx) => getRequest(tx, context, requestId));
  if (!request) notFound();

  const base = portalBase(slug, portal);
  const timezone = context.organization.timezone;
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const staff = request.basis === "staff";
  const target = { orgSlug: slug, portal, requestId: request.id };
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
