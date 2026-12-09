import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info" | "outline";

/** Status text is always written out, so meaning never depends on color alone. */
export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  const className = tone === "neutral" ? "dw-badge" : `dw-badge dw-badge--${tone}`;
  return <span className={className}>{children}</span>;
}
