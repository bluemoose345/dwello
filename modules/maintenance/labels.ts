import type { BadgeTone } from "@/components/ui/Badge";
import type {
  APPOINTMENT_RESPONSES,
  APPOINTMENT_STATUSES,
  REQUEST_CATEGORIES,
  REQUEST_PRIORITIES,
  REQUEST_SOURCES,
  REQUEST_STATUSES,
  WORK_ORDER_STATUSES,
} from "@/modules/maintenance/schema";

/** Title Case names for maintenance values, shared by every portal. */
export const CATEGORY_LABELS: Record<(typeof REQUEST_CATEGORIES)[number], string> = {
  plumbing: "Plumbing",
  electrical: "Electrical",
  heating_cooling: "Heating and Cooling",
  appliances: "Appliances",
  doors_windows: "Doors and Windows",
  locks_keys: "Locks and Keys",
  pest_control: "Pest Control",
  roofing: "Roofing",
  flooring: "Flooring",
  walls_ceilings: "Walls and Ceilings",
  exterior: "Exterior",
  landscaping: "Landscaping",
  snow_removal: "Snow Removal",
  cleaning: "Cleaning",
  fire_safety: "Fire and Safety",
  other: "Other",
};

export const PRIORITY_LABELS: Record<(typeof REQUEST_PRIORITIES)[number], string> = {
  low: "Low",
  normal: "Normal",
  urgent: "Urgent",
  emergency: "Emergency",
};

export const PRIORITY_TONES: Record<(typeof REQUEST_PRIORITIES)[number], BadgeTone> = {
  low: "outline",
  normal: "neutral",
  urgent: "warning",
  emergency: "danger",
};

export const STATUS_LABELS: Record<(typeof REQUEST_STATUSES)[number], string> = {
  submitted: "Submitted",
  reviewing: "In Review",
  in_progress: "In Progress",
  on_hold: "On Hold",
  completed: "Completed",
  closed: "Closed",
  cancelled: "Cancelled",
  declined: "Declined",
};

export const STATUS_TONES: Record<(typeof REQUEST_STATUSES)[number], BadgeTone> = {
  submitted: "info",
  reviewing: "info",
  in_progress: "warning",
  on_hold: "neutral",
  completed: "success",
  closed: "outline",
  cancelled: "outline",
  declined: "outline",
};

export const SOURCE_LABELS: Record<(typeof REQUEST_SOURCES)[number], string> = {
  tenant_portal: "Tenant Portal",
  phone: "Phone",
  email: "Email",
  inspection: "Inspection",
  preventive: "Preventive",
  staff: "Staff",
};

export function label<T extends string>(labels: Record<T, string>, value: string): string {
  return (labels as Record<string, string>)[value] ?? value;
}

export const WORK_ORDER_STATUS_LABELS: Record<(typeof WORK_ORDER_STATUSES)[number], string> = {
  draft: "Draft",
  awaiting_quote: "Awaiting Quote",
  awaiting_authorization: "Awaiting Authorization",
  authorized: "Authorized",
  assigned: "Assigned",
  scheduled: "Scheduled",
  in_progress: "In Progress",
  completed: "Completed",
  verified: "Verified",
  closed: "Closed",
  on_hold: "On Hold",
  cancelled: "Cancelled",
  reopened: "Reopened",
};

export const WORK_ORDER_STATUS_TONES: Record<(typeof WORK_ORDER_STATUSES)[number], BadgeTone> = {
  draft: "outline",
  awaiting_quote: "info",
  awaiting_authorization: "info",
  authorized: "info",
  assigned: "info",
  scheduled: "info",
  in_progress: "warning",
  completed: "success",
  verified: "success",
  closed: "outline",
  on_hold: "neutral",
  cancelled: "outline",
  reopened: "warning",
};

export const APPOINTMENT_STATUS_LABELS: Record<(typeof APPOINTMENT_STATUSES)[number], string> = {
  scheduled: "Scheduled",
  completed: "Done",
  missed: "Missed",
  cancelled: "Cancelled",
};

export const APPOINTMENT_STATUS_TONES: Record<(typeof APPOINTMENT_STATUSES)[number], BadgeTone> = {
  scheduled: "info",
  completed: "success",
  missed: "danger",
  cancelled: "outline",
};

export const APPOINTMENT_RESPONSE_LABELS: Record<(typeof APPOINTMENT_RESPONSES)[number], string> = {
  pending: "Unconfirmed",
  confirmed: "Confirmed",
  reschedule_requested: "New Time Requested",
};

/** Staff screens: the contractor's reply, shown only once they have replied. */
export const CONTRACTOR_RESPONSE_LABELS: Record<(typeof APPOINTMENT_RESPONSES)[number], string> = {
  pending: "Contractor Unconfirmed",
  confirmed: "Contractor Confirmed",
  reschedule_requested: "Contractor Needs New Time",
};

export const APPOINTMENT_RESPONSE_TONES: Record<(typeof APPOINTMENT_RESPONSES)[number], BadgeTone> = {
  pending: "neutral",
  confirmed: "success",
  reschedule_requested: "warning",
};
