import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarCheck, ListChecks } from "lucide-react";
import { OccurrenceActions } from "@/components/preventive/PreventiveForms";
import { WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { SelectField } from "@/components/ui/SelectField";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { localToday } from "@/modules/finance/quotes";
import type { WorkOrderStatus } from "@/modules/maintenance/work-orders";
import { OCCURRENCE_STATE_LABELS, OCCURRENCE_STATE_TONES, SCHEDULE_STATUS_LABELS, SCHEDULE_STATUS_TONES, frequencyLabel } from "@/modules/preventive/labels";
import {
  canAddSchedules,
  canViewPreventive,
  dueOccurrences,
  listSchedules,
  preventiveProperties,
  type DueItem,
  type PreventivePortal,
  type ScheduleListItem,
} from "@/modules/preventive/service";

export function schedulePlace(item: { propertyName: string; unitNumber: string | null; asset?: { name: string } | null; assetName?: string | null }): string {
  return [item.propertyName, item.unitNumber ? `Unit ${item.unitNumber}` : null, item.asset?.name ?? item.assetName ?? null].filter(Boolean).join(" · ");
}

export function DueBadge({ dueOn, today }: { dueOn: string; today: string }) {
  return (
    <span className="dw-inline">
      <span className="dw-nowrap">{formatDay(dueOn)}</span>
      {dueOn < today ? <Badge tone="danger">Overdue</Badge> : null}
    </span>
  );
}

/** Preventive maintenance: what is due, and the schedules behind it. */
export async function PreventiveScreen({ slug, portal, tab, propertyId, view }: { slug: string; portal: PreventivePortal; tab?: string; propertyId?: string; view?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canViewPreventive(context, portal)) notFound();
  const schedulesTab = tab === "schedules";
  const allSchedules = view === "all";
  const data = await inWorkspace(context, async (tx) => ({
    properties: await preventiveProperties(tx, context, portal),
    due: schedulesTab ? [] : await dueOccurrences(tx, context, portal, { propertyId }),
    schedules: schedulesTab ? await listSchedules(tx, context, portal, { propertyId, view: allSchedules ? "all" : "active" }) : [],
  }));
  const base = `${portalBase(slug, portal)}/preventive`;
  const today = localToday(context.organization.timezone);
  const query = (extra: Record<string, string | undefined>) => {
    const params = new URLSearchParams(Object.entries({ property: propertyId, ...extra }).filter((entry): entry is [string, string] => Boolean(entry[1])));
    const text = params.toString();
    return text ? `${base}?${text}` : base;
  };
  const showFilter = data.properties.length > 1 || schedulesTab;

  return (
    <>
      <PageHeader
        title="Preventive Maintenance"
        breadcrumbs={[{ label: "Dashboard", href: portalBase(slug, portal) }, { label: "Preventive Maintenance" }]}
        actions={portal === "manager" && canAddSchedules(context) ? <ButtonLink href={`${base}/new`}>Add Schedule</ButtonLink> : undefined}
      />
      <TabLinks
        label="Preventive Views"
        tabs={[
          { href: query({}), label: "Due", active: !schedulesTab },
          { href: query({ tab: "schedules" }), label: "Schedules", active: schedulesTab },
        ]}
      />
      {showFilter ? (
        <Card>
          <form method="get" action={base} className="dw-form-row">
            {schedulesTab ? <input type="hidden" name="tab" value="schedules" /> : null}
            {data.properties.length > 1 ? (
              <SelectField id="preventive-property" name="property" label="Property" defaultValue={propertyId ?? ""}>
                <option value="">All Properties</option>
                {data.properties.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            {schedulesTab ? (
              <SelectField id="preventive-view" name="view" label="Status" defaultValue={allSchedules ? "all" : "active"}>
                <option value="active">Current</option>
                <option value="all">All</option>
              </SelectField>
            ) : null}
            <button type="submit" className="dw-button dw-button--secondary">
              Show
            </button>
          </form>
        </Card>
      ) : null}
      {schedulesTab ? (
        <Card title={`Schedules (${data.schedules.length})`} icon={<ListChecks size={16} aria-hidden="true" />} padded={data.schedules.length === 0}>
          {data.schedules.length === 0 ? (
            <EmptyState title="No Schedules" />
          ) : (
            <DataTable<ScheduleListItem>
              caption="Schedules"
              rows={data.schedules}
              rowKey={(item) => item.id}
              columns={[
                {
                  key: "name",
                  header: "Service",
                  render: (item) => (
                    <div>
                      <Link className="dw-table__primary" href={`${base}/${item.id}`}>
                        {item.name}
                      </Link>
                      <span className="dw-table__secondary">{schedulePlace(item)}</span>
                    </div>
                  ),
                },
                { key: "frequency", header: "Frequency", render: (item) => frequencyLabel(item.recurrence) },
                { key: "next", header: "Next Due", render: (item) => (item.nextDueOn ? <DueBadge dueOn={item.nextDueOn} today={today} /> : "–") },
                { key: "status", header: "Status", render: (item) => <Badge tone={SCHEDULE_STATUS_TONES[item.status]}>{SCHEDULE_STATUS_LABELS[item.status]}</Badge> },
              ]}
            />
          )}
        </Card>
      ) : (
        <Card title={`Due (${data.due.length})`} icon={<CalendarCheck size={16} aria-hidden="true" />} padded={data.due.length === 0}>
          {data.due.length === 0 ? (
            <EmptyState title="Nothing Due" />
          ) : (
            <DataTable<DueItem>
              caption="Due"
              rows={data.due}
              rowKey={(item) => item.id}
              columns={[
                {
                  key: "name",
                  header: "Service",
                  render: (item) => (
                    <div>
                      <Link className="dw-table__primary" href={`${base}/${item.scheduleId}`}>
                        {item.name}
                      </Link>
                      <span className="dw-table__secondary">{schedulePlace(item)}</span>
                    </div>
                  ),
                },
                { key: "due", header: "Due", render: (item) => <DueBadge dueOn={item.dueOn} today={today} /> },
                {
                  key: "work",
                  header: "Work Order",
                  render: (item) =>
                    item.workOrder && item.state === "in_progress" ? (
                      <span className="dw-inline">
                        {portal === "manager" ? <Link href={`${portalBase(slug, "manager")}/work-orders/${item.workOrder.id}`}>{item.workOrder.reference}</Link> : item.workOrder.reference}
                        <WorkOrderStatusBadge status={item.workOrder.status as WorkOrderStatus} />
                      </span>
                    ) : item.canManage ? (
                      <OccurrenceActions orgSlug={slug} occurrenceId={item.id} name={item.name} />
                    ) : (
                      <Badge tone={OCCURRENCE_STATE_TONES[item.state]}>{OCCURRENCE_STATE_LABELS[item.state]}</Badge>
                    ),
                },
              ]}
            />
          )}
        </Card>
      )}
    </>
  );
}
