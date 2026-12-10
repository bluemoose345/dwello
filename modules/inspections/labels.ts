import type { BadgeTone } from "@/components/ui/Badge";
import type { InspectionStatus, InspectionType, OverallCondition, ResultCondition, ResultValue, TenantResponse } from "@/modules/inspections/service";

export const INSPECTION_TYPE_LABELS: Record<InspectionType, string> = {
  move_in: "Move-In",
  move_out: "Move-Out",
  routine: "Routine",
  safety: "Safety",
  annual: "Annual",
  post_repair: "Post-Repair",
  pre_rental: "Pre-Rental",
  common_area: "Common Area",
  custom: "Custom",
};

export const INSPECTION_STATUS_LABELS: Record<InspectionStatus, string> = { scheduled: "Scheduled", in_progress: "In Progress", completed: "Completed", cancelled: "Cancelled" };
export const INSPECTION_STATUS_TONES: Record<InspectionStatus, BadgeTone> = { scheduled: "info", in_progress: "warning", completed: "success", cancelled: "outline" };

export const RESULT_LABELS: Record<ResultValue, string> = { pending: "–", pass: "Pass", issue: "Issue", na: "N/A" };
export const RESULT_TONES: Record<ResultValue, BadgeTone> = { pending: "outline", pass: "success", issue: "danger", na: "neutral" };

export const CONDITION_LABELS: Record<ResultCondition, string> = { good: "Good", fair: "Fair", poor: "Poor", damaged: "Damaged" };

export const OVERALL_LABELS: Record<OverallCondition, string> = { excellent: "Excellent", good: "Good", fair: "Fair", poor: "Poor" };

export const RESPONSE_LABELS: Record<TenantResponse, string> = { agreed: "Agreed", disagreed: "Disputed" };
export const RESPONSE_TONES: Record<TenantResponse, BadgeTone> = { agreed: "success", disagreed: "danger" };
