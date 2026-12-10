import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarDays } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { AppointmentResponseBadge, ContractorResponseBadge } from "@/components/maintenance/RequestBadges";
import { formatLocalDay, formatTimes } from "@/components/maintenance/format";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAsStaff } from "@/server/authz/policy";
import { upcomingAppointments, type ScheduleItem } from "@/modules/maintenance/appointments";

/** Staff agenda of booked visits, grouped by day in the organization's time zone. */
export async function ScheduleScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!holdsAsStaff(context, "work_order.view")) notFound();
  const items = await inWorkspace(context, (tx) => upcomingAppointments(tx, context, { days: 60 }));
  const base = portalBase(slug, "manager");
  const timezone = context.organization.timezone;
  const days = new Map<string, ScheduleItem[]>();
  for (const item of items) days.set(item.localDate, [...(days.get(item.localDate) ?? []), item]);

  return (
    <>
      <PageHeader title="Schedule" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Schedule" }]} />
      {items.length === 0 ? (
        <Card>
          <EmptyState title="No Upcoming Visits" />
        </Card>
      ) : (
        [...days.entries()].map(([day, visits]) => (
          <Card key={day} title={formatLocalDay(day)} icon={<CalendarDays size={16} aria-hidden="true" />}>
            <ul className="dw-list">
              {visits.map((visit) => (
                <li key={visit.id} className="dw-agenda__item">
                  <span className="dw-agenda__time dw-number">{formatTimes(visit.startsAt, visit.endsAt, timezone)}</span>
                  <span className="dw-stack-sm">
                    <Link href={`${base}/work-orders/${visit.workOrderId}`}>{`${visit.workOrderReference} · ${visit.workOrderTitle}`}</Link>
                    <span className="dw-muted">
                      {[visit.unitNumber ? `${visit.propertyName}, Unit ${visit.unitNumber}` : visit.propertyName, visit.contractorName].join(" · ")}
                    </span>
                  </span>
                  <span className="dw-inline">
                    <AppointmentResponseBadge response={visit.tenantResponse} />
                    <ContractorResponseBadge response={visit.contractorResponse} />
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
    </>
  );
}
