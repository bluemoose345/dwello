import { notFound } from "next/navigation";
import { BarChart3, Building2, CalendarClock, CircleCheck, Clock, HardHat, Receipt, Repeat, Tags, Wallet, Wrench } from "lucide-react";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { SelectField } from "@/components/ui/SelectField";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { formatMoney } from "@/modules/finance/money";
import { CATEGORY_LABELS } from "@/modules/maintenance/labels";
import { AGE_LABELS, REPORT_PERIOD_LABELS } from "@/modules/reports/labels";
import { portfolioReport, REPORT_PERIODS, type AgeRow, type ContractorRow, type PropertyRow, type RepeatRow, type ReportPortal } from "@/modules/reports/service";

const DASH = "—";

function percent(part: number | null, whole: number | null): string {
  return part === null || !whole ? DASH : `${Math.round((part / whole) * 100)}%`;
}

function duration(hours: number | null): string {
  if (hours === null) return DASH;
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} d`;
}

const count = (value: number | null) => (value === null ? DASH : value);

/** Portfolio reports (manager and landlord portals): what came in, what got done, what it cost. */
export async function ReportsScreen({ slug, portal, period, property }: { slug: string; portal: ReportPortal; period?: string; property?: string }) {
  const { context } = await requirePortal(slug, portal);
  const report = await inWorkspace(context, (tx) => portfolioReport(tx, context, portal, { period, propertyId: property }));
  if (!report) notFound();
  const base = portalBase(slug, portal);
  const currency = context.organization.currency;
  const money = (cents: number | null) => (cents === null ? DASH : formatMoney(cents, currency));
  const { sections, summary } = report;

  const propertyColumns: Column<PropertyRow>[] = [{ key: "property", header: "Property", render: (row) => <span className="dw-table__primary">{row.propertyName}</span> }];
  if (sections.maintenance) {
    propertyColumns.push(
      { key: "received", header: "Requests", align: "right", render: (row) => count(row.received) },
      { key: "open", header: "Open", align: "right", render: (row) => count(row.openRequests) },
    );
  }
  if (sections.work) {
    propertyColumns.push(
      { key: "completed", header: "Completed", align: "right", render: (row) => count(row.completed) },
      { key: "onTime", header: "On Time", align: "right", render: (row) => percent(row.onTime, row.withTarget) },
    );
  }
  if (sections.money) {
    propertyColumns.push(
      { key: "invoiced", header: "Invoiced", align: "right", render: (row) => money(row.invoiced) },
      { key: "paid", header: "Paid", align: "right", render: (row) => money(row.paid) },
      { key: "outstanding", header: "Outstanding", align: "right", render: (row) => money(row.outstanding) },
    );
  }

  const contractorColumns: Column<ContractorRow>[] = [{ key: "name", header: "Contractor", render: (row) => <span className="dw-table__primary">{row.name}</span> }];
  if (sections.work) {
    contractorColumns.push(
      { key: "completed", header: "Completed", align: "right", render: (row) => row.completed },
      { key: "onTime", header: "On Time", align: "right", render: (row) => percent(row.onTime, row.withTarget) },
      { key: "days", header: "Avg Days", align: "right", render: (row) => (row.averageDays === null ? DASH : row.averageDays.toFixed(1)) },
      { key: "reopened", header: "Reopened", align: "right", render: (row) => row.reopened },
    );
  }
  if (sections.money) contractorColumns.push({ key: "invoiced", header: "Invoiced", align: "right", render: (row) => money(row.invoiced) });

  return (
    <>
      <PageHeader title="Reports" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Reports" }]} />
      <Card>
        <form method="get" action={`${base}/reports`} className="dw-form-row">
          <SelectField id="report-period" name="period" label="Period" defaultValue={report.period}>
            {REPORT_PERIODS.map((value) => (
              <option key={value} value={value}>
                {REPORT_PERIOD_LABELS[value]}
              </option>
            ))}
          </SelectField>
          {report.properties.length > 1 ? (
            <SelectField id="report-property" name="property" label="Property" defaultValue={report.propertyId ?? ""}>
              <option value="">All Properties</option>
              {report.properties.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          <button type="submit" className="dw-button dw-button--secondary">
            Show
          </button>
        </form>
      </Card>

      <section className="dw-grid dw-grid--3" aria-label={`${formatDay(report.from)} to ${formatDay(report.to)}`}>
        {sections.maintenance ? <Kpi icon={<Wrench size={19} />} value={summary.received} label="Requests" /> : null}
        {sections.maintenance ? <Kpi icon={<Clock size={19} />} value={duration(summary.responseHours)} label="Avg Response" /> : null}
        {sections.work ? <Kpi icon={<CircleCheck size={19} />} value={summary.completed} label="Jobs Completed" /> : null}
        {sections.work ? <Kpi icon={<CalendarClock size={19} />} value={summary.onTimePercent === null ? DASH : `${summary.onTimePercent}%`} label="On Time" /> : null}
        {sections.money ? <Kpi icon={<Receipt size={19} />} value={money(summary.invoiced)} label="Invoiced" /> : null}
        {sections.money ? <Kpi icon={<Wallet size={19} />} value={money(summary.paid)} label="Paid" /> : null}
      </section>

      <Card title="By Property" icon={<Building2 size={16} aria-hidden="true" />} padded={false}>
        <DataTable<PropertyRow> caption="By Property" rows={report.byProperty} rowKey={(row) => row.propertyId} columns={propertyColumns} />
      </Card>

      {report.contractors.length > 0 ? (
        <Card title="Contractors" icon={<HardHat size={16} aria-hidden="true" />} padded={false}>
          <DataTable<ContractorRow> caption="Contractors" rows={report.contractors} rowKey={(row) => row.contractorId} columns={contractorColumns} />
        </Card>
      ) : null}

      {report.backlog.length > 0 ? (
        <Card title="Open by Age" icon={<BarChart3 size={16} aria-hidden="true" />} padded={false}>
          <DataTable<AgeRow>
            caption="Open by Age"
            rows={report.backlog}
            rowKey={(row) => row.kind}
            columns={[
              { key: "kind", header: "Open", render: (row) => <span className="dw-table__primary">{AGE_LABELS[row.kind]}</span> },
              { key: "week", header: "Under 1 Week", align: "right", render: (row) => row.week },
              { key: "month", header: "1–4 Weeks", align: "right", render: (row) => row.month },
              { key: "quarter", header: "1–3 Months", align: "right", render: (row) => row.quarter },
              { key: "older", header: "Over 3 Months", align: "right", render: (row) => row.older },
            ]}
          />
        </Card>
      ) : null}

      {report.categories.length > 0 ? (
        <div className="dw-grid dw-grid--2">
          <Card title="Top Categories" icon={<Tags size={16} aria-hidden="true" />} padded={false}>
            <DataTable<{ category: keyof typeof CATEGORY_LABELS; count: number }>
              caption="Top Categories"
              rows={report.categories}
              rowKey={(row) => row.category}
              columns={[
                { key: "category", header: "Category", render: (row) => CATEGORY_LABELS[row.category] },
                { key: "count", header: "Requests", align: "right", render: (row) => row.count },
              ]}
            />
          </Card>
          <Card title="Repeat Problems" icon={<Repeat size={16} aria-hidden="true" />} padded={report.repeats.length === 0}>
            {report.repeats.length === 0 ? (
              <EmptyState title="No Repeats" />
            ) : (
              <DataTable<RepeatRow>
                caption="Repeat Problems"
                rows={report.repeats}
                rowKey={(row) => `${row.propertyName}|${row.unitNumber}|${row.category}`}
                columns={[
                  {
                    key: "location",
                    header: "Location",
                    render: (row) => <span className="dw-table__primary">{[row.propertyName, row.unitNumber].filter(Boolean).join(" · ")}</span>,
                  },
                  { key: "category", header: "Category", render: (row) => CATEGORY_LABELS[row.category] },
                  { key: "count", header: "Requests", align: "right", render: (row) => row.count },
                ]}
              />
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
