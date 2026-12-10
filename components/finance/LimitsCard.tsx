import { Scale } from "lucide-react";
import { LimitsForm } from "@/components/finance/ApprovalActions";
import { Card } from "@/components/ui/Card";
import { formatMoney, moneyInput } from "@/modules/finance/money";
import type { ApprovalLimits } from "@/modules/finance/authority";

/** A property's approval limits: the form for owners and administrators, the figures for other approvers. */
export function LimitsCard({
  orgSlug,
  portal,
  propertyId,
  limits,
  currency,
}: {
  orgSlug: string;
  portal: "manager" | "landlord";
  propertyId: string;
  limits: ApprovalLimits & { canManage: boolean };
  currency: string;
}) {
  const show = (cents: number | null) => (cents === null ? "None" : formatMoney(cents, currency));
  return (
    <Card title="Approval Limits" icon={<Scale size={16} aria-hidden="true" />}>
      {limits.canManage ? (
        <LimitsForm
          key={limits.rowVersion ?? 0}
          orgSlug={orgSlug}
          portal={portal}
          propertyId={propertyId}
          rowVersion={limits.rowVersion}
          delegatedLimit={limits.delegatedLimit === null ? "" : moneyInput(limits.delegatedLimit)}
          emergencyLimit={limits.emergencyLimit === null ? "" : moneyInput(limits.emergencyLimit)}
          quotesRequired={limits.quotesRequired}
        />
      ) : (
        <dl className="dw-details">
          <div>
            <dt>Approval Limit</dt>
            <dd>{show(limits.delegatedLimit)}</dd>
          </div>
          <div>
            <dt>Emergency Limit</dt>
            <dd>{show(limits.emergencyLimit)}</dd>
          </div>
          <div>
            <dt>Quotes Required</dt>
            <dd>{limits.quotesRequired}</dd>
          </div>
        </dl>
      )}
    </Card>
  );
}
