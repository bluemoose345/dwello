import type { ReactNode } from "react";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";

type Tone = "info" | "success" | "warning" | "danger";

const ICONS = { info: Info, success: Info, warning: TriangleAlert, danger: CircleAlert };

export function Alert({ tone = "info", title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  const Icon = ICONS[tone];
  return (
    <div className={`dw-alert dw-alert--${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <Icon size={16} aria-hidden="true" />
      <div>
        {title ? <strong>{title} </strong> : null}
        {children}
      </div>
    </div>
  );
}
