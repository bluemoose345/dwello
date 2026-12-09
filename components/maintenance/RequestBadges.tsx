import { Badge } from "@/components/ui/Badge";
import { PRIORITY_LABELS, PRIORITY_TONES, STATUS_LABELS, STATUS_TONES, label } from "@/modules/maintenance/labels";
import type { RequestPriority, RequestStatus } from "@/modules/maintenance/requests";

export function RequestStatusBadge({ status }: { status: RequestStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{label(STATUS_LABELS, status)}</Badge>;
}

export function PriorityBadge({ priority }: { priority: RequestPriority }) {
  return <Badge tone={PRIORITY_TONES[priority]}>{label(PRIORITY_LABELS, priority)}</Badge>;
}
