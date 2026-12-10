import type { ReactNode } from "react";

/** A secondary button that opens its form in place (.dw-disclosure). */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="dw-disclosure">
      <summary className="dw-button dw-button--secondary">{label}</summary>
      {children}
    </details>
  );
}
