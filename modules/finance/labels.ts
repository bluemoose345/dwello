import type { BadgeTone } from "@/components/ui/Badge";
import type {
  APPROVAL_ACTIONS,
  APPROVAL_STATUSES,
  AUTHORIZATION_KINDS,
  INVOICE_LINE_KINDS,
  INVOICE_REVIEW_OUTCOMES,
  INVOICE_STATUSES,
  MONEY_FIELDS,
  PAYMENT_METHODS,
  QUOTE_STATUSES,
} from "@/modules/finance/schema";

/** Title Case names for finance values, shared by every portal. */
export const QUOTE_STATUS_LABELS: Record<(typeof QUOTE_STATUSES)[number], string> = {
  requested: "Requested",
  received: "Received",
  selected: "Selected",
  declined: "Declined",
};

/** The contractor's own view of its quote. */
export const CONTRACTOR_QUOTE_LABELS: Record<(typeof QUOTE_STATUSES)[number], string> = {
  requested: "Requested",
  received: "Sent",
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

export const APPROVAL_STATUS_LABELS: Record<(typeof APPROVAL_STATUSES)[number], string> = {
  pending: "Pending",
  info_requested: "Question Asked",
  approved: "Approved",
  declined: "Declined",
  withdrawn: "Withdrawn",
};

export const APPROVAL_STATUS_TONES: Record<(typeof APPROVAL_STATUSES)[number], BadgeTone> = {
  pending: "warning",
  info_requested: "info",
  approved: "success",
  declined: "danger",
  withdrawn: "outline",
};

export const APPROVAL_ACTION_LABELS: Record<(typeof APPROVAL_ACTIONS)[number], string> = {
  requested: "Approval Requested",
  approved: "Approved",
  declined: "Declined",
  info_requested: "Question",
  responded: "Answer",
  withdrawn: "Withdrawn",
};

export const AUTHORIZATION_KIND_LABELS: Record<(typeof AUTHORIZATION_KINDS)[number], string> = {
  delegated: "Delegated",
  approved: "Approved",
  emergency: "Emergency",
};

export const INVOICE_STATUS_LABELS: Record<(typeof INVOICE_STATUSES)[number], string> = {
  received: "Received",
  verified: "Verified",
  disputed: "Disputed",
  voided: "Void",
};

export const INVOICE_STATUS_TONES: Record<(typeof INVOICE_STATUSES)[number], BadgeTone> = {
  received: "warning",
  verified: "success",
  disputed: "danger",
  voided: "outline",
};

export const INVOICE_LINE_KIND_LABELS: Record<(typeof INVOICE_LINE_KINDS)[number], string> = {
  labour: "Labor",
  materials: "Materials",
  equipment: "Equipment",
  travel: "Travel",
  other: "Other",
};

export const INVOICE_REVIEW_LABELS: Record<(typeof INVOICE_REVIEW_OUTCOMES)[number], string> = {
  verified: "Verified",
  disputed: "Disputed",
  voided: "Voided",
};

export const INVOICE_CHECK_LABELS = {
  contractor: "Contractor Matches",
  duplicate: "No Duplicate",
  completion: "Work Complete",
  authorization: "Within Authorized",
  attachment: "Copy Attached",
} as const;

export const PAYMENT_METHOD_LABELS: Record<(typeof PAYMENT_METHODS)[number], string> = {
  check: "Check",
  bank_transfer: "Bank Transfer",
  card: "Card",
  cash: "Cash",
  other: "Other",
};

export const PAYMENT_ENTRY_LABELS = {
  payment: "Payment",
  reversal: "Reversal",
  credit: "Credit",
} as const;

/** Approval numbers (APR-000001) are not shown anywhere; older stored text (timeline, notifications, reminders) still carries them. */
export function withoutApprovalNumber(text: string): string {
  return text
    .replace(/\bAPR-\d+(?: · )?/g, "")
    .replace(/(?: · )+$/, "")
    .trim();
}
