"use client";

import { useActionState, useState, type ReactNode } from "react";
import {
  addWorkOrderNoteAction,
  assignContractorAction,
  changeWorkOrderStatusAction,
  linkRequestAction,
  setWorkOrderPriorityAction,
  updateWorkOrderCostsAction,
  type WorkOrderActionState,
} from "@/app/o/[orgSlug]/manager/work-orders/actions";
import { ContractorPicker } from "@/components/maintenance/WorkOrderForm";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { PRIORITY_LABELS, WORK_ORDER_STATUS_LABELS } from "@/modules/maintenance/labels";
import type { RequestPriority } from "@/modules/maintenance/requests";
import type { LinkedRequestView, WorkOrderOptions, WorkOrderStatus } from "@/modules/maintenance/work-orders";

interface Target {
  orgSlug: string;
  workOrderId: string;
}

function Hidden({ orgSlug, workOrderId, rowVersion }: Target & { rowVersion?: number }) {
  return (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      {rowVersion === undefined ? null : <input type="hidden" name="rowVersion" value={rowVersion} />}
    </>
  );
}

function Submit({ pending, children, pendingLabel, secondary }: { pending: boolean; children: ReactNode; pendingLabel: string; secondary?: boolean }) {
  return (
    <button type="submit" className={secondary ? "dw-button dw-button--secondary" : "dw-button"} disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

/** Status and priority. Keyed by row version so each save starts from the saved values. */
export function WorkOrderControls({ target, rowVersion, status, nextStatuses, priority }: { target: Target; rowVersion: number; status: WorkOrderStatus; nextStatuses: readonly WorkOrderStatus[]; priority: RequestPriority }) {
  const [statusState, statusAction, statusPending] = useActionState<WorkOrderActionState, FormData>(changeWorkOrderStatusAction, {});
  const [priorityState, priorityAction, priorityPending] = useActionState<WorkOrderActionState, FormData>(setWorkOrderPriorityAction, {});
  const error = statusState.error ?? priorityState.error;
  return (
    <div className="dw-stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <form key={`status-${rowVersion}`} action={statusAction} className="dw-form-row">
        <Hidden {...target} rowVersion={rowVersion} />
        <SelectField id="work-order-status" name="status" label="Status" defaultValue={status} disabled={nextStatuses.length === 0}>
          {[status, ...nextStatuses].map((value) => (
            <option key={value} value={value}>
              {WORK_ORDER_STATUS_LABELS[value]}
            </option>
          ))}
        </SelectField>
        <Submit pending={statusPending} pendingLabel="Saving…" secondary>
          Save
        </Submit>
      </form>
      <form key={`priority-${rowVersion}`} action={priorityAction} className="dw-form-row">
        <Hidden {...target} rowVersion={rowVersion} />
        <SelectField id="work-order-priority" name="priority" label="Priority" defaultValue={priority}>
          {Object.entries(PRIORITY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <Submit pending={priorityPending} pendingLabel="Saving…" secondary>
          Save
        </Submit>
      </form>
    </div>
  );
}

/** Pick or change the contractor. */
export function AssignForm({
  target,
  rowVersion,
  contractors,
  contractorId,
  contactId,
  suggestedId,
}: {
  target: Target;
  rowVersion: number;
  contractors: WorkOrderOptions["contractors"];
  contractorId: string | null;
  contactId: string | null;
  /** Preselected when nobody is assigned yet (the selected quote's contractor). */
  suggestedId?: string | null;
}) {
  const [state, action, pending] = useActionState<WorkOrderActionState, FormData>(assignContractorAction, {});
  const [open, setOpen] = useState(!contractorId);
  if (!open && !state.error) {
    return (
      <div className="dw-inline">
        <button type="button" className="dw-button dw-button--secondary dw-button--small" onClick={() => setOpen(true)}>
          Change Contractor
        </button>
      </div>
    );
  }
  return (
    <form key={`assign-${rowVersion}`} action={action} className="dw-stack">
      <Hidden {...target} rowVersion={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <ContractorPicker options={contractors} contractorId={contractorId ?? suggestedId ?? undefined} contactId={contactId ?? undefined} idPrefix="assign" stacked />
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel="Saving…">
          {contractorId ? "Save" : "Assign"}
        </Submit>
        {contractorId ? (
          <button type="button" className="dw-button dw-button--quiet" onClick={() => setOpen(false)}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function WorkOrderNoteForm({ target }: { target: Target }) {
  const [state, action, pending] = useActionState<WorkOrderActionState, FormData>(addWorkOrderNoteAction, {});
  return (
    <form action={action} className="dw-stack">
      <Hidden {...target} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id="work-order-note" name="body" label="Note" defaultValue={state.values?.body} maxLength={4000} required />
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel="Posting…">
          Post
        </Submit>
      </div>
    </form>
  );
}

export function LinkRequestForm({ target, requests }: { target: Target; requests: LinkedRequestView[] }) {
  const [state, action, pending] = useActionState<WorkOrderActionState, FormData>(linkRequestAction, {});
  return (
    <form action={action} className="dw-stack">
      <Hidden {...target} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-row">
        <SelectField id="link-request" name="requestId" label="Request" defaultValue="" required>
          <option value="" disabled>
            Select…
          </option>
          {requests.map((request) => (
            <option key={request.id} value={request.id}>
              {request.title}
            </option>
          ))}
        </SelectField>
        <Submit pending={pending} pendingLabel="Linking…" secondary>
          Link
        </Submit>
      </div>
    </form>
  );
}

/** Started date, expected and actual cost. */
export function CostsForm({ target, startedOn, expected, actual }: { target: Target; startedOn: string | null; expected: string; actual: string }) {
  const [state, action, pending] = useActionState<WorkOrderActionState, FormData>(updateWorkOrderCostsAction, {});
  return (
    <form action={action} className="dw-stack">
      <Hidden {...target} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="work-order-started" name="startedOn" label="Started" type="date" defaultValue={state.values?.startedOn ?? startedOn ?? ""} />
        <Field id="work-order-expected" name="expected" label="Expected" inputMode="decimal" defaultValue={state.values?.expected ?? expected} />
        <Field id="work-order-actual" name="actual" label="Actual Cost" inputMode="decimal" defaultValue={state.values?.actual ?? actual} />
      </div>
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel="Saving…" secondary>
          Save Costs
        </Submit>
      </div>
    </form>
  );
}
