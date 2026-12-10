"use client";

import { useActionState, useState } from "react";
import { cancelInvoiceMoneyAction, recordCreditAction, recordPaymentAction, type InvoiceActionState } from "@/app/o/[orgSlug]/invoice-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { PAYMENT_METHOD_LABELS } from "@/modules/finance/labels";
import { centsToDecimal } from "@/modules/finance/money";

const METHODS = Object.entries(PAYMENT_METHOD_LABELS);

interface InvoiceRef {
  orgSlug: string;
  invoiceId: string;
  rowVersion: number;
}

function Hidden({ orgSlug, invoiceId, rowVersion }: InvoiceRef) {
  return (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
    </>
  );
}

function Buttons({ pending, label, onCancel, danger }: { pending: boolean; label: string; onCancel: () => void; danger?: boolean }) {
  return (
    <div className="dw-inline">
      <button type="submit" className={`dw-button${danger ? " dw-button--danger" : ""}`} disabled={pending} aria-disabled={pending}>
        {pending ? "Saving…" : label}
      </button>
      <button type="button" className="dw-button dw-button--quiet" onClick={onCancel} disabled={pending}>
        Cancel
      </button>
    </div>
  );
}

/** Record Payment and Add Credit, opened one at a time. */
export function InvoiceMoneyForms({ invoice, today, outstanding, canPay, canCredit }: { invoice: InvoiceRef; today: string; outstanding: number; canPay: boolean; canCredit: boolean }) {
  const [open, setOpen] = useState<"payment" | "credit" | null>(null);
  if (open === "payment") return <PaymentForm invoice={invoice} today={today} outstanding={outstanding} onClose={() => setOpen(null)} />;
  if (open === "credit") return <CreditForm invoice={invoice} today={today} onClose={() => setOpen(null)} />;
  return (
    <div className="dw-inline">
      {canPay ? (
        <button type="button" className="dw-button" onClick={() => setOpen("payment")}>
          Record Payment
        </button>
      ) : null}
      {canCredit ? (
        <button type="button" className="dw-button dw-button--secondary" onClick={() => setOpen("credit")}>
          Add Credit
        </button>
      ) : null}
    </div>
  );
}

function PaymentForm({ invoice, today, outstanding, onClose }: { invoice: InvoiceRef; today: string; outstanding: number; onClose: () => void }) {
  const [state, action, pending] = useActionState<InvoiceActionState, FormData>(recordPaymentAction, {});
  const values = state.values;
  return (
    <form action={action} className="dw-stack">
      <Hidden {...invoice} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="payment-date" name="paidOn" type="date" label="Date" defaultValue={values?.paidOn ?? today} required />
        <SelectField id="payment-method" name="method" label="Method" defaultValue={values?.method ?? "check"}>
          {METHODS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
        <Field id="payment-reference" name="transactionReference" label="Reference" maxLength={100} autoComplete="off" defaultValue={values?.transactionReference} />
        <Field id="payment-amount" name="amount" label="Amount" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={values?.amount ?? centsToDecimal(outstanding)} required />
      </div>
      <TextAreaField id="payment-note" name="note" label="Note" maxLength={2000} rows={2} defaultValue={values?.note} />
      <Buttons pending={pending} label="Record Payment" onCancel={onClose} />
    </form>
  );
}

function CreditForm({ invoice, today, onClose }: { invoice: InvoiceRef; today: string; onClose: () => void }) {
  const [state, action, pending] = useActionState<InvoiceActionState, FormData>(recordCreditAction, {});
  const values = state.values;
  return (
    <form action={action} className="dw-stack">
      <Hidden {...invoice} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="credit-number" name="externalReference" label="Credit Number" maxLength={100} autoComplete="off" defaultValue={values?.externalReference} required />
        <Field id="credit-date" name="creditDate" type="date" label="Date" defaultValue={values?.creditDate ?? today} required />
        <Field id="credit-amount" name="amount" label="Amount" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={values?.amount} required />
      </div>
      <TextAreaField id="credit-reason" name="reason" label="Reason" maxLength={2000} rows={2} defaultValue={values?.reason} required />
      <Buttons pending={pending} label="Add Credit" onCancel={onClose} />
    </form>
  );
}

/** Reverse (payment) or Void (credit) one entry, with a reason. */
export function CancelEntryForm({ orgSlug, entryId, entryType }: { orgSlug: string; entryId: string; entryType: "payment" | "credit" }) {
  const [state, action, pending] = useActionState<InvoiceActionState, FormData>(cancelInvoiceMoneyAction, {});
  const [open, setOpen] = useState(false);
  const label = entryType === "credit" ? "Void" : "Reverse";
  if (!open && !state.error) {
    return (
      <button type="button" className="dw-button dw-button--quiet dw-button--small" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <form action={action} className="dw-stack dw-entry-cancel">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="entryId" value={entryId} />
      <input type="hidden" name="entryType" value={entryType} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id={`cancel-${entryId}`} name="reason" label="Reason" maxLength={2000} rows={2} defaultValue={state.values?.note} required />
      <Buttons pending={pending} label={label} onCancel={() => setOpen(false)} danger />
    </form>
  );
}
