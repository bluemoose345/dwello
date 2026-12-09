import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import { PriorityBadge, WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import type { WorkOrderListItem } from "@/modules/maintenance/work-orders";

export function formatDay(iso: string | null): string {
  if (!iso) return "–";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}

export function WorkOrderTable({ workOrders, basePath }: { workOrders: WorkOrderListItem[]; basePath: string }) {
  return (
    <DataTable<WorkOrderListItem>
      caption="Work Orders"
      rows={workOrders}
      rowKey={(item) => item.id}
      columns={[
        {
          key: "work-order",
          header: "Work Order",
          render: (item) => (
            <div>
              <Link className="dw-table__primary" href={`${basePath}/${item.id}`}>
                {item.title}
              </Link>
              <span className="dw-table__secondary">
                {[item.reference, item.propertyName, item.unitNumber ? `Unit ${item.unitNumber}` : null].filter(Boolean).join(" · ")}
              </span>
            </div>
          ),
        },
        { key: "contractor", header: "Contractor", render: (item) => item.contractorName ?? <Badge tone="outline">Unassigned</Badge> },
        { key: "priority", header: "Priority", render: (item) => <PriorityBadge priority={item.priority} /> },
        { key: "status", header: "Status", render: (item) => <WorkOrderStatusBadge status={item.status} /> },
        {
          key: "target",
          header: "Target",
          render: (item) => (
            <span className="dw-inline dw-nowrap">
              {formatDay(item.targetDate)}
              {item.overdue ? <Badge tone="danger">Overdue</Badge> : null}
            </span>
          ),
        },
      ]}
    />
  );
}
