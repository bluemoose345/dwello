"use client";

import { useActionState, useState, type ReactNode } from "react";
import {
  declineQuoteAction,
  recordQuoteVersionAction,
  requestQuoteAction,
  selectQuoteAction,
  type QuoteActionState,
} from "@/app/o/[orgSlug]/manager/work-orders/quote-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { MONEY_FIELD_LABELS } from "@/modules/finance/labels";
import { formatMoney, moneyInput, parseCents } from "@/modules/finance/money";
import { MONEY_FIELDS } from "@/modules/finance/schema";
import type { MoneyField, QuoteVersionView } from "@/modules/finance/quotes";

function Submit({ pending, children, pendingLabel, secondary }: { pending: boolean; children: ReactNode; pendingLabel: string; secondary?: boolean }) {
  return (
    <button type="submit" className={secondary ? "dw-button dw-button--secondary" : "dw-button"} disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

/** Ask an active contractor for a quote on this work order. */
export function RequestQuoteForm({ orgSlug, workOrderId, contractors }: { orgSlug: string; workOrderId: string; contractors: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<QuoteActionState, FormData>(requestQuoteAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-row">
        <SelectField id="quote-contractor" name="contractorId" label="Contractor" defaultValue={state.values?.contractorId ?? ""} required>
          <option value="" disabled>
            Select…
          </option>
          {contractors.map((contractor) => (
            <option key={contractor.id} value={contractor.id}>
              {contractor.name}
            </option>
          ))}
        </SelectField>
        <Field id="quote-due" name="dueOn" type="date" label="Due Date" defaultValue={state.values?.dueOn} />
        <Submit pending={pending} pendingLabel="Requesting…" secondary>
          Request Quote
        </Submit>
      </div>
    </form>
  );
}

function amountsFrom(latest: QuoteVersionView | null, values?: Record<string, string>): Record<MoneyField, string> {
  const amounts = {} as Record<MoneyField, string>;
  for (const field of MONEY_FIELDS) amounts[field] = values?.[field] ?? (latest ? moneyInput(latest.amounts[field]) : "");
  return amounts;
}

function liveTotal(amounts: Record<MoneyField, string>): number | null {
  const cents = {} as Record<MoneyField, number>;
  for (const field of MONEY_FIELDS) {
    const value = parseCents(amounts[field]);
    if (value === null) return null;
    cents[field] = value;
  }
  return cents.labour + cents.materials + cents.equipment + cents.travel - cents.discount + cents.tax;
}

/**
 * Records the figures a contractor sent as the next version. A revision starts
 * from the latest version's figures; every save is kept.
 */
export function QuoteVersionForm({
  orgSlug,
  quoteId,
  latest,
  today,
  currency,
  contractor = false,
  submit = recordQuoteVersionAction,
}: {
  orgSlug: string;
  quoteId: string;
  latest: QuoteVersionView | null;
  today: string;
  currency: string;
  /** The contractor's own form: sent today, so no Received date. */
  contractor?: boolean;
  submit?: (state: QuoteActionState, formData: FormData) => Promise<QuoteActionState>;
}) {
  const [state, action, pending] = useActionState<QuoteActionState, FormData>(submit, {});
  const [open, setOpen] = useState(!latest);
  const [amounts, setAmounts] = useState(() => amountsFrom(latest, state.values));
  if (!open && !state.error) {
    return (
      <div className="dw-inline">
        <button type="button" className="dw-button dw-button--secondary dw-button--small" onClick={() => setOpen(true)}>
          {contractor ? "Revise Quote" : "Record Revision"}
        </button>
      </div>
    );
  }
  const total = liveTotal(amounts);
  const values = state.values;
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="quoteId" value={quoteId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid dw-form-grid--3">
        {contractor ? null : <Field id="quote-received" name="receivedOn" type="date" label="Received" defaultValue={values?.receivedOn ?? today} required />}
        <Field id="quote-valid" name="validUntil" type="date" label="Valid Until" defaultValue={values?.validUntil ?? latest?.validUntil ?? ""} />
        <Field id="quote-number" name="externalReference" label="Quote Number" maxLength={100} defaultValue={values?.externalReference ?? latest?.externalReference ?? ""} />
      </div>
      <div className="dw-form-grid dw-form-grid--3">
        {MONEY_FIELDS.map((field) => (
          <Field
            key={field}
            id={`quote-${field}`}
            name={field}
            label={MONEY_FIELD_LABELS[field]}
            inputMode="decimal"
            autoComplete="off"
            maxLength={20}
            value={amounts[field]}
            onChange={(event) => setAmounts((current) => ({ ...current, [field]: event.target.value }))}
          />
        ))}
      </div>
      <div className="dw-between dw-amounts__total" aria-live="polite">
        <span>Total</span>
        <span>{total === null ? "–" : formatMoney(total, currency)}</span>
      </div>
      <TextAreaField id="quote-scope" name="scope" label="Scope" maxLength={4000} defaultValue={values?.scope ?? latest?.scope ?? ""} required />
      <TextAreaField id="quote-exclusions" name="exclusions" label="Exclusions" maxLength={2000} defaultValue={values?.exclusions ?? latest?.exclusions ?? ""} />
      <div className="dw-form-grid dw-form-grid--3">
        <Field id="quote-start" name="estimatedStart" type="date" label="Start Date" defaultValue={values?.estimatedStart ?? latest?.estimatedStart ?? ""} />
        <Field id="quote-duration" name="duration" label="Duration" maxLength={100} defaultValue={values?.duration ?? latest?.duration ?? ""} />
        <Field id="quote-warranty" name="warranty" label="Warranty" maxLength={500} defaultValue={values?.warranty ?? latest?.warranty ?? ""} />
      </div>
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel={contractor ? "Sending…" : "Saving…"}>
          {contractor ? "Send Quote" : "Save"}
        </Submit>
        {latest ? (
          <button type="button" className="dw-button dw-button--quiet" onClick={() => setOpen(false)}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Select (reason required) or decline the quote. */
export function QuoteDecisionForm({ orgSlug, quoteId, versionId, rowVersion }: { orgSlug: string; quoteId: string; versionId: string | null; rowVersion: number }) {
  const [selectState, selectAction, selecting] = useActionState<QuoteActionState, FormData>(selectQuoteAction, {});
  const [declineState, declineAction, declining] = useActionState<QuoteActionState, FormData>(declineQuoteAction, {});
  const error = selectState.error ?? declineState.error;
  const pending = selecting || declining;
  return (
    <form action={versionId ? selectAction : declineAction} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="quoteId" value={quoteId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {versionId ? <input type="hidden" name="versionId" value={versionId} /> : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <TextAreaField id="quote-reason" name="note" label="Reason" maxLength={2000} defaultValue={selectState.values?.note ?? declineState.values?.note} />
      <div className="dw-inline">
        {versionId ? (
          <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
            {selecting ? "Selecting…" : "Select Quote"}
          </button>
        ) : null}
        <button type="submit" formAction={declineAction} className="dw-button dw-button--secondary" disabled={pending} aria-disabled={pending}>
          {declining ? "Declining…" : "Decline"}
        </button>
      </div>
    </form>
  );
}
