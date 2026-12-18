import type { BadgeTone } from "@/components/ui/Badge";
import type { AssetCategory, AssetCondition, AssetEventType, AssetStatus, ClaimStatus, ReplacementConfidence, WarrantyCoverage, WarrantyState } from "@/modules/assets/service";
import { withoutRecordNumbers } from "@/server/format/record-numbers";

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  hvac: "HVAC",
  plumbing: "Plumbing",
  appliances: "Appliances",
  electrical: "Electrical",
  safety: "Safety",
  security: "Security",
  structure: "Structure",
  exterior: "Exterior",
  mechanical: "Mechanical",
  recreation: "Recreation",
  furnishings: "Furnishings",
  utilities: "Utilities",
};

export const ASSET_CONDITION_LABELS: Record<AssetCondition, string> = { excellent: "Excellent", good: "Good", fair: "Fair", poor: "Poor", failed: "Failed" };
export const ASSET_CONDITION_TONES: Record<AssetCondition, BadgeTone> = { excellent: "success", good: "success", fair: "neutral", poor: "warning", failed: "danger" };

export const ASSET_STATUS_LABELS: Record<AssetStatus, string> = { in_service: "In Service", out_of_service: "Out of Service", retired: "Retired" };
export const ASSET_STATUS_TONES: Record<AssetStatus, BadgeTone> = { in_service: "success", out_of_service: "warning", retired: "neutral" };

export const WARRANTY_STATE_LABELS: Record<WarrantyState, string> = { active: "Under Warranty", expiring: "Warranty Expiring", expired: "Warranty Expired", upcoming: "Warranty Pending", none: "No Warranty" };
export const WARRANTY_STATE_TONES: Record<WarrantyState, BadgeTone> = { active: "success", expiring: "warning", expired: "neutral", upcoming: "info", none: "outline" };

export const COVERAGE_LABELS: Record<WarrantyCoverage, string> = { parts: "Parts", labour: "Labor", parts_and_labour: "Parts and Labor" };

export const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = { open: "Open", approved: "Approved", denied: "Denied", paid: "Paid" };
export const CLAIM_STATUS_TONES: Record<ClaimStatus, BadgeTone> = { open: "info", approved: "success", denied: "danger", paid: "success" };

export const ASSET_EVENT_LABELS: Record<AssetEventType, string> = {
  created: "Added",
  updated: "Edited",
  moved: "Moved",
  condition_changed: "Condition Changed",
  status_changed: "Status Changed",
  retired: "Retired",
  warranty_added: "Warranty Added",
  claim_added: "Claim Filed",
  claim_updated: "Claim Updated",
  linked: "Work Order Linked",
  unlinked: "Work Order Unlinked",
  replacement_planned: "Replacement Planned",
};

export const CONFIDENCE_LABELS: Record<ReplacementConfidence, string> = { high: "High", medium: "Medium", low: "Low" };
export const CONFIDENCE_TONES: Record<ReplacementConfidence, BadgeTone> = { high: "success", medium: "info", low: "warning" };

export const ASSET_VIEW_LABELS = { current: "Current", retired: "Retired", all: "All" } as const;

/** Event values stored as codes, shown with their labels. */
export function eventValue(type: AssetEventType, value: string | null): string | null {
  if (value === null) return null;
  if (type === "condition_changed") return ASSET_CONDITION_LABELS[value as AssetCondition] ?? value;
  if (type === "status_changed" || (type === "retired" && value in ASSET_STATUS_LABELS)) return ASSET_STATUS_LABELS[value as AssetStatus] ?? value;
  if (type === "claim_updated") return CLAIM_STATUS_LABELS[value as ClaimStatus] ?? value;
  // Older entries named the linked work order or the replacement by its record number.
  return withoutRecordNumbers(value) || null;
}
