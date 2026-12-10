"use client";

import { useActionState, useState } from "react";
import { Trash2 } from "lucide-react";
import { recordInvoiceAction, reviewInvoiceAction, voidInvoiceAction, type InvoiceActionState } from "@/app/o/[orgSlug]/invoice-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { INVOICE_LINE_KIND_LABELS } from "@/modules/finance/labels";
import { formatMoney, lineAmount, parseCents, parseQuantity } from "@/modules/finance/money";

type Line = { key: number; kind: string; description: string; quantity: string; unitPrice: string };
const KINDS = Object.entries(INVOICE_LINE_KIND_LABELS);

function Busy({ pending, label, busy, secondary, danger, name, value }: { pending: boolean; label: string; busy: string; secondary?: boolean; danger?: boolean; name?: string; value?: string }) {
  const variant = danger ? " dw-button--danger" : secondary ? " dw-button--secondary" : "";
  return (
    <button type="submit" name={name} value={value} className={`dw-button${variant}`} disabled={pending} aria-disabled={pending}>
      {pending ? busy : label}
    </button>
  );
}

/** Each line's amount, or null while a quantity or price isn't valid yet. */
function amounts(lines: Line[]): (number | null)[] {
  return lines.map((line) => {
    if (!line.description && !line.unitPrice) return 0;
    const quantity = parseQuantity(line.quantity);
    const price = parseCents(line.unitPrice);
    return quantity === null || price === null ? null : lineAmount(quantity, price);
  });
}

/** Records a contractor's invoice: number, dates, itemized lines and tax, with a live total. */
export function InvoiceForm({
  orgSlug,
  workOrderId,
  today,
  currency,
  contractor = false,
  submit = recordInvoiceAction,
}: {
  orgSlug: string;
  workOrderId: string;
  today: string;
  currency: string;
  /** The contractor's own form: received today, so no Received date. */
  contractor?: boolean;
  submit?: (state: InvoiceActionState, formData: FormData) => Promise<InvoiceActionState>;
}) {
  const [state, action, pending] = useActionState<InvoiceActionState, FormData>(submit, {});
  const [next, setNext] = useState(2);
  const [lines, setLines] = useState<Line[]>(() =>
    state.lines && state.lines.length > 0 ? state.lines.map((line, index) => ({ key: index, ...line })) : [{ key: 0, kind: "labour", description: "", quantity: "1", unitPrice: "" }, { key: 1, kind: "materials", description: "", quantity: "1", unitPrice: "" }],
  );
  const [tax, setTax] = useState(state.values?.tax ?? "");
  const values = state.values;
  const lineAmounts = amounts(lines);
  const subtotal = lineAmounts.every((amount) => amount !== null) ? lineAmounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0) : null;
  const taxCents = parseCents(tax);
  const total = subtotal === null || taxCents === null ? null : subtotal + taxCents;
  const update = (key: number, field: keyof Omit<Line, "key">, value: string) => setLines((current) => current.map((line) => (line.key === key ? { ...line, [field]: value } : line)));

  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="invoice-number" name="externalReference" label="Invoice Number" maxLength={100} defaultValue={values?.externalReference} required />
        <Field id="invoice-date" name="invoiceDate" type="date" label="Invoice Date" defaultValue={values?.invoiceDate ?? today} required />
        <Field id="invoice-due" name="dueOn" type="date" label="Due Date" defaultValue={values?.dueOn} />
        {contractor ? null : <Field id="invoice-received" name="receivedOn" type="date" label="Received" defaultValue={values?.receivedOn ?? today} />}
      </div>
      <div className="dw-table-wrap">
        <table className="dw-table dw-lines">
          <caption className="dw-visually-hidden">Lines</caption>
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Description</th>
              <th scope="col">Quantity</th>
              <th scope="col">Unit Price</th>
              <th scope="col" className="dw-text-right">
                Amount
              </th>
              <th scope="col">
                <span className="dw-visually-hidden">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={line.key}>
                <td className="dw-lines__kind">
                  <select name="lineKind" className="dw-select" aria-label={`Line ${index + 1} Type`} value={line.kind} onChange={(event) => update(line.key, "kind", event.target.value)}>
                    {KINDS.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="dw-lines__description">
                  <input
                    name="lineDescription"
                    className="dw-input"
                    aria-label={`Line ${index + 1} Description`}
                    maxLength={500}
                    value={line.description}
                    onChange={(event) => update(line.key, "description", event.target.value)}
                  />
                </td>
                <td className="dw-lines__number">
                  <input
                    name="lineQuantity"
                    className="dw-input"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={`Line ${index + 1} Quantity`}
                    maxLength={20}
                    value={line.quantity}
                    onChange={(event) => update(line.key, "quantity", event.target.value)}
                  />
                </td>
                <td className="dw-lines__number">
                  <input
                    name="linePrice"
                    className="dw-input"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={`Line ${index + 1} Unit Price`}
                    maxLength={20}
                    value={line.unitPrice}
                    onChange={(event) => update(line.key, "unitPrice", event.target.value)}
                  />
                </td>
                <td className="dw-text-right">{lineAmounts[index] === null ? "–" : formatMoney(lineAmounts[index] ?? 0, currency)}</td>
                <td>
                  {lines.length > 1 ? (
                    <button
                      type="button"
                      className="dw-button dw-button--quiet dw-button--icon"
                      aria-label={`Remove Line ${index + 1}`}
                      onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="dw-inline">
        <button
          type="button"
          className="dw-button dw-button--secondary dw-button--small"
          onClick={() => {
            setLines((current) => [...current, { key: next, kind: "other", description: "", quantity: "1", unitPrice: "" }]);
            setNext((value) => value + 1);
          }}
          disabled={lines.length >= 50}
        >
          Add Line
        </button>
      </div>
      <div className="dw-form-grid">
        <Field id="invoice-tax" name="tax" label="Tax" inputMode="decimal" autoComplete="off" maxLength={20} value={tax} onChange={(event) => setTax(event.target.value)} />
      </div>
      <dl className="dw-amounts">
        <div>
          <dt>Subtotal</dt>
          <dd>{subtotal === null ? "–" : formatMoney(subtotal, currency)}</dd>
        </div>
        <div className="dw-amounts__total">
          <dt>Total</dt>
          <dd>{total === null ? "–" : formatMoney(total, currency)}</dd>
        </div>
      </dl>
      <div className="dw-inline">
        <Busy pending={pending} label={contractor ? "Send Invoice" : "Record Invoice"} busy={contractor ? "Sending…" : "Saving…"} />
      </div>
    </form>
  );
}

/** Verify (a reason is needed when a check fails) or dispute with a reason. */
export function InvoiceReviewForm({ orgSlug, invoiceId, rowVersion, canDispute }: { orgSlug: string; invoiceId: string; rowVersion: number; canDispute: boolean }) {
  const [state, action, pending] = useActionState<InvoiceActionState, FormData>(reviewInvoiceAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id="invoice-note" name="note" label="Note" maxLength={2000} rows={3} defaultValue={state.values?.note} />
      <div className="dw-inline">
        <Busy pending={pending} label="Verify" busy="Saving…" name="outcome" value="verified" />
        {canDispute ? <Busy pending={pending} label="Dispute" busy="Saving…" name="outcome" value="disputed" secondary /> : null}
      </div>
    </form>
  );
}

/** Voids the invoice with a reason. */
export function VoidInvoiceForm({ orgSlug, invoiceId, rowVersion }: { orgSlug: string; invoiceId: string; rowVersion: number }) {
  const [state, action, pending] = useActionState<InvoiceActionState, FormData>(voidInvoiceAction, {});
  const [open, setOpen] = useState(false);
  if (!open && !state.error) {
    return (
      <div className="dw-inline">
        <button type="button" className="dw-button dw-button--quiet dw-button--small" onClick={() => setOpen(true)}>
          Void Invoice
        </button>
      </div>
    );
  }
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id="invoice-void-reason" name="reason" label="Reason" maxLength={2000} rows={2} defaultValue={state.values?.note} required />
      <div className="dw-inline">
        <Busy pending={pending} label="Void Invoice" busy="Saving…" danger />
        <button type="button" className="dw-button dw-button--quiet" onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </button>
      </div>
    </form>
  );
}
