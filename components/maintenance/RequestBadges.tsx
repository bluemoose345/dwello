import { Badge } from "@/components/ui/Badge";
import { PRIORITY_LABELS, PRIORITY_TONES, STATUS_LABELS, STATUS_TONES, WORK_ORDER_STATUS_LABELS, WORK_ORDER_STATUS_TONES, label } from "@/modules/maintenance/labels";
import type { RequestPriority, RequestStatus } from "@/modules/maintenance/requests";
import type { WorkOrderStatus } from "@/modules/maintenance/work-orders";

export function RequestStatusBadge({ status }: { status: RequestStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{label(STATUS_LABELS, status)}</Badge>;
}

export function PriorityBadge({ priority }: { priority: RequestPriority }) {
  return <Badge tone={PRIORITY_TONES[priority]}>{label(PRIORITY_LABELS, priority)}</Badge>;
}

export function WorkOrderStatusBadge({ status }: { status: WorkOrderStatus }) {
  return <Badge tone={WORK_ORDER_STATUS_TONES[status]}>{WORK_ORDER_STATUS_LABELS[status]}</Badge>;
}
