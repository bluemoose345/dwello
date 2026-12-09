import type { ReactNode } from "react";

export function Kpi({ icon, value, label }: { icon: ReactNode; value: ReactNode; label: string }) {
  return (
    <div className="dw-kpi">
      <span className="dw-kpi__icon" aria-hidden="true">
        {icon}
      </span>
      <div>
        <span className="dw-kpi__value dw-number">{value}</span>
        <span className="dw-kpi__label">{label}</span>
      </div>
    </div>
  );
}
