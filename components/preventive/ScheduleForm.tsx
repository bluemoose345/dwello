"use client";

import { useActionState, useState } from "react";
import { saveScheduleAction, type PreventiveActionState } from "@/app/o/[orgSlug]/preventive-actions";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CATEGORY_LABELS, PRIORITY_LABELS } from "@/modules/maintenance/labels";
import { MONTH_LABELS, RECURRENCE_LABELS, UNIT_LABELS } from "@/modules/preventive/labels";
import type { ScheduleOptions } from "@/modules/preventive/service";

export interface ScheduleFormValues {
  location: string;
  assetId: string;
  name: string;
  category: string;
  priority: string;
  recurrence: string;
  intervalCount: string;
  intervalUnit: string;
  seasonMonths: string[];
  startsOn: string;
  endsOn: string;
  leadDays: string;
  contractorId: string;
  estimate: string;
  autoWorkOrder: boolean;
  checklist: string;
}

export const EMPTY_SCHEDULE: ScheduleFormValues = {
  location: "",
  assetId: "",
  name: "",
  category: "",
  priority: "normal",
  recurrence: "interval",
  intervalCount: "1",
  intervalUnit: "year",
  seasonMonths: [],
  startsOn: "",
  endsOn: "",
  leadDays: "14",
  contractorId: "",
  estimate: "",
  autoWorkOrder: false,
  checklist: "",
};

function fromState(values: NonNullable<PreventiveActionState["values"]>): ScheduleFormValues {
  const one = (name: string) => (typeof values[name] === "string" ? (values[name] as string) : "");
  return {
    ...EMPTY_SCHEDULE,
    ...Object.fromEntries(Object.keys(EMPTY_SCHEDULE).map((key) => [key, one(key)])),
    seasonMonths: Array.isArray(values.seasonMonths) ? values.seasonMonths : [],
    autoWorkOrder: values.autoWorkOrder === "on",
  };
}

/** Add or edit a service schedule. Interval fields or months show for the chosen recurrence. */
export function ScheduleForm({ orgSlug, options, schedule, initial }: { orgSlug: string; options: ScheduleOptions; schedule?: { id: string; rowVersion: number }; initial: ScheduleFormValues }) {
  const [state, action, pending] = useActionState<PreventiveActionState, FormData>(saveScheduleAction, {});
  const values = state.values ? fromState(state.values) : initial;
  const [recurrence, setRecurrence] = useState(values.recurrence);
  const [location, setLocation] = useState(values.location);
  const place = options.locations.find((option) => option.value === location);
  const unitId = location.startsWith("u:") ? location.slice(2) : null;
  const assets = place ? options.assets.filter((asset) => asset.propertyId === place.propertyId && (!unitId || !asset.unitId || asset.unitId === unitId)) : [];

  return (
    <form action={action} className="dw-stack" key={state.values ? JSON.stringify(state.values) : "initial"}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {schedule ? (
        <>
          <input type="hidden" name="scheduleId" value={schedule.id} />
          <input type="hidden" name="rowVersion" value={schedule.rowVersion} />
        </>
      ) : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="schedule-name" name="name" label="Name" defaultValue={values.name} maxLength={120} required autoComplete="off" />
        <SelectField id="schedule-category" name="category" label="Category" defaultValue={values.category} required>
          <option value="" disabled>
            Select…
          </option>
          {Object.entries(CATEGORY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField id="schedule-location" name="location" label="Property or Unit" defaultValue={values.location} required onChange={(event) => setLocation(event.target.value)}>
          <option value="" disabled>
            Select…
          </option>
          {options.locations.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
        {assets.length > 0 ? (
          <SelectField id="schedule-asset" name="assetId" label="Asset" defaultValue={assets.some((asset) => asset.id === values.assetId) ? values.assetId : ""}>
            <option value="">None</option>
            {assets.map((asset) => (
              <option key={asset.id} value={asset.id}>
                {asset.label}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>

      <div className="dw-form-grid dw-form-grid--3">
        <SelectField id="schedule-recurrence" name="recurrence" label="Repeats" defaultValue={values.recurrence} onChange={(event) => setRecurrence(event.target.value)}>
          {Object.entries(RECURRENCE_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        {recurrence === "seasonal" ? (
          <>
            <input type="hidden" name="intervalCount" value="1" />
            <input type="hidden" name="intervalUnit" value="year" />
          </>
        ) : (
          <>
            <Field id="schedule-count" name="intervalCount" label="Every" type="number" min={1} max={120} step={1} defaultValue={values.intervalCount} required />
            <SelectField id="schedule-unit" name="intervalUnit" label="Unit" defaultValue={values.intervalUnit}>
              {Object.entries(UNIT_LABELS).map(([value, [, plural]]) => (
                <option key={value} value={value}>
                  {plural}
                </option>
              ))}
            </SelectField>
          </>
        )}
        <Field id="schedule-starts" name="startsOn" label={recurrence === "seasonal" ? "Starts" : "First Due"} type="date" defaultValue={values.startsOn} required />
        <Field id="schedule-ends" name="endsOn" label="Ends" type="date" defaultValue={values.endsOn} />
        <Field id="schedule-lead" name="leadDays" label="Days Ahead" type="number" min={0} max={90} step={1} defaultValue={values.leadDays} required />
      </div>
      {recurrence === "seasonal" ? (
        <fieldset className="dw-fieldset">
          <legend>Months</legend>
          <div className="dw-check-grid">
            {MONTH_LABELS.map((month, index) => (
              <CheckField
                key={month}
                id={`schedule-month-${index + 1}`}
                name="seasonMonths"
                value={String(index + 1)}
                label={month}
                defaultChecked={values.seasonMonths.includes(String(index + 1))}
              />
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="dw-form-grid dw-form-grid--3">
        <SelectField id="schedule-priority" name="priority" label="Priority" defaultValue={values.priority}>
          {Object.entries(PRIORITY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        {options.contractors.length > 0 ? (
          <SelectField id="schedule-contractor" name="contractorId" label="Contractor" defaultValue={values.contractorId}>
            <option value="">None</option>
            {options.contractors.map((contractor) => (
              <option key={contractor.id} value={contractor.id}>
                {contractor.name}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Field id="schedule-estimate" name="estimate" label="Estimate" inputMode="decimal" defaultValue={values.estimate} maxLength={20} autoComplete="off" />
      </div>
      <TextAreaField id="schedule-checklist" name="checklist" label="Checklist" defaultValue={values.checklist} maxLength={4000} rows={4} />
      <CheckField id="schedule-auto" name="autoWorkOrder" label="Create Work Orders" defaultChecked={values.autoWorkOrder} />
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : schedule ? "Save" : "Add Schedule"}
        </button>
      </div>
    </form>
  );
}
