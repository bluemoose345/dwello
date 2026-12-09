import { Badge } from "@/components/ui/Badge";
import {
  APPOINTMENT_RESPONSE_LABELS,
  APPOINTMENT_RESPONSE_TONES,
  APPOINTMENT_STATUS_LABELS,
  APPOINTMENT_STATUS_TONES,
  PRIORITY_LABELS,
  PRIORITY_TONES,
  STATUS_LABELS,
  STATUS_TONES,
  WORK_ORDER_STATUS_LABELS,
  WORK_ORDER_STATUS_TONES,
  label,
} from "@/modules/maintenance/labels";
import type { AppointmentResponse, AppointmentStatus } from "@/modules/maintenance/appointments";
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

export function AppointmentStatusBadge({ status }: { status: AppointmentStatus }) {
  return <Badge tone={APPOINTMENT_STATUS_TONES[status]}>{APPOINTMENT_STATUS_LABELS[status]}</Badge>;
}

export function AppointmentResponseBadge({ response }: { response: AppointmentResponse }) {
  return <Badge tone={APPOINTMENT_RESPONSE_TONES[response]}>{APPOINTMENT_RESPONSE_LABELS[response]}</Badge>;
}
