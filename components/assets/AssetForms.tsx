"use client";

import { useActionState } from "react";
import {
  addClaimAction,
  addWarrantyAction,
  linkAssetAction,
  planReplacementAction,
  retireAssetAction,
  unlinkAssetAction,
  updateClaimAction,
  type AssetActionState,
} from "@/app/o/[orgSlug]/asset-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CLAIM_STATUS_LABELS, CONFIDENCE_LABELS, COVERAGE_LABELS } from "@/modules/assets/labels";
import type { ClaimStatus, ReplacementConfidence } from "@/modules/assets/service";

type Option = { id: string; label: string };

const value = (state: AssetActionState, name: string) => state.values?.[name];
/** A new key after each success empties the form; after an error it keeps what was typed. */
const formKey = (state: AssetActionState) => (state.error ? JSON.stringify(state.values ?? {}) : String(state.done ?? 0));

function Submit({ pending, label, pendingLabel, variant = "primary" }: { pending: boolean; label: string; pendingLabel: string; variant?: "primary" | "secondary" | "danger" }) {
  const className = variant === "primary" ? "dw-button" : `dw-button dw-button--${variant}`;
  return (
    <button type="submit" className={className} disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : label}
    </button>
  );
}

export function RetireAssetForm({ orgSlug, assetId, rowVersion, options, today }: { orgSlug: string; assetId: string; rowVersion: number; options: Option[]; today: string }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(retireAssetAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="assetId" value={assetId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field id="retire-date" name="retiredOn" label="Retired On" type="date" max={today} defaultValue={value(state, "retiredOn") ?? today} required />
      {options.length > 0 ? (
        <SelectField id="retire-replacement" name="replacedById" label="Replaced By" defaultValue={value(state, "replacedById") ?? ""}>
          <option value="">None</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      <TextAreaField id="retire-note" name="note" label="Reason" defaultValue={value(state, "note")} maxLength={2000} rows={3} required />
      <div className="dw-inline">
        <Submit pending={pending} label="Retire Asset" pendingLabel="Retiring…" variant="danger" />
      </div>
    </form>
  );
}

export function ReplacementPlanForm({
  orgSlug,
  assetId,
  thisYear,
  defaults,
}: {
  orgSlug: string;
  assetId: string;
  thisYear: number;
  defaults: { year: number | null; estimate: string; confidence: ReplacementConfidence };
}) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(planReplacementAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="assetId" value={assetId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid dw-form-grid--3">
        <Field
          id="plan-year"
          name="plannedYear"
          label="Year"
          type="number"
          inputMode="numeric"
          min={thisYear}
          max={thisYear + 50}
          defaultValue={value(state, "plannedYear") ?? (defaults.year === null ? "" : String(Math.max(defaults.year, thisYear)))}
          required
        />
        <Field id="plan-estimate" name="estimate" label="Estimate" inputMode="decimal" defaultValue={value(state, "estimate") ?? defaults.estimate} maxLength={20} autoComplete="off" />
        <SelectField id="plan-confidence" name="confidence" label="Confidence" defaultValue={value(state, "confidence") ?? defaults.confidence}>
          {Object.entries(CONFIDENCE_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      <TextAreaField id="plan-note" name="note" label="Notes" defaultValue={value(state, "note")} maxLength={2000} rows={2} />
      <div className="dw-inline">
        <Submit pending={pending} label="Save Plan" pendingLabel="Saving…" variant="secondary" />
      </div>
    </form>
  );
}

export function WarrantyForm({ orgSlug, assetId }: { orgSlug: string; assetId: string }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(addWarrantyAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="assetId" value={assetId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="warranty-provider" name="provider" label="Provider" defaultValue={value(state, "provider")} maxLength={200} required autoComplete="off" />
        <SelectField id="warranty-coverage" name="coverage" label="Coverage" defaultValue={value(state, "coverage") ?? "parts_and_labour"}>
          {Object.entries(COVERAGE_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <Field id="warranty-starts" name="startsOn" label="Starts" type="date" defaultValue={value(state, "startsOn")} required />
        <Field id="warranty-ends" name="endsOn" label="Ends" type="date" defaultValue={value(state, "endsOn")} required />
        <Field id="warranty-number" name="registrationNumber" label="Registration Number" defaultValue={value(state, "registrationNumber")} maxLength={120} autoComplete="off" />
      </div>
      <TextAreaField id="warranty-terms" name="terms" label="Terms" defaultValue={value(state, "terms")} maxLength={4000} rows={3} />
      <div className="dw-inline">
        <Submit pending={pending} label="Add Warranty" pendingLabel="Adding…" variant="secondary" />
      </div>
    </form>
  );
}

export function ClaimForm({ orgSlug, warranties, workOrders, today }: { orgSlug: string; warranties: Option[]; workOrders: Option[]; today: string }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(addClaimAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        {warranties.length > 1 ? (
          <SelectField id="claim-warranty" name="warrantyId" label="Warranty" defaultValue={warranties[0]!.id}>
            {warranties.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </SelectField>
        ) : (
          <input type="hidden" name="warrantyId" value={warranties[0]!.id} />
        )}
        <Field id="claim-date" name="claimedOn" label="Claim Date" type="date" defaultValue={value(state, "claimedOn") ?? today} required />
        {workOrders.length > 0 ? (
          <SelectField id="claim-work-order" name="workOrderId" label="Work Order" defaultValue={value(state, "workOrderId") ?? ""}>
            <option value="">None</option>
            {workOrders.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </SelectField>
        ) : null}
        <Field id="claim-amount" name="amount" label="Amount" inputMode="decimal" defaultValue={value(state, "amount")} maxLength={20} autoComplete="off" />
      </div>
      <TextAreaField id="claim-note" name="note" label="Notes" defaultValue={value(state, "note")} maxLength={2000} rows={3} />
      <div className="dw-inline">
        <Submit pending={pending} label="Add Claim" pendingLabel="Adding…" variant="secondary" />
      </div>
    </form>
  );
}

export function ClaimStatusForm({ orgSlug, claimId, status }: { orgSlug: string; claimId: string; status: ClaimStatus }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(updateClaimAction, {});
  return (
    <form action={action} className="dw-inline" key={status}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="claimId" value={claimId} />
      <label className="dw-visually-hidden" htmlFor={`claim-status-${claimId}`}>
        Claim Status
      </label>
      <select id={`claim-status-${claimId}`} name="status" className="dw-select" defaultValue={status}>
        {Object.entries(CLAIM_STATUS_LABELS).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      <button type="submit" className="dw-button dw-button--secondary dw-button--small" disabled={pending}>
        Save
      </button>
      {state.error ? (
        <span role="alert" className="dw-small">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

export function LinkAssetForm({ orgSlug, workOrderId, options }: { orgSlug: string; workOrderId: string; options: Option[] }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(linkAssetAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <SelectField id="link-asset" name="assetId" label="Asset" defaultValue="" required>
        <option value="" disabled>
          Select…
        </option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </SelectField>
      <div className="dw-inline">
        <Submit pending={pending} label="Link Asset" pendingLabel="Linking…" variant="secondary" />
      </div>
    </form>
  );
}

export function UnlinkAssetButton({ orgSlug, workOrderId, assetId, name }: { orgSlug: string; workOrderId: string; assetId: string; name: string }) {
  const [state, action, pending] = useActionState<AssetActionState, FormData>(unlinkAssetAction, {});
  return (
    <form action={action} className="dw-inline">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      <input type="hidden" name="assetId" value={assetId} />
      <button type="submit" className="dw-button dw-button--quiet dw-button--small" disabled={pending} aria-label={`Unlink ${name}`}>
        Unlink
      </button>
      {state.error ? (
        <span role="alert" className="dw-small">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}
