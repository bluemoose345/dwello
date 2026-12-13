import { withoutApprovalNumber } from "@/modules/finance/labels";
import { PRIORITY_LABELS, WORK_ORDER_STATUS_LABELS, label } from "@/modules/maintenance/labels";
import type { WorkOrderEventView } from "@/modules/maintenance/work-orders";

/** "Approved · $800.00", or just "Approved" when there is nothing after it (older entries also named the approval number). */
function approvalTitle(heading: string, value: string | null): string {
  const rest = withoutApprovalNumber(value ?? "");
  return rest ? `${heading} · ${rest}` : heading;
}

/** Title Case heading for one work order timeline entry (manager and landlord portals). */
export function eventTitle(event: WorkOrderEventView): string {
  switch (event.eventType) {
    case "created":
      return "Created";
    case "status_changed":
      return label(WORK_ORDER_STATUS_LABELS, event.toValue ?? "");
    case "priority_changed":
      return `Priority ${label(PRIORITY_LABELS, event.toValue ?? "")}`;
    case "assigned":
      return event.toValue ? `Assigned to ${event.toValue}` : "Assigned";
    case "request_linked":
      return "Request Linked";
    case "note":
      return "Note";
    case "quote_requested":
      return `Quote Requested · ${event.toValue ?? ""}`;
    case "quote_received":
      return `Quote Received · ${event.toValue ?? ""}`;
    case "quote_selected":
      return `Quote Selected · ${event.toValue ?? ""}`;
    case "quote_declined":
      return `Quote Declined · ${event.toValue ?? ""}`;
    case "authorized":
      return event.toValue ? `Authorized · ${event.toValue}` : "Authorized";
    case "approval_requested":
      return approvalTitle("Approval Requested", event.toValue);
    case "approval_approved":
      return approvalTitle("Approved", event.toValue);
    case "approval_declined":
      return approvalTitle("Approval Declined", event.toValue);
    case "approval_info_requested":
      return approvalTitle("Question", event.toValue);
    case "approval_withdrawn":
      return approvalTitle("Approval Withdrawn", event.toValue);
    case "change_order_added":
      return `Change Added · ${event.toValue ?? ""}`;
    case "invoice_recorded":
      return `Invoice Recorded · ${event.toValue ?? ""}`;
    default:
      return "Updated";
  }
}
