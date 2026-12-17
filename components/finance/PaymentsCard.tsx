import { Banknote, Wallet } from "lucide-react";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { CancelEntryForm, InvoiceMoneyForms } from "@/components/finance/PaymentActions";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { PAYMENT_ENTRY_LABELS, PAYMENT_METHOD_LABELS } from "@/modules/finance/labels";
import { formatMoney } from "@/modules/finance/money";
import type { InvoiceMoneyEntry, InvoicePayments } from "@/modules/finance/payments";

/** Total, paid, credits and outstanding, with Record Payment and Add Credit for staff. */
export function BalanceCard({
  payments,
  total,
  currency,
  actions,
}: {
  payments: InvoicePayments;
  total: number;
  currency: string;
  actions: { orgSlug: string; invoiceId: string; rowVersion: number; today: string } | null;
}) {
  const money = (cents: number) => formatMoney(cents, currency);
  const showForms = actions !== null && (payments.canPay || payments.canCredit);
  return (
    <Card title="Balance" icon={<Wallet size={16} aria-hidden="true" />}>
      <div className="dw-stack">
        <dl className="dw-amounts">
          <div>
            <dt>Total</dt>
            <dd>{money(total)}</dd>
          </div>
          <div>
            <dt>Paid</dt>
            <dd>{money(payments.paid)}</dd>
          </div>
          {payments.credited > 0 ? (
            <div>
              <dt>Credits</dt>
              <dd>{money(payments.credited)}</dd>
            </div>
          ) : null}
          <div className="dw-amounts__total">
            <dt>Outstanding</dt>
            <dd>{money(payments.outstanding)}</dd>
          </div>
        </dl>
        {showForms && actions ? (
          <InvoiceMoneyForms
            key={actions.rowVersion}
            invoice={{ orgSlug: actions.orgSlug, invoiceId: actions.invoiceId, rowVersion: actions.rowVersion }}
            today={actions.today}
            outstanding={payments.outstanding}
            canPay={payments.canPay}
            canCredit={payments.canCredit}
          />
        ) : null}
      </div>
    </Card>
  );
}

/** Payments, reversals and credits on the invoice, oldest first. */
export function PaymentsCard({ payments, currency, orgSlug, staff }: { payments: InvoicePayments; currency: string; orgSlug: string; staff: boolean }) {
  return (
    <Card title={`Payments (${payments.entries.length})`} icon={<Banknote size={16} aria-hidden="true" />} padded={false}>
      <DataTable<InvoiceMoneyEntry>
        caption="Payments"
        rows={payments.entries}
        rowKey={(entry) => entry.id}
        columns={[
          { key: "date", header: "Date", render: (entry) => formatDay(entry.date) },
          {
            key: "type",
            header: "Type",
            render: (entry) => (
              <>
                <span className="dw-table__primary">{entry.method ? `${PAYMENT_ENTRY_LABELS[entry.type]} · ${PAYMENT_METHOD_LABELS[entry.method]}` : PAYMENT_ENTRY_LABELS[entry.type]}</span>
                {entry.byName ? <span className="dw-table__secondary">{entry.byName}</span> : null}
              </>
            ),
          },
          { key: "reference", header: "Reference", render: (entry) => entry.externalReference ?? "–" },
          { key: "note", header: "Note", render: (entry) => (entry.note ? <span className="dw-table__text">{entry.note}</span> : "–") },
          {
            key: "amount",
            header: "Amount",
            align: "right",
            render: (entry) => formatMoney(entry.type === "reversal" ? -entry.amount : entry.amount, currency),
          },
          {
            key: "state",
            header: "Status",
            render: (entry) =>
              entry.cancelled ? (
                <Badge tone="outline">{entry.type === "credit" ? "Void" : "Reversed"}</Badge>
              ) : staff && entry.canCancel ? (
                <CancelEntryForm orgSlug={orgSlug} entryId={entry.id} entryType={entry.type === "credit" ? "credit" : "payment"} />
              ) : null,
          },
        ]}
      />
    </Card>
  );
}
