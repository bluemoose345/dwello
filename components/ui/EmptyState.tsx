import type { ReactNode } from "react";

/** An empty list or missing record: a short Title Case title and, at most, one action. No explanatory text. */
export function EmptyState({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="dw-empty">
      <span className="dw-empty__title">{title}</span>
      {action}
    </div>
  );
}
