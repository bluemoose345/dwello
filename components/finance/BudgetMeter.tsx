import { Badge } from "@/components/ui/Badge";
import type { BudgetUsage } from "@/modules/finance/budgets";

/** Share of the budget spent or committed, as text and a bar. */
export function BudgetMeter({ usage }: { usage: BudgetUsage }) {
  const used = usage.spent + usage.committed;
  if (usage.budget === 0) return used > 0 ? <Badge tone="danger">Unbudgeted</Badge> : <>–</>;
  const percent = Math.round((used * 100) / usage.budget);
  const over = used > usage.budget;
  return (
    <span className={`dw-meter${over ? " dw-meter--over" : ""}`}>
      <progress className="dw-meter__bar" value={Math.min(percent, 100)} max={100} aria-hidden="true" />
      <span className="dw-meter__value">{`${percent}%`}</span>
    </span>
  );
}

/** "Jan 1, 2026 – Dec 31, 2026" */
export function periodLabel(start: string, end: string): string {
  const format = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  return format.formatRange(new Date(`${start}T00:00:00Z`), new Date(`${end}T00:00:00Z`));
}
