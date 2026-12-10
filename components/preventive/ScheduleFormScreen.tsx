import { notFound } from "next/navigation";
import { CalendarCheck } from "lucide-react";
import { ScheduleForm } from "@/components/preventive/ScheduleForm";
import { EMPTY_SCHEDULE, type ScheduleFormValues } from "@/components/preventive/schedule-values";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { centsToDecimal } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import { canAddSchedules, getSchedule, scheduleOptions } from "@/modules/preventive/service";

/** Add a schedule (optionally for an asset), or edit one when scheduleId is given. */
export async function ScheduleFormScreen({ slug, scheduleId, assetId }: { slug: string; scheduleId?: string; assetId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canAddSchedules(context)) notFound();
  const data = await inWorkspace(context, async (tx) => ({
    schedule: scheduleId ? await getSchedule(tx, context, "manager", scheduleId) : null,
    options: await scheduleOptions(tx, context),
  }));
  const { schedule } = data;
  if (scheduleId && (!schedule || !schedule.canManage || schedule.status === "ended")) notFound();
  const options = schedule ? { ...data.options, locations: data.options.locations.filter((option) => option.propertyId === schedule.propertyId) } : data.options;

  let initial: ScheduleFormValues = { ...EMPTY_SCHEDULE, startsOn: localToday(context.organization.timezone) };
  if (schedule) {
    initial = {
      location: schedule.unitId ? `u:${schedule.unitId}` : `p:${schedule.propertyId}`,
      assetId: schedule.asset?.id ?? "",
      name: schedule.name,
      category: schedule.category,
      priority: schedule.priority,
      recurrence: schedule.recurrence.recurrence,
      intervalCount: String(schedule.recurrence.intervalCount),
      intervalUnit: schedule.recurrence.intervalUnit,
      seasonMonths: (schedule.recurrence.seasonMonths ?? []).map(String),
      startsOn: schedule.recurrence.startsOn,
      endsOn: schedule.recurrence.endsOn ?? "",
      leadDays: String(schedule.leadDays),
      contractorId: schedule.contractor?.id ?? "",
      estimate: schedule.estimate === null ? "" : centsToDecimal(schedule.estimate),
      autoWorkOrder: schedule.autoWorkOrder,
      checklist: schedule.checklist ?? "",
    };
  } else {
    const asset = data.options.assets.find((option) => option.id === assetId);
    if (asset) initial = { ...initial, assetId: asset.id, location: asset.unitId ? `u:${asset.unitId}` : `p:${asset.propertyId}` };
  }

  const base = `${portalBase(slug, "manager")}/preventive`;
  const title = schedule ? "Edit Schedule" : "Add Schedule";
  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[
          { label: "Dashboard", href: portalBase(slug, "manager") },
          { label: "Preventive Maintenance", href: base },
          ...(schedule ? [{ label: schedule.name, href: `${base}/${schedule.id}` }] : []),
          { label: title },
        ]}
      />
      <Card title="Schedule" icon={<CalendarCheck size={16} aria-hidden="true" />}>
        <ScheduleForm orgSlug={slug} options={options} schedule={schedule ? { id: schedule.id, rowVersion: schedule.rowVersion } : undefined} initial={initial} />
      </Card>
    </>
  );
}
