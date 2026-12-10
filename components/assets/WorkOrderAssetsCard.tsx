import Link from "next/link";
import { Boxes } from "lucide-react";
import { LinkAssetForm, UnlinkAssetButton } from "@/components/assets/AssetForms";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Disclosure } from "@/components/ui/Disclosure";
import { COVERAGE_LABELS, WARRANTY_STATE_LABELS, WARRANTY_STATE_TONES } from "@/modules/assets/labels";
import type { WorkOrderAssets } from "@/modules/assets/service";

/** Assets a work order is about, with any warranty that may cover the work (spec 10: flag coverage before paid work). */
export function WorkOrderAssetsCard({ orgSlug, basePath, workOrderId, data, open }: { orgSlug: string; basePath: string; workOrderId: string; data: WorkOrderAssets; open: boolean }) {
  const canLink = data.canManage && open && data.options.length > 0;
  if (data.linked.length === 0 && !canLink) return null;
  return (
    <Card title={`Assets (${data.linked.length})`} icon={<Boxes size={16} aria-hidden="true" />}>
      <div className="dw-stack">
        {data.linked.length > 0 ? (
          <ul className="dw-list">
            {data.linked.map((asset) => (
              <li key={asset.id} className="dw-between">
                <div>
                  <Link className="dw-table__primary" href={`${basePath}/assets/${asset.id}`}>
                    {asset.name}
                  </Link>
                  <span className="dw-table__secondary">{[asset.reference, asset.location].filter(Boolean).join(" · ")}</span>
                  {asset.warranty.state === "active" || asset.warranty.state === "expiring" ? (
                    <span className="dw-inline">
                      <Badge tone={WARRANTY_STATE_TONES[asset.warranty.state]}>{WARRANTY_STATE_LABELS[asset.warranty.state]}</Badge>
                      <span className="dw-small">
                        {[asset.warranty.provider, asset.warranty.coverage ? COVERAGE_LABELS[asset.warranty.coverage] : null, formatDay(asset.warranty.endsOn)].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  ) : null}
                </div>
                {data.canManage ? <UnlinkAssetButton orgSlug={orgSlug} workOrderId={workOrderId} assetId={asset.id} name={asset.name} /> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {canLink ? (
          <Disclosure label="Link Asset">
            <LinkAssetForm orgSlug={orgSlug} workOrderId={workOrderId} options={data.options} />
          </Disclosure>
        ) : null}
      </div>
    </Card>
  );
}
