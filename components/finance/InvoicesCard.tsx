import Link from "next/link";
import { Receipt } from "lucide-react";
import { InvoiceStatusBadge } from "@/components/finance/QuoteBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { formatMoney } from "@/modules/finance/money";
import type { WorkOrderInvoices } from "@/modules/finance/invoices";

/** Invoices against a work order, with invoiced and variance (manager work order detail). */
export function InvoicesCard({ basePath, workOrderId, data, currency }: { basePath: string; workOrderId: string; data: WorkOrderInvoices; currency: string }) {
  return (
    <Card
      title={`Invoices (${data.items.length})`}
      icon={<Receipt size={16} aria-hidden="true" />}
      actions={
        data.canRecord ? (
          <ButtonLink href={`${basePath}/work-orders/${workOrderId}/invoices/new`} variant="secondary" size="small">
            Record Invoice
          </ButtonLink>
        ) : undefined
      }
    >
      {data.items.length > 0 ? (
        <div className="dw-stack">
          <dl className="dw-details">
            <div>
              <dt>Invoiced</dt>
              <dd>{formatMoney(data.invoiced, currency)}</dd>
            </div>
            <div>
              <dt>Variance</dt>
              <dd>{data.variance === null ? "–" : data.variance > 0 ? <Badge tone="danger">{formatMoney(data.variance, currency)}</Badge> : formatMoney(data.variance, currency)}</dd>
            </div>
          </dl>
          <DataTable
            caption="Invoices"
            rows={data.items}
            rowKey={(item) => item.id}
            columns={[
              { key: "invoice", header: "Invoice", render: (item) => <Link href={`${basePath}/invoices/${item.id}`}>{item.reference}</Link> },
              { key: "number", header: "Invoice Number", render: (item) => item.externalReference },
              { key: "date", header: "Date", render: (item) => formatDay(item.invoiceDate) },
              { key: "amount", header: "Amount", align: "right", render: (item) => formatMoney(item.amount, item.currency) },
              { key: "status", header: "Status", render: (item) => <InvoiceStatusBadge status={item.status} total={item.total} outstanding={item.outstanding} /> },
            ]}
          />
        </div>
      ) : null}
    </Card>
  );
}
