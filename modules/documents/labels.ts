import type { DOCUMENT_CATEGORIES } from "@/modules/documents/schema";

/** Title Case names for document values, shared by every portal. */
export const DOCUMENT_CATEGORY_LABELS: Record<(typeof DOCUMENT_CATEGORIES)[number], string> = {
  lease: "Lease",
  lease_application: "Lease Application",
  insurance: "Insurance",
  warranty: "Warranty",
  manual: "Manual",
  inspection: "Inspection",
  compliance: "Compliance",
  contract: "Contract",
  quote: "Quote",
  invoice: "Invoice",
  receipt: "Receipt",
  other: "Other",
};

/** Largest file accepted, checked in the browser first and again on the server. */
export const MAX_DOCUMENT_BYTES = 4_000_000;

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Where a stored file is served; download asks the browser to save it. */
export function filePath(orgSlug: string, fileId: string, download = false): string {
  return `/o/${orgSlug}/files/${fileId}${download ? "?download=1" : ""}`;
}
