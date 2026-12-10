import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarCheck, History } from "lucide-react";
import { DueBadge, schedulePlace } from "@/components/preventive/PreventiveScreen";
import { OccurrenceActions, ScheduleStatusButtons } from "@/components/preventive/PreventiveForms";
import { WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { formatMoney } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import { CATEGORY_LABELS, PRIORITY_LABELS, label } from "@/modules/maintenance/labels";
import type { WorkOrderStatus } from "@/modules/maintenance/work-orders";
import { OCCURRENCE_STATE_LABELS, OCCURRENCE_STATE_TONES, SCHEDULE_STATUS_LABELS, SCHEDULE_STATUS_TONES, frequencyLabel } from "@/modules/preventive/labels";
import { canViewPreventive, getSchedule, type OccurrenceView, type PreventivePortal } from "@/modules/preventive/service";

/** One schedule: what, where, how often, and every occurrence so far. */
export async function ScheduleDetailScreen({ slug, portal, scheduleId }: { slug: string; portal: PreventivePortal; scheduleId: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canViewPreventive(context, portal)) notFound();
  const schedule = await inWorkspace(context, (tx) => getSchedule(tx, context, portal, scheduleId));
  if (!schedule) notFound();

  const base = portalBase(slug, portal);
  const path = `${base}/preventive`;
  const today = localToday(context.organization.timezone);
  const manager = portal === "manager";
  const changes = schedule.status === "active" ? (["pause", "end"] as const) : schedule.status === "paused" ? (["resume", "end"] as const) : [];

  return (
    <>
      <PageHeader
        title={schedule.name}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Preventive Maintenance", href: path }, { label: schedule.name }]}
        actions={
          <span className="dw-inline">
            <Badge tone={SCHEDULE_STATUS_TONES[schedule.status]}>{SCHEDULE_STATUS_LABELS[schedule.status]}</Badge>
            {schedule.canManage && schedule.status !== "ended" ? (
              <>
                <ButtonLink href={`${path}/${schedule.id}/edit`} variant="secondary">
                  Edit
                </ButtonLink>
                <ScheduleStatusButtons orgSlug={slug} scheduleId={schedule.id} rowVersion={schedule.rowVersion} changes={[...changes]} />
              </>
            ) : null}
          </span>
        }
      />
      <Card title="Details" icon={<CalendarCheck size={16} aria-hidden="true" />}>
        <div className="dw-stack">
          <dl className="dw-details">
            <div>
              <dt>Location</dt>
              <dd>{schedulePlace({ propertyName: schedule.propertyName, unitNumber: schedule.unitNumber })}</dd>
            </div>
            {schedule.asset ? (
              <div>
                <dt>Asset</dt>
                <dd>
                  <Link href={`${base}/assets/${schedule.asset.id}`}>{`${schedule.asset.reference} · ${schedule.asset.name}`}</Link>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Category</dt>
              <dd>{label(CATEGORY_LABELS, schedule.category)}</dd>
            </div>
            <div>
              <dt>Frequency</dt>
              <dd>{frequencyLabel(schedule.recurrence)}</dd>
            </div>
            <div>
              <dt>Next Due</dt>
              <dd>{schedule.nextDueOn ? <DueBadge dueOn={schedule.nextDueOn} today={today} /> : "–"}</dd>
            </div>
            <div>
              <dt>Starts</dt>
              <dd>{formatDay(schedule.recurrence.startsOn)}</dd>
            </div>
            {schedule.recurrence.endsOn ? (
              <div>
                <dt>Ends</dt>
                <dd>{formatDay(schedule.recurrence.endsOn)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Days Ahead</dt>
              <dd>{schedule.leadDays}</dd>
            </div>
            <div>
              <dt>Priority</dt>
              <dd>{label(PRIORITY_LABELS, schedule.priority)}</dd>
            </div>
            {schedule.contractor ? (
              <div>
                <dt>Contractor</dt>
                <dd>{manager ? <Link href={`${base}/contractors/${schedule.contractor.id}`}>{schedule.contractor.name}</Link> : schedule.contractor.name}</dd>
              </div>
            ) : null}
            {schedule.estimate !== null ? (
              <div>
                <dt>Estimate</dt>
                <dd>{formatMoney(schedule.estimate, schedule.currency)}</dd>
              </div>
            ) : null}
            {manager ? (
              <div>
                <dt>Work Orders</dt>
                <dd>{schedule.autoWorkOrder ? "Automatic" : "Manual"}</dd>
              </div>
            ) : null}
          </dl>
          {schedule.checklist ? (
            <div className="dw-field">
              <span className="dw-field__label">Checklist</span>
              <div className="dw-text-block">{schedule.checklist}</div>
            </div>
          ) : null}
        </div>
      </Card>
      {schedule.occurrences.length > 0 ? (
      <Card title={`History (${schedule.occurrences.length})`} icon={<History size={16} aria-hidden="true" />}>
        {schedule.occurrences.length > 0 ? (
          <DataTable<OccurrenceView>
            caption="History"
            rows={schedule.occurrences}
            rowKey={(item) => item.id}
            columns={[
              {
                key: "due",
                header: "Due",
                render: (item) => (item.state === "open" || item.state === "in_progress" ? <DueBadge dueOn={item.dueOn} today={today} /> : <span className="dw-nowrap">{formatDay(item.dueOn)}</span>),
              },
              {
                key: "state",
                header: "Status",
                render: (item) => (
                  <div>
                    <Badge tone={OCCURRENCE_STATE_TONES[item.state]}>{OCCURRENCE_STATE_LABELS[item.state]}</Badge>
                    {item.closedOn ? <span className="dw-table__secondary">{formatDay(item.closedOn)}</span> : null}
                    {item.note ? <span className="dw-table__secondary">{item.note}</span> : null}
                  </div>
                ),
              },
              {
                key: "work",
                header: "Work Order",
                render: (item) =>
                  schedule.canManage && item.state === "open" ? (
                    <OccurrenceActions orgSlug={slug} occurrenceId={item.id} name={schedule.name} />
                  ) : item.workOrder ? (
                    <span className="dw-inline">
                      {manager ? <Link href={`${base}/work-orders/${item.workOrder.id}`}>{item.workOrder.reference}</Link> : item.workOrder.reference}
                      <WorkOrderStatusBadge status={item.workOrder.status as WorkOrderStatus} />
                    </span>
                  ) : (
                    "–"
                  ),
              },
            ]}
          />
        ) : null}
      </Card>
      ) : null}
    </>
  );
}
