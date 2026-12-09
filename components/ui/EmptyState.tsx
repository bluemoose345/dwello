import type { ReactNode } from "react";

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="dw-empty">
      <span className="dw-empty__title">{title}</span>
      {children ? <p className="dw-mt-0 dw-mb-0">{children}</p> : null}
      {action}
    </div>
  );
}
