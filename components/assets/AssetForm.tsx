"use client";

import { useActionState } from "react";
import { saveAssetAction, type AssetActionState } from "@/app/o/[orgSlug]/asset-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { ASSET_CATEGORY_LABELS, ASSET_CONDITION_LABELS, ASSET_STATUS_LABELS } from "@/modules/assets/labels";

export type AssetFormValues = Record<
  | "location"
  | "spot"
  | "category"
  | "name"
  | "manufacturer"
  | "model"
  | "serialNumber"
  | "installedOn"
  | "purchaseCost"
  | "installer"
  | "condition"
  | "status"
  | "expectedLifeYears"
  | "replacementCost"
  | "notes",
  string
>;

export const EMPTY_ASSET: AssetFormValues = {
  location: "",
  spot: "",
  category: "",
  name: "",
  manufacturer: "",
  model: "",
  serialNumber: "",
  installedOn: "",
  purchaseCost: "",
  installer: "",
  condition: "good",
  status: "in_service",
  expectedLifeYears: "",
  replacementCost: "",
  notes: "",
};

/** Add or edit an asset. When editing, only places at the same property are offered. */
export function AssetForm({
  orgSlug,
  locations,
  asset,
  initial,
}: {
  orgSlug: string;
  locations: { value: string; label: string }[];
  asset?: { id: string; rowVersion: number; values: AssetFormValues };
  /** Starting values for a new asset, such as those of a shared model. */
  initial?: AssetFormValues;
}) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(saveAssetAction, {});
  const values: AssetFormValues = state.values ? { ...EMPTY_ASSET, ...state.values } : (asset?.values ?? initial ?? EMPTY_ASSET);

  return (
    <form action={action} className="dw-stack" key={state.values ? JSON.stringify(state.values) : "initial"}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {asset ? (
        <>
          <input type="hidden" name="assetId" value={asset.id} />
          <input type="hidden" name="rowVersion" value={asset.rowVersion} />
        </>
      ) : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="asset-name" name="name" label="Name" defaultValue={values.name} maxLength={120} required autoComplete="off" />
        <SelectField id="asset-category" name="category" label="Category" defaultValue={values.category} required>
          <option value="" disabled>
            Select…
          </option>
          {Object.entries(ASSET_CATEGORY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField id="asset-location" name="location" label="Property or Unit" defaultValue={values.location} required>
          <option value="" disabled>
            Select…
          </option>
          {locations.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <Field id="asset-spot" name="spot" label="Location" defaultValue={values.spot} maxLength={120} autoComplete="off" />
      </div>
      <div className="dw-form-grid dw-form-grid--3">
        <Field id="asset-manufacturer" name="manufacturer" label="Manufacturer" defaultValue={values.manufacturer} maxLength={120} autoComplete="off" />
        <Field id="asset-model" name="model" label="Model" defaultValue={values.model} maxLength={120} autoComplete="off" />
        <Field id="asset-serial" name="serialNumber" label="Serial Number" defaultValue={values.serialNumber} maxLength={120} autoComplete="off" />
        <Field id="asset-installed" name="installedOn" label="Installed" type="date" defaultValue={values.installedOn} />
        <Field id="asset-installer" name="installer" label="Installer" defaultValue={values.installer} maxLength={200} autoComplete="off" />
        <Field id="asset-cost" name="purchaseCost" label="Cost" inputMode="decimal" defaultValue={values.purchaseCost} maxLength={20} autoComplete="off" />
        <SelectField id="asset-condition" name="condition" label="Condition" defaultValue={values.condition}>
          {Object.entries(ASSET_CONDITION_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField id="asset-status" name="status" label="Status" defaultValue={values.status}>
          <option value="in_service">{ASSET_STATUS_LABELS.in_service}</option>
          <option value="out_of_service">{ASSET_STATUS_LABELS.out_of_service}</option>
        </SelectField>
        <Field
          id="asset-life"
          name="expectedLifeYears"
          label="Life (Years)"
          type="number"
          min={1}
          max={100}
          step={1}
          defaultValue={values.expectedLifeYears}
        />
        <Field id="asset-replacement" name="replacementCost" label="Replacement Cost" inputMode="decimal" defaultValue={values.replacementCost} maxLength={20} autoComplete="off" />
      </div>
      <TextAreaField id="asset-notes" name="notes" label="Notes" defaultValue={values.notes} maxLength={4000} />
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : asset ? "Save" : "Add Asset"}
        </button>
      </div>
    </form>
  );
}
