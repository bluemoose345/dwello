import type { ReactNode } from "react";

export function Kpi({ icon, value, label, tone }: { icon: ReactNode; value: ReactNode; label: string; tone?: "danger" }) {
  return (
    <div className={tone === "danger" ? "dw-kpi dw-kpi--danger" : "dw-kpi"}>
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
