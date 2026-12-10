import type { ReportPeriod } from "@/modules/reports/service";

export const REPORT_PERIOD_LABELS: Record<ReportPeriod, string> = {
  this_month: "This Month",
  last_month: "Last Month",
  this_year: "This Year",
  last_year: "Last Year",
  last_12_months: "Last 12 Months",
};

export const AGE_LABELS = { requests: "Requests", work_orders: "Work Orders" } as const;
