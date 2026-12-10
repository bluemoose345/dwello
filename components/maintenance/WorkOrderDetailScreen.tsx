import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays, Camera, ClipboardList, HardHat, Link2, MessageSquare, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { AppointmentResponseBadge, AppointmentStatusBadge, ContractorResponseBadge, PriorityBadge, RequestStatusBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { ScheduleVisitForm, VisitControls } from "@/components/maintenance/AppointmentActions";
import { formatWindow } from "@/components/maintenance/format";
import { PhotoGrid } from "@/components/maintenance/PhotoGrid";
import { AssignForm, CostsForm, LinkRequestForm, WorkOrderControls, WorkOrderNoteForm } from "@/components/maintenance/WorkOrderActions";
import { Disclosure } from "@/components/ui/Disclosure";
import { formatMoney, moneyInput } from "@/modules/finance/money";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { eventTitle } from "@/components/maintenance/work-order-events";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { QuotesCard } from "@/components/finance/QuotesCard";
import { AuthorizationCard } from "@/components/finance/AuthorizationCard";
import { ChangeOrdersCard } from "@/components/finance/ChangeOrdersCard";
import { workOrderChanges } from "@/modules/finance/change-orders";
import { InvoicesCard } from "@/components/finance/InvoicesCard";
import { DocumentsCard } from "@/components/documents/DocumentsCard";
import { MessagesCard } from "@/components/messaging/MessagesCard";
import { ContactLogCard } from "@/components/messaging/ContactLogCard";
import { WorkOrderAssetsCard } from "@/components/assets/WorkOrderAssetsCard";
import { workOrderAssets } from "@/modules/assets/service";
import { listDocuments, staffOn } from "@/modules/documents/service";
import { canUseMessages, listConversations } from "@/modules/messaging/service";
import { canUseContactLog, listContactLog } from "@/modules/messaging/contact-log";
import { workOrderInvoices } from "@/modules/finance/invoices";
import { workOrderAuthorization } from "@/modules/finance/approvals";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { accessBasis, holdsAsStaff } from "@/server/authz/policy";
import { CATEGORY_LABELS, label } from "@/modules/maintenance/labels";
import type { RequestStatus } from "@/modules/maintenance/requests";
import { SCHEDULABLE_STATUSES, appointmentsForWorkOrder } from "@/modules/maintenance/appointments";
import { listWorkOrderPhotos } from "@/modules/maintenance/photos";
import { QUOTABLE_STATUSES, canManageQuotes, quotesForWorkOrder } from "@/modules/finance/quotes";
import { ASSIGNABLE_STATUSES, OPEN_WORK_ORDER_STATUSES, getWorkOrder, linkableRequests, workOrderOptions } from "@/modules/maintenance/work-orders";
import { canSendEmail } from "@/modules/email/outgoing";
import { ButtonLink } from "@/components/ui/Button";
import { formatPhone, phoneDigits } from "@/server/format/phone";


export async function WorkOrderDetailScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!holdsAsStaff(context, "work_order.view")) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const workOrder = await getWorkOrder(tx, context, workOrderId);
    if (!workOrder) return null;
    const options = workOrder.canManage ? await workOrderOptions(tx, context) : null;
    const linkable = workOrder.canManage && OPEN_WORK_ORDER_STATUSES.includes(workOrder.status) ? await linkableRequests(tx, context, workOrder.id, workOrder.propertyId) : [];
    const visits = await appointmentsForWorkOrder(tx, context, workOrder);
    const photos = await listWorkOrderPhotos(tx, context, workOrder);
    const quotes = await quotesForWorkOrder(tx, context, workOrder);
    const canQuote = canManageQuotes(context, workOrder.propertyId) && QUOTABLE_STATUSES.includes(workOrder.status) && !workOrder.authorizedAt;
    const authorization = await workOrderAuthorization(tx, context, workOrder);
    const changes = await workOrderChanges(tx, context, workOrder);
    const invoices = await workOrderInvoices(tx, context, workOrder);
    const documents = await listDocuments(tx, context, { viewer: "staff", target: { kind: "work_order", id: workOrder.id } });
    const conversations = canUseMessages(context, "manager") ? await listConversations(tx, context, { portal: "manager", view: "all", workOrderId: workOrder.id }) : [];
    const contacts = canUseContactLog(context) ? await listContactLog(tx, context, { target: { kind: "work_order", id: workOrder.id } }) : [];
    const assets = await workOrderAssets(tx, context, workOrder);
    const quoted = new Set(quotes.map((quote) => quote.contractorId));
    const quoteContractors = canQuote ? (options ?? (await workOrderOptions(tx, context))).contractors.filter((contractor) => !quoted.has(contractor.id)) : null;
    return { workOrder, options, linkable, visits, photos, quotes, quoteContractors, authorization, changes, invoices, documents, conversations, contacts, assets };
  });
  if (!data) notFound();
  const { workOrder, options, linkable, visits, photos, quotes, quoteContractors, authorization, changes, invoices, documents, conversations, contacts, assets } = data;
  const timezone = context.organization.timezone;
  const canSchedule = workOrder.canManage && Boolean(workOrder.contractorId) && SCHEDULABLE_STATUSES.includes(workOrder.status);

  const base = portalBase(slug, "manager");
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const target = { orgSlug: slug, workOrderId: workOrder.id };
  const place = workOrder.unitNumber ? `${workOrder.propertyName}, Unit ${workOrder.unitNumber}` : workOrder.propertyName;
  const canViewRequests = holdsAsStaff(context, "request.view");
  const canMessage = accessBasis(context, "message.send", { kind: "property", propertyId: workOrder.propertyId }) === "staff";
  const canEmailContractor = Boolean(workOrder.contractorEmail) && canMessage && (await canSendEmail(context.userId));

  return (
    <>
      <PageHeader
        title={workOrder.title}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Work Orders", href: `${base}/work-orders` }, { label: workOrder.title }]}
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
                  <dt>Location</dt>
                  <dd>{place}</dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{label(CATEGORY_LABELS, workOrder.category)}</dd>
                </div>
                <div>
                  <dt>Target Date</dt>
                  <dd>
                    {workOrder.targetDate ? formatDay(workOrder.targetDate) : "–"} {workOrder.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                  </dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{dateTime.format(workOrder.createdAt)}</dd>
                </div>
                {workOrder.startedOn ? (
                  <div>
                    <dt>Started</dt>
                    <dd>{formatDay(workOrder.startedOn)}</dd>
                  </div>
                ) : null}
                {workOrder.estimatedCost !== null ? (
                  <div>
                    <dt>Expected</dt>
                    <dd>{formatMoney(workOrder.estimatedCost, context.organization.currency)}</dd>
                  </div>
                ) : null}
                {workOrder.actualCost !== null ? (
                  <div>
                    <dt>Actual Cost</dt>
                    <dd>{formatMoney(workOrder.actualCost, context.organization.currency)}</dd>
                  </div>
                ) : null}
                {workOrder.accessNotes ? (
                  <div>
                    <dt>Access Notes</dt>
                    <dd>{workOrder.accessNotes}</dd>
                  </div>
                ) : null}
              </dl>
              <div className="dw-field">
                <span className="dw-field__label">Description</span>
                <div className="dw-text-block">{workOrder.description}</div>
              </div>
              {workOrder.canManage && workOrder.showCosts ? (
                <Disclosure label="Edit Costs">
                  <CostsForm
                    target={target}
                    startedOn={workOrder.startedOn}
                    expected={workOrder.estimatedCost === null ? "" : moneyInput(workOrder.estimatedCost)}
                    actual={workOrder.actualCost === null ? "" : moneyInput(workOrder.actualCost)}
                  />
                </Disclosure>
              ) : null}
            </div>
          </Card>

          <Card title={`Requests (${workOrder.requests.length})`} icon={<Link2 size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              {workOrder.requests.length > 0 ? (
                <ul className="dw-list">
                  {workOrder.requests.map((request) => (
                    <li key={request.id} className="dw-between">
                      {canViewRequests ? <Link href={`${base}/requests/${request.id}`}>{request.title}</Link> : <span>{request.title}</span>}
                      <RequestStatusBadge status={request.status as RequestStatus} />
                    </li>
                  ))}
                </ul>
              ) : null}
              {workOrder.canManage && linkable.length > 0 ? <LinkRequestForm target={target} requests={linkable} /> : null}
            </div>
          </Card>

          {quotes.length > 0 || (quoteContractors && quoteContractors.length > 0) ? (
            <QuotesCard orgSlug={slug} workOrderPath={`${base}/work-orders/${workOrder.id}`} workOrderId={workOrder.id} quotes={quotes} contractors={quoteContractors} />
          ) : null}

          {changes && (changes.items.length > 0 || changes.canAuthorize || changes.canRequest) ? (
            <ChangeOrdersCard orgSlug={slug} basePath={base} workOrderId={workOrder.id} rowVersion={workOrder.rowVersion} data={changes} />
          ) : null}

          {invoices && (invoices.items.length > 0 || invoices.canRecord) ? (
            <InvoicesCard basePath={base} workOrderId={workOrder.id} data={invoices} currency={context.organization.currency} />
          ) : null}

          <DocumentsCard
            orgSlug={slug}
            items={documents}
            target={{ kind: "work_order", id: workOrder.id }}
            canUpload={staffOn(context, "document.manage", workOrder.propertyId)}
            timezone={timezone}
          />

          <MessagesCard
            orgSlug={slug}
            workOrderId={workOrder.id}
            items={conversations}
            canStart={canMessage}
            timezone={timezone}
          />

          <ContactLogCard
            orgSlug={slug}
            target={{ kind: "work_order", id: workOrder.id }}
            entries={contacts}
            canLog={canMessage}
            timezone={timezone}
          />

          {photos.length > 0 ? (
            <Card title={`Photos (${photos.length})`} icon={<Camera size={16} aria-hidden="true" />}>
              <PhotoGrid photos={photos} orgSlug={slug} />
            </Card>
          ) : null}

          {visits.length > 0 || canSchedule ? (
            <Card title={`Visits (${visits.length})`} icon={<CalendarDays size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {visits.length > 0 ? (
                  <ul className="dw-list">
                    {visits.map((visit) => (
                      <li key={visit.id} className="dw-stack-sm">
                        <div className="dw-between">
                          <span className={visit.status === "cancelled" ? "dw-muted" : undefined}>{formatWindow(visit.startsAt, visit.endsAt, timezone)}</span>
                          {visit.status === "scheduled" ? (
                            <span className="dw-inline">
                              <AppointmentResponseBadge response={visit.tenantResponse} />
                              <ContractorResponseBadge response={visit.contractorResponse} />
                            </span>
                          ) : (
                            <AppointmentStatusBadge status={visit.status} />
                          )}
                        </div>
                        {visit.contractorName !== workOrder.contractorName ? <span className="dw-muted">{visit.contractorName}</span> : null}
                        {visit.tenantNote ? <div className="dw-text-block">{visit.tenantNote}</div> : null}
                        {visit.contractorNote ? <div className="dw-text-block">{visit.contractorNote}</div> : null}
                        {workOrder.canManage && visit.status === "scheduled" ? (
                          <VisitControls
                            key={visit.rowVersion}
                            target={target}
                            appointmentId={visit.id}
                            rowVersion={visit.rowVersion}
                            window={{ date: visit.localDate, startTime: visit.localStart, endTime: visit.localEnd }}
                          />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canSchedule ? <ScheduleVisitForm key={visits.length} target={target} /> : null}
              </div>
            </Card>
          ) : null}

          <Card title="Activity" icon={<MessageSquare size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <ol className="dw-timeline" aria-label="Activity">
                {workOrder.events.map((event) => (
                  <li key={event.id} className="dw-timeline__item">
                    <span className="dw-timeline__marker" aria-hidden="true" />
                    <div className="dw-timeline__content">
                      <span className="dw-timeline__title">{eventTitle(event)}</span>
                      <span className="dw-timeline__time">{[event.actorName, dateTime.format(event.createdAt)].filter(Boolean).join(" · ")}</span>
                      {event.body ? <div className="dw-text-block dw-timeline__body">{event.body}</div> : null}
                    </div>
                  </li>
                ))}
              </ol>
              {workOrder.canManage ? <WorkOrderNoteForm target={target} /> : null}
            </div>
          </Card>
        </div>

        <div className="dw-stack">
          {workOrder.canManage ? (
            <Card title="Status" icon={<SlidersHorizontal size={16} aria-hidden="true" />}>
              <WorkOrderControls target={target} rowVersion={workOrder.rowVersion} status={workOrder.status} nextStatuses={workOrder.nextStatuses} priority={workOrder.priority} />
            </Card>
          ) : null}
          {authorization ? (
            <AuthorizationCard
              orgSlug={slug}
              basePath={base}
              workOrderId={workOrder.id}
              rowVersion={workOrder.rowVersion}
              data={authorization}
              currency={context.organization.currency}
              timezone={timezone}
            />
          ) : null}
          <Card title="Contractor" icon={<HardHat size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              {workOrder.contractorId ? (
                <dl className="dw-details">
                  <div>
                    <dt>Company</dt>
                    <dd>
                      {holdsAsStaff(context, "contractor.view") ? <Link href={`${base}/contractors/${workOrder.contractorId}`}>{workOrder.contractorName}</Link> : workOrder.contractorName}{" "}
                      {workOrder.contractorExpired > 0 ? <Badge tone="danger">Compliance Expired</Badge> : null}
                    </dd>
                  </div>
                  {workOrder.contactName ? (
                    <div>
                      <dt>Contact</dt>
                      <dd>{workOrder.contactName}</dd>
                    </div>
                  ) : null}
                  {workOrder.contractorPhone ? (
                    <div>
                      <dt>Phone</dt>
                      <dd>
                        <a href={`tel:${phoneDigits(workOrder.contractorPhone)}`}>{formatPhone(workOrder.contractorPhone)}</a>
                      </dd>
                    </div>
                  ) : null}
                  {workOrder.contractorEmail ? (
                    <div>
                      <dt>Email</dt>
                      <dd>
                        <a href={`mailto:${workOrder.contractorEmail}`}>{workOrder.contractorEmail}</a>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              ) : (
                <Badge tone="warning">Unassigned</Badge>
              )}
              {canEmailContractor ? (
                <span>
                  <ButtonLink href={`${base}/work-orders/${workOrder.id}/email`} variant="secondary" size="small">
                    Email Contractor
                  </ButtonLink>
                </span>
              ) : null}
              {workOrder.canManage && options && ASSIGNABLE_STATUSES.includes(workOrder.status) ? (
                <AssignForm
                  key={workOrder.rowVersion}
                  target={target}
                  rowVersion={workOrder.rowVersion}
                  contractors={options.contractors}
                  contractorId={workOrder.contractorId}
                  contactId={workOrder.contactId}
                  suggestedId={quotes.find((quote) => quote.status === "selected")?.contractorId}
                />
              ) : null}
            </div>
          </Card>
          {assets ? <WorkOrderAssetsCard orgSlug={slug} basePath={base} workOrderId={workOrder.id} data={assets} open={workOrder.status !== "cancelled"} /> : null}
        </div>
      </div>
    </>
  );
}
