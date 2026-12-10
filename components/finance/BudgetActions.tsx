"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { createBudgetAction, reviseBudgetAction, type BudgetActionState } from "@/app/o/[orgSlug]/budget-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CATEGORY_LABELS } from "@/modules/maintenance/labels";
import { formatMoney, moneyInput, parseCents } from "@/modules/finance/money";

type Category = keyof typeof CATEGORY_LABELS;
const CATEGORIES = Object.entries(CATEGORY_LABELS) as [Category, string][];

/** One amount box per category, with the live total. */
function Amounts({ initial, currency }: { initial: Partial<Record<Category, string>>; currency: string }) {
  const [amounts, setAmounts] = useState(initial);
  const cents = CATEGORIES.map(([category]) => {
    const value = amounts[category]?.trim() ?? "";
    return value ? parseCents(value) : 0;
  });
  const total = cents.every((value) => value !== null) ? cents.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
  return (
    <>
      <div className="dw-form-grid">
        {CATEGORIES.map(([category, label]) => (
          <Field
            key={category}
            id={`budget-${category}`}
            name={`amount_${category}`}
            label={label}
            inputMode="decimal"
            autoComplete="off"
            maxLength={20}
            value={amounts[category] ?? ""}
            onChange={(event) => setAmounts((current) => ({ ...current, [category]: event.target.value }))}
          />
        ))}
      </div>
      <dl className="dw-amounts">
        <div className="dw-amounts__total">
          <dt>Total</dt>
          <dd>{total === null ? "–" : formatMoney(total, currency)}</dd>
        </div>
      </dl>
    </>
  );
}

function Hidden({ orgSlug, portal }: { orgSlug: string; portal: string }) {
  return (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
    </>
  );
}

/** New Budget: property, period and category amounts. */
export function BudgetForm({
  orgSlug,
  portal,
  properties,
  start,
  end,
  currency,
}: {
  orgSlug: string;
  portal: "manager" | "landlord";
  properties: { id: string; name: string }[];
  start: string;
  end: string;
  currency: string;
}) {
  const [state, action, pending] = useActionState<BudgetActionState, FormData>(createBudgetAction, {});
  const values = state.values;
  return (
    <form action={action} className="dw-stack">
      <Hidden orgSlug={orgSlug} portal={portal} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <SelectField id="budget-property" name="propertyId" label="Property" defaultValue={values?.propertyId ?? properties[0]?.id} required>
          {properties.map((property) => (
            <option key={property.id} value={property.id}>
              {property.name}
            </option>
          ))}
        </SelectField>
        <Field id="budget-start" name="periodStart" type="date" label="Start" defaultValue={values?.periodStart ?? start} required />
        <Field id="budget-end" name="periodEnd" type="date" label="End" defaultValue={values?.periodEnd ?? end} required />
      </div>
      <Amounts initial={values ?? {}} currency={currency} />
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : "Save Budget"}
        </button>
      </div>
    </form>
  );
}

/** Edit Budget: new amounts and the reason, saved as a revision. */
export function ReviseBudgetForm({
  orgSlug,
  portal,
  budgetId,
  rowVersion,
  amounts,
  currency,
  cancelHref,
}: {
  orgSlug: string;
  portal: "manager" | "landlord";
  budgetId: string;
  rowVersion: number;
  amounts: Partial<Record<Category, number>>;
  currency: string;
  cancelHref: string;
}) {
  const [state, action, pending] = useActionState<BudgetActionState, FormData>(reviseBudgetAction, {});
  const initial = state.values ?? Object.fromEntries(Object.entries(amounts).map(([category, cents]) => [category, moneyInput(cents ?? 0)]));
  return (
    <form action={action} className="dw-stack">
      <Hidden orgSlug={orgSlug} portal={portal} />
      <input type="hidden" name="budgetId" value={budgetId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Amounts initial={initial} currency={currency} />
      <TextAreaField id="budget-reason" name="note" label="Reason" maxLength={2000} rows={2} defaultValue={state.values?.note} required />
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : "Save Budget"}
        </button>
        <Link href={cancelHref} className="dw-button dw-button--quiet">
          Cancel
        </Link>
      </div>
    </form>
  );
}
