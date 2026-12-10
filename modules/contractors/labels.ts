import type { BadgeTone } from "@/components/ui/Badge";
import type { COMPLIANCE_TYPES, CONTACT_ROLES, CONTRACTOR_STATUSES, CONTRACTOR_TRADES } from "@/modules/contractors/schema";
import type { ComplianceState } from "@/modules/contractors/service";

/** Title Case names for contractor values. */
export const TRADE_LABELS: Record<(typeof CONTRACTOR_TRADES)[number], string> = {
  plumbing: "Plumbing",
  electrical: "Electrical",
  hvac: "HVAC",
  handyman: "Handyman",
  roofing: "Roofing",
  masonry: "Masonry",
  landscaping: "Landscaping",
  pest_control: "Pest Control",
  cleaning: "Cleaning",
  painting: "Painting",
  flooring: "Flooring",
  appliances: "Appliances",
  locksmith: "Locksmith",
  windows_doors: "Windows and Doors",
  restoration: "Restoration",
  fire_safety: "Fire and Safety",
  snow_removal: "Snow Removal",
};

export const CONTRACTOR_STATUS_LABELS: Record<(typeof CONTRACTOR_STATUSES)[number], string> = {
  active: "Active",
  inactive: "Inactive",
  do_not_use: "Do Not Use",
};

export const CONTRACTOR_STATUS_TONES: Record<(typeof CONTRACTOR_STATUSES)[number], BadgeTone> = {
  active: "success",
  inactive: "outline",
  do_not_use: "danger",
};

export const CONTACT_ROLE_LABELS: Record<(typeof CONTACT_ROLES)[number], string> = {
  dispatch: "Dispatch",
  technician: "Technician",
  billing: "Billing",
  emergency: "Emergency",
  other: "Other",
};

export const COMPLIANCE_TYPE_LABELS: Record<(typeof COMPLIANCE_TYPES)[number], string> = {
  insurance: "Insurance",
  workers_comp: "Workers Comp",
  license: "License",
  w9: "W-9",
  contract: "Contract",
  certification: "Certification",
};

export const COMPLIANCE_STATE_LABELS: Record<ComplianceState, string> = {
  expired: "Expired",
  expiring: "Expiring",
  verified: "Verified",
  unverified: "Unverified",
};

export const COMPLIANCE_STATE_TONES: Record<ComplianceState, BadgeTone> = {
  expired: "danger",
  expiring: "warning",
  verified: "success",
  unverified: "neutral",
};
