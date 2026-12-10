import { notFound } from "next/navigation";
import { Receipt } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { InvoiceForm } from "@/components/finance/InvoiceActions";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { formatMoney } from "@/modules/finance/money";
import { invoiceTarget } from "@/modules/finance/invoices";
import { localToday } from "@/modules/finance/quotes";

/** Records a contractor's invoice against a work order (manager portal). */
export async function InvoiceNewScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "manager");
  const target = await inWorkspace(context, (tx) => invoiceTarget(tx, context, workOrderId));
  if (!target) notFound();
  const base = portalBase(slug, "manager");
  const currency = context.organization.currency;
  return (
    <>
      <PageHeader
        title="Record Invoice"
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: "Work Orders", href: `${base}/work-orders` },
          { label: target.reference, href: `${base}/work-orders/${target.id}` },
          { label: "Record Invoice" },
        ]}
      />
      <div className="dw-grid dw-grid--main-aside">
        <Card title="Invoice" icon={<Receipt size={16} aria-hidden="true" />}>
          <InvoiceForm orgSlug={slug} workOrderId={target.id} today={localToday(context.organization.timezone)} currency={currency} />
        </Card>
        <Card title="Work Order">
          <dl className="dw-details">
            <div>
              <dt>Work Order</dt>
              <dd>{`${target.reference} · ${target.title}`}</dd>
            </div>
            <div>
              <dt>Property</dt>
              <dd>{target.propertyName}</dd>
            </div>
            <div>
              <dt>Contractor</dt>
              <dd>{target.contractorName}</dd>
            </div>
            <div>
              <dt>Authorized</dt>
              <dd>{target.authorized === null ? "–" : formatMoney(target.authorized, currency)}</dd>
            </div>
            <div>
              <dt>Invoiced</dt>
              <dd>{formatMoney(target.invoiced, currency)}</dd>
            </div>
          </dl>
        </Card>
      </div>
    </>
  );
}
