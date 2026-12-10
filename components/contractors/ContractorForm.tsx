"use client";

import Link from "next/link";
import { startTransition, useActionState, useRef, type FormEvent } from "react";
import { saveContractorAction, type ContractorActionState } from "@/app/o/[orgSlug]/manager/contractors/actions";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import { PhoneField } from "@/components/ui/PhoneField";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CONTRACTOR_STATUS_LABELS, TRADE_LABELS } from "@/modules/contractors/labels";

export interface ContractorFormValues {
  name: string;
  trades: string[];
  status: string;
  phone: string;
  email: string;
  website: string;
  addressLine1: string;
  city: string;
  region: string;
  postalCode: string;
  emergencyService: boolean;
  notes: string;
}

/** Add or edit a contractor. One form for both; status only when editing. */
export function ContractorForm({
  orgSlug,
  contractorsPath,
  contractor,
}: {
  orgSlug: string;
  contractorsPath: string;
  contractor?: { id: string; rowVersion: number; values: ContractorFormValues };
}) {
  const [state, formAction, pending] = useActionState<ContractorActionState, FormData>(saveContractorAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const echoed = state.values;
  const values: ContractorFormValues = echoed
    ? {
        name: String(echoed.name ?? ""),
        trades: Array.isArray(echoed.trades) ? echoed.trades : [],
        status: String(echoed.status ?? "active"),
        phone: String(echoed.phone ?? ""),
        email: String(echoed.email ?? ""),
        website: String(echoed.website ?? ""),
        addressLine1: String(echoed.addressLine1 ?? ""),
        city: String(echoed.city ?? ""),
        region: String(echoed.region ?? ""),
        postalCode: String(echoed.postalCode ?? ""),
        emergencyService: echoed.emergencyService === "on",
        notes: String(echoed.notes ?? ""),
      }
    : (contractor?.values ?? {
        name: "",
        trades: [],
        status: "active",
        phone: "",
        email: "",
        website: "",
        addressLine1: "",
        city: "",
        region: "",
        postalCode: "",
        emergencyService: false,
        notes: "",
      });

  function submit(allowDuplicate: boolean) {
    const form = formRef.current;
    if (!form || !form.reportValidity()) return;
    const data = new FormData(form);
    if (allowDuplicate) data.set("allowDuplicate", "on");
    startTransition(() => formAction(data));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(false);
  }

  return (
    <form ref={formRef} className="dw-stack" onSubmit={onSubmit} key={echoed ? JSON.stringify(echoed) : "initial"}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {contractor ? (
        <>
          <input type="hidden" name="contractorId" value={contractor.id} />
          <input type="hidden" name="rowVersion" value={contractor.rowVersion} />
        </>
      ) : null}
      {state.error ? (
        <Alert tone={state.duplicate ? "warning" : "danger"}>
          {state.duplicate ? (
            <span className="dw-inline">
              <Link href={`${contractorsPath}/${state.duplicate.id}`}>{state.error}</Link>
              <button type="button" className="dw-button dw-button--secondary dw-button--small" disabled={pending} onClick={() => submit(true)}>
                Add Anyway
              </button>
            </span>
          ) : (
            state.error
          )}
        </Alert>
      ) : null}

      <div className="dw-form-grid">
        <Field id="contractor-name" name="name" label="Company Name" defaultValue={values.name} maxLength={200} required autoComplete="organization" />
        {contractor ? (
          <SelectField id="contractor-status" name="status" label="Status" defaultValue={values.status}>
            {Object.entries(CONTRACTOR_STATUS_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>

      <fieldset className="dw-fieldset">
        <legend>Trades</legend>
        <div className="dw-check-grid">
          {Object.entries(TRADE_LABELS).map(([value, text]) => (
            <CheckField key={value} id={`trade-${value}`} name="trades" value={value} label={text} defaultChecked={values.trades.includes(value)} />
          ))}
        </div>
      </fieldset>

      <div className="dw-form-grid dw-form-grid--3">
        <PhoneField id="contractor-phone" name="phone" defaultValue={values.phone} />
        <Field id="contractor-email" name="email" label="Email Address" type="email" defaultValue={values.email} maxLength={320} autoComplete="email" />
        <Field id="contractor-website" name="website" label="Website" defaultValue={values.website} maxLength={300} autoComplete="url" />
      </div>
      <div className="dw-form-grid">
        <Field id="contractor-address" name="addressLine1" label="Address" defaultValue={values.addressLine1} maxLength={200} autoComplete="street-address" />
        <div className="dw-form-grid dw-form-grid--3">
          <Field id="contractor-city" name="city" label="City" defaultValue={values.city} maxLength={100} autoComplete="address-level2" />
          <Field id="contractor-region" name="region" label="State" defaultValue={values.region} maxLength={100} autoComplete="address-level1" />
          <Field id="contractor-postal" name="postalCode" label="ZIP Code" defaultValue={values.postalCode} maxLength={20} autoComplete="postal-code" />
        </div>
      </div>
      <CheckField id="contractor-emergency" name="emergencyService" label="Emergency Service" defaultChecked={values.emergencyService} />
      <TextAreaField id="contractor-notes" name="notes" label="Notes" defaultValue={values.notes} maxLength={4000} />

      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : contractor ? "Save" : "Add Contractor"}
        </button>
      </div>
    </form>
  );
}
