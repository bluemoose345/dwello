"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { createWorkOrderAction, type WorkOrderActionState } from "@/app/o/[orgSlug]/manager/work-orders/actions";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CONTACT_ROLE_LABELS } from "@/modules/contractors/labels";
import { CATEGORY_LABELS, PRIORITY_LABELS, label } from "@/modules/maintenance/labels";
import type { WorkOrderOptions } from "@/modules/maintenance/work-orders";

export interface WorkOrderPrefill {
  requestId?: string;
  propertyId?: string;
  unitId?: string;
  category?: string;
  priority?: string;
  title?: string;
  description?: string;
}

/** Contractor and contact pickers; the contact list follows the contractor. */
export function ContractorPicker({
  options,
  contractorId: initialContractor,
  contactId,
  idPrefix,
  stacked,
}: {
  options: WorkOrderOptions["contractors"];
  contractorId?: string;
  contactId?: string;
  idPrefix: string;
  stacked?: boolean;
}) {
  const [contractorId, setContractorId] = useState(initialContractor ?? "");
  const contractor = options.find((entry) => entry.id === contractorId);
  return (
    <>
      <div className={stacked ? "dw-stack" : "dw-form-grid"}>
        <SelectField id={`${idPrefix}-contractor`} name="contractorId" label="Contractor" value={contractorId} onChange={(event) => setContractorId(event.target.value)}>
          <option value="">None</option>
          {options.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </SelectField>
        <SelectField id={`${idPrefix}-contact`} name="contractorContactId" label="Contact" key={contractorId} defaultValue={contractorId === initialContractor ? contactId : ""} disabled={!contractor?.contacts.length}>
          <option value="">{contractor?.contacts.length ? "Main Number" : "None"}</option>
          {contractor?.contacts.map((contact) => (
            <option key={contact.id} value={contact.id}>
              {contact.name} ({label(CONTACT_ROLE_LABELS, contact.role)})
            </option>
          ))}
        </SelectField>
      </div>
      {contractor && contractor.expired > 0 ? (
        <span>
          <Badge tone="danger">Compliance Expired</Badge>
        </span>
      ) : null}
    </>
  );
}

export function WorkOrderForm({ orgSlug, options, prefill }: { orgSlug: string; options: WorkOrderOptions; prefill: WorkOrderPrefill }) {
  const [state, formAction, pending] = useActionState<WorkOrderActionState, FormData>(createWorkOrderAction, {});
  const initial: Record<string, string | undefined> = state.values ?? { ...prefill };
  const [propertyId, setPropertyId] = useState(initial.propertyId || options.properties[0]?.id || "");
  const property = options.properties.find((entry) => entry.id === propertyId);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="dw-stack" onSubmit={onSubmit}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {initial.requestId ? <input type="hidden" name="requestId" value={initial.requestId} /> : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}

      <div className="dw-form-grid">
        <SelectField
          id="work-order-property"
          name="propertyId"
          label="Property"
          value={propertyId}
          onChange={(event) => setPropertyId(event.target.value)}
          disabled={Boolean(initial.requestId)}
          required
        >
          {options.properties.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </SelectField>
        {initial.requestId ? <input type="hidden" name="propertyId" value={propertyId} /> : null}
        <SelectField id="work-order-unit" name="unitId" label="Unit" key={propertyId} defaultValue={initial.propertyId === propertyId ? initial.unitId : ""}>
          <option value="">Whole Property</option>
          {property?.units.map((unit) => (
            <option key={unit.id} value={unit.id}>
              {unit.unitNumber}
            </option>
          ))}
        </SelectField>
      </div>

      <div className="dw-form-grid">
        <SelectField id="work-order-category" name="category" label="Category" defaultValue={initial.category ?? ""} required>
          <option value="" disabled>
            Select…
          </option>
          {Object.entries(CATEGORY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField id="work-order-priority" name="priority" label="Priority" defaultValue={initial.priority || "normal"} required>
          {Object.entries(PRIORITY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>

      <Field id="work-order-title" name="title" label="Title" defaultValue={initial.title} maxLength={120} required autoComplete="off" />
      <TextAreaField id="work-order-description" name="description" label="Description" defaultValue={initial.description} maxLength={4000} required />

      <ContractorPicker options={options.contractors} contractorId={initial.contractorId} contactId={initial.contractorContactId} idPrefix="work-order" />

      <div className="dw-form-grid">
        <Field id="work-order-target" name="targetDate" label="Target Date" type="date" defaultValue={initial.targetDate} />
        <Field id="work-order-access" name="accessNotes" label="Access Notes" defaultValue={initial.accessNotes} maxLength={1000} autoComplete="off" />
      </div>

      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : "Create Work Order"}
        </button>
      </div>
    </form>
  );
}
