"use client";

import { useActionState } from "react";
import { saveModelAction, type AssetActionState } from "@/app/o/[orgSlug]/asset-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { ASSET_CATEGORY_LABELS } from "@/modules/assets/labels";

export type ModelFormValues = Record<"category" | "manufacturer" | "model" | "expectedLifeYears" | "replacementCost" | "specifications", string>;

/** Add or edit a shared model. */
export function ModelForm({ orgSlug, model, initial }: { orgSlug: string; model?: { id: string; rowVersion: number }; initial: ModelFormValues }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(saveModelAction, {});
  const values: ModelFormValues = state.values ? { ...initial, ...state.values } : initial;

  return (
    <form action={action} className="dw-stack" key={state.values ? JSON.stringify(state.values) : "initial"}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {model ? (
        <>
          <input type="hidden" name="modelId" value={model.id} />
          <input type="hidden" name="rowVersion" value={model.rowVersion} />
        </>
      ) : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid dw-form-grid--3">
        <Field id="model-manufacturer" name="manufacturer" label="Manufacturer" defaultValue={values.manufacturer} maxLength={120} required autoComplete="off" />
        <Field id="model-model" name="model" label="Model" defaultValue={values.model} maxLength={120} required autoComplete="off" />
        <SelectField id="model-category" name="category" label="Category" defaultValue={values.category} required>
          <option value="" disabled>
            Select…
          </option>
          {Object.entries(ASSET_CATEGORY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <Field id="model-life" name="expectedLifeYears" label="Life (Years)" type="number" min={1} max={100} step={1} defaultValue={values.expectedLifeYears} />
        <Field id="model-replacement" name="replacementCost" label="Replacement Cost" inputMode="decimal" defaultValue={values.replacementCost} maxLength={20} autoComplete="off" />
      </div>
      <TextAreaField id="model-specifications" name="specifications" label="Specifications" defaultValue={values.specifications} maxLength={4000} />
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : model ? "Save" : "Add Model"}
        </button>
      </div>
    </form>
  );
}
