"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { createRequestAction, type RequestActionState } from "@/app/o/[orgSlug]/request-actions";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import { PhotoPicker } from "@/components/ui/PhotoPicker";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CATEGORY_LABELS, PRIORITY_LABELS, SOURCE_LABELS } from "@/modules/maintenance/labels";
import type { RequestTarget } from "@/modules/maintenance/requests";
import type { Portal } from "@/server/authz/catalog";

const STAFF_SOURCES = ["phone", "email", "inspection", "preventive", "staff"] as const;

/** Report a problem (tenants) or log a request (staff). One form for every portal. */
export function RequestForm({ orgSlug, portal, targets, staff }: { orgSlug: string; portal: Portal; targets: RequestTarget[]; staff: boolean }) {
  const [state, formAction, pending] = useActionState<RequestActionState, FormData>(createRequestAction, {});
  const initial = state.values ?? {};
  const [propertyId, setPropertyId] = useState(initial.propertyId || targets[0]?.propertyId || "");
  const [priority, setPriority] = useState(initial.priority || "normal");

  const tenantUnits = targets.flatMap((target) =>
    target.units.map((unit) => ({ id: unit.id, label: targets.length > 1 ? `${target.propertyName}, Unit ${unit.unitNumber}` : `Unit ${unit.unitNumber}` })),
  );
  const property = targets.find((target) => target.propertyId === propertyId);

  // Keep what was typed when the server refuses the form: no automatic reset.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="dw-stack" onSubmit={onSubmit}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}

      {staff ? (
        <div className="dw-form-grid">
          <SelectField id="request-property" name="propertyId" label="Property" value={propertyId} onChange={(event) => setPropertyId(event.target.value)} required>
            {targets.map((target) => (
              <option key={target.propertyId} value={target.propertyId}>
                {target.propertyName}
              </option>
            ))}
          </SelectField>
          <SelectField id="request-unit" name="unitId" label="Unit" key={propertyId} defaultValue={initial.propertyId === propertyId ? initial.unitId : ""}>
            {property?.wholeProperty ? <option value="">Whole Property</option> : null}
            {property?.units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.unitNumber}
              </option>
            ))}
          </SelectField>
        </div>
      ) : tenantUnits.length === 1 ? (
        <input type="hidden" name="unitId" value={tenantUnits[0]!.id} />
      ) : (
        <SelectField id="request-unit" name="unitId" label="Unit" defaultValue={initial.unitId} required>
          {tenantUnits.map((unit) => (
            <option key={unit.id} value={unit.id}>
              {unit.label}
            </option>
          ))}
        </SelectField>
      )}

      <div className="dw-form-grid">
        <SelectField id="request-category" name="category" label="Category" defaultValue={initial.category ?? ""} required>
          <option value="" disabled>
            Select…
          </option>
          {Object.entries(CATEGORY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField id="request-priority" name="priority" label="Urgency" value={priority} onChange={(event) => setPriority(event.target.value)} required>
          {Object.entries(PRIORITY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      {priority === "emergency" && !staff ? <Alert tone="danger">If anyone is in danger, call 911.</Alert> : null}

      <Field id="request-title" name="title" label="Title" defaultValue={initial.title} maxLength={120} required autoComplete="off" />
      <TextAreaField id="request-description" name="description" label="Description" defaultValue={initial.description} maxLength={4000} required />

      <div className="dw-form-grid">
        <Field id="request-times" name="preferredTimes" label="Preferred Times" defaultValue={initial.preferredTimes} maxLength={500} autoComplete="off" />
        {staff ? (
          <SelectField id="request-source" name="source" label="Source" defaultValue={initial.source || "phone"}>
            {STAFF_SOURCES.map((source) => (
              <option key={source} value={source}>
                {SOURCE_LABELS[source]}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <div className="dw-inline">
        <CheckField id="request-entry" name="entryPermitted" label="Permission to Enter" defaultChecked={initial.entryPermitted === "on"} />
        <CheckField id="request-pets" name="petsPresent" label="Pets in Home" defaultChecked={initial.petsPresent === "on"} />
      </div>

      <PhotoPicker id="request-photos" />

      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Submitting…" : "Submit Request"}
        </button>
      </div>
    </form>
  );
}
