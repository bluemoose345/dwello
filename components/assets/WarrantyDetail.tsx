import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { COVERAGE_LABELS, WARRANTY_STATE_LABELS, WARRANTY_STATE_TONES } from "@/modules/assets/labels";
import type { CoveringWarranty } from "@/modules/assets/service";

/** A "Warranty" row for a details list: warranties that may cover the work, shown before anyone approves or pays. */
export function WarrantyDetail({ warranties }: { warranties: CoveringWarranty[] }) {
  if (warranties.length === 0) return null;
  return (
    <div>
      <dt>Warranty</dt>
      <dd>
        <div className="dw-stack-sm">
          {warranties.map((warranty) => (
            <span key={warranty.assetId} className="dw-inline">
              <Badge tone={WARRANTY_STATE_TONES[warranty.state]}>{WARRANTY_STATE_LABELS[warranty.state]}</Badge>
              <span className="dw-small">{[warranty.assetName, warranty.provider, COVERAGE_LABELS[warranty.coverage], formatDay(warranty.endsOn)].join(" · ")}</span>
            </span>
          ))}
        </div>
      </dd>
    </div>
  );
}
