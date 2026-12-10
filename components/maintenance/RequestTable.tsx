import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { PriorityBadge, RequestStatusBadge } from "@/components/maintenance/RequestBadges";
import { CATEGORY_LABELS, label } from "@/modules/maintenance/labels";
import type { RequestListItem } from "@/modules/maintenance/requests";

/** Request list shared by every portal. */
export function RequestTable({
  requests,
  basePath,
  timezone,
  showProperty = true,
  showReference = true,
}: {
  requests: RequestListItem[];
  basePath: string;
  timezone: string;
  showProperty?: boolean;
  /** Off on dashboards, which show the title and place only. */
  showReference?: boolean;
}) {
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: timezone });
  const place = (request: RequestListItem) =>
    [showProperty ? request.propertyName : null, request.unitNumber ? `Unit ${request.unitNumber}` : null].filter(Boolean).join(", ");

  const columns: Column<RequestListItem>[] = [
    {
      key: "request",
      header: "Request",
      render: (request) => {
        const secondary = [showReference ? request.reference : null, place(request)].filter(Boolean).join(" · ");
        return (
          <div>
            <Link className="dw-table__primary" href={`${basePath}/${request.id}`}>
              {request.title}
            </Link>
            {secondary ? <span className="dw-table__secondary">{secondary}</span> : null}
          </div>
        );
      },
    },
    { key: "category", header: "Category", render: (request) => label(CATEGORY_LABELS, request.category) },
    {
      key: "priority",
      header: "Priority",
      render: (request) => (
        <span className="dw-inline">
          <PriorityBadge priority={request.priority} />
          {request.possibleDuplicate ? <Badge tone="outline">Possible Duplicate</Badge> : null}
        </span>
      ),
    },
    { key: "status", header: "Status", render: (request) => <RequestStatusBadge status={request.status} /> },
    { key: "reported", header: "Reported", render: (request) => <span className="dw-nowrap">{dateFormat.format(request.createdAt)}</span> },
  ];

  return <DataTable caption="Requests" columns={columns} rows={requests} rowKey={(request) => request.id} />;
}
