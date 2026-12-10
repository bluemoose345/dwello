import Link from "next/link";
import { FilePlus } from "lucide-react";
import { ChangeOrderForm } from "@/components/finance/ApprovalActions";
import { ApprovalStatusBadge } from "@/components/finance/QuoteBadges";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { formatMoney } from "@/modules/finance/money";
import type { WorkOrderChanges } from "@/modules/finance/change-orders";

/** Additional scope on authorized work (manager work order detail). */
export function ChangeOrdersCard({
  orgSlug,
  basePath,
  workOrderId,
  rowVersion,
  data,
}: {
  orgSlug: string;
  basePath: string;
  workOrderId: string;
  rowVersion: number;
  data: WorkOrderChanges;
}) {
  return (
    <Card title={`Changes (${data.items.length})`} icon={<FilePlus size={16} aria-hidden="true" />}>
      <div className="dw-stack">
        {data.items.length > 0 ? (
          <DataTable
            caption="Changes"
            rows={data.items}
            rowKey={(change) => change.id}
            columns={[
              { key: "number", header: "Change", render: (change) => `Change ${change.number}` },
              { key: "scope", header: "Scope", render: (change) => <span className="dw-table__text">{change.scope}</span> },
              { key: "amount", header: "Amount", align: "right", render: (change) => formatMoney(change.amount, change.currency) },
              {
                key: "approval",
                header: "Approval",
                render: (change) => (change.approvalId ? <Link href={`${basePath}/approvals/${change.approvalId}`}>{change.approvalReference}</Link> : "–"),
              },
              { key: "status", header: "Status", render: (change) => <ApprovalStatusBadge status={change.status} /> },
            ]}
          />
        ) : null}
        {data.canAuthorize || data.canRequest ? (
          <ChangeOrderForm
            key={`${rowVersion}-${data.items.length}`}
            orgSlug={orgSlug}
            workOrderId={workOrderId}
            rowVersion={rowVersion}
            canAuthorize={data.canAuthorize}
            canRequest={data.canRequest}
          />
        ) : null}
      </div>
    </Card>
  );
}
