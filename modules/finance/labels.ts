import type { BadgeTone } from "@/components/ui/Badge";
import type { MONEY_FIELDS, QUOTE_STATUSES } from "@/modules/finance/schema";

/** Title Case names for finance values, shared by every portal. */
export const QUOTE_STATUS_LABELS: Record<(typeof QUOTE_STATUSES)[number], string> = {
  requested: "Requested",
  received: "Received",
  selected: "Selected",
  declined: "Declined",
};

export const QUOTE_STATUS_TONES: Record<(typeof QUOTE_STATUSES)[number], BadgeTone> = {
  requested: "info",
  received: "neutral",
  selected: "success",
  declined: "outline",
};

export const MONEY_FIELD_LABELS: Record<(typeof MONEY_FIELDS)[number], string> = {
  labour: "Labor",
  materials: "Materials",
  equipment: "Equipment",
  travel: "Travel",
  discount: "Discount",
  tax: "Tax",
};
