import { PRIORITY_LABELS, WORK_ORDER_STATUS_LABELS, label } from "@/modules/maintenance/labels";
import type { WorkOrderEventView } from "@/modules/maintenance/work-orders";
import { withoutRecordNumbers } from "@/server/format/record-numbers";

/** "Approved · $800.00", or just "Approved" when there is nothing after it (older entries also carried record numbers). */
function withValue(heading: string, value: string | null): string {
  const rest = withoutRecordNumbers(value ?? "");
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
      return withValue("Quote Requested", event.toValue);
    case "quote_received":
      return withValue("Quote Received", event.toValue);
    case "quote_selected":
      return withValue("Quote Selected", event.toValue);
    case "quote_declined":
      return withValue("Quote Declined", event.toValue);
    case "authorized":
      return withValue("Authorized", event.toValue);
    case "approval_requested":
      return withValue("Approval Requested", event.toValue);
    case "approval_approved":
      return withValue("Approved", event.toValue);
    case "approval_declined":
      return withValue("Approval Declined", event.toValue);
    case "approval_info_requested":
      return withValue("Question", event.toValue);
    case "approval_withdrawn":
      return withValue("Approval Withdrawn", event.toValue);
    case "change_order_added":
      return withValue("Change Added", event.toValue);
    case "invoice_recorded":
      return withValue("Invoice Recorded", event.toValue);
    default:
      return "Updated";
  }
}
