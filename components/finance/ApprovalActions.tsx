"use client";

import { useActionState, useId, useState } from "react";
import {
  addChangeOrderAction,
  authorizeWorkAction,
  decideApprovalAction,
  respondApprovalAction,
  saveLimitsAction,
  withdrawApprovalAction,
  type ApprovalActionState,
} from "@/app/o/[orgSlug]/approval-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";

type Portal = "manager" | "landlord";

function Busy({ pending, label, busy, secondary, name, value }: { pending: boolean; label: string; busy: string; secondary?: boolean; name?: string; value?: string }) {
  return (
    <button type="submit" name={name} value={value} className={secondary ? "dw-button dw-button--secondary" : "dw-button"} disabled={pending} aria-disabled={pending}>
      {pending ? busy : label}
    </button>
  );
}

/** Authorize within the limit, or ask for approval (work order detail). */
export function AuthorizeForm({
  orgSlug,
  workOrderId,
  rowVersion,
  needsAmount,
  canAuthorize,
  canRequest,
}: {
  orgSlug: string;
  workOrderId: string;
  rowVersion: number;
  /** No quote is selected, so the amount is entered. */
  needsAmount: boolean;
  canAuthorize: boolean;
  canRequest: boolean;
}) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(authorizeWorkAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {needsAmount ? <Field id="authorize-amount" name="amount" label="Amount" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={state.values?.amount} required /> : null}
      <TextAreaField id="authorize-note" name="note" label="Note" maxLength={2000} rows={3} defaultValue={state.values?.note} />
      <div className="dw-inline">
        {canAuthorize ? <Busy pending={pending} label="Authorize" busy="Saving…" name="intent" value="authorize" /> : null}
        {canRequest ? <Busy pending={pending} label="Request Approval" busy="Sending…" name="intent" value="request" secondary={canAuthorize} /> : null}
      </div>
    </form>
  );
}

/** Adds a change to authorized work: authorize it within the limit or ask for approval. */
export function ChangeOrderForm({
  orgSlug,
  workOrderId,
  rowVersion,
  canAuthorize,
  canRequest,
}: {
  orgSlug: string;
  workOrderId: string;
  rowVersion: number;
  canAuthorize: boolean;
  canRequest: boolean;
}) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(addChangeOrderAction, {});
  const [open, setOpen] = useState(false);
  if (!open && !state.error) {
    return (
      <div className="dw-inline">
        <button type="button" className="dw-button dw-button--secondary dw-button--small" onClick={() => setOpen(true)}>
          Add Change
        </button>
      </div>
    );
  }
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id="change-scope" name="scope" label="Scope" maxLength={4000} rows={3} defaultValue={state.values?.scope} required />
      <Field id="change-amount" name="amount" label="Amount" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={state.values?.amount} required />
      <TextAreaField id="change-note" name="note" label="Note" maxLength={2000} rows={2} defaultValue={state.values?.note} />
      <div className="dw-inline">
        {canAuthorize ? <Busy pending={pending} label="Authorize" busy="Saving…" name="intent" value="authorize" /> : null}
        {canRequest ? <Busy pending={pending} label="Request Approval" busy="Sending…" name="intent" value="request" secondary={canAuthorize} /> : null}
        <button type="button" className="dw-button dw-button--quiet" onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * A Withdraw button that sits in another form's button row. Its own form only
 * carries the hidden fields; the button submits it through the form attribute.
 */
function useWithdraw(orgSlug: string, approvalId: string, rowVersion: number | undefined) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(withdrawApprovalAction, {});
  const formId = useId();
  if (rowVersion === undefined) return { form: null, button: null, error: null };
  return {
    form: (
      <form id={formId} action={action} hidden>
        <input type="hidden" name="orgSlug" value={orgSlug} />
        <input type="hidden" name="approvalId" value={approvalId} />
        <input type="hidden" name="rowVersion" value={rowVersion} />
      </form>
    ),
    button: (
      <button type="submit" form={formId} className="dw-button dw-button--secondary" disabled={pending} aria-disabled={pending}>
        {pending ? "Withdrawing…" : "Withdraw"}
      </button>
    ),
    error: state.error ?? null,
  };
}

/** Approve with a maximum and conditions, decline, or ask a question; Withdraw joins the row when allowed. */
export function DecisionForm({
  orgSlug,
  portal,
  approvalId,
  rowVersion,
  amount,
  withdrawRowVersion,
}: {
  orgSlug: string;
  portal: Portal;
  approvalId: string;
  rowVersion: number;
  amount: string;
  withdrawRowVersion?: number;
}) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(decideApprovalAction, {});
  const withdraw = useWithdraw(orgSlug, approvalId, withdrawRowVersion);
  const error = state.error ?? withdraw.error;
  return (
    <>
      <form action={action} className="dw-stack">
        <input type="hidden" name="orgSlug" value={orgSlug} />
        <input type="hidden" name="portal" value={portal} />
        <input type="hidden" name="approvalId" value={approvalId} />
        <input type="hidden" name="rowVersion" value={rowVersion} />
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <Field id="decision-maximum" name="maximum" label="Maximum" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={state.values?.maximum ?? amount} />
        <TextAreaField id="decision-conditions" name="conditions" label="Conditions" maxLength={2000} rows={2} defaultValue={state.values?.conditions} />
        <TextAreaField id="decision-note" name="note" label="Note" maxLength={2000} rows={3} defaultValue={state.values?.note} />
        <div className="dw-inline">
          <Busy pending={pending} label="Approve" busy="Saving…" name="decision" value="approved" />
          <Busy pending={pending} label="Decline" busy="Saving…" name="decision" value="declined" secondary />
          <Busy pending={pending} label="Ask Question" busy="Sending…" name="decision" value="info_requested" secondary />
          {withdraw.button}
        </div>
      </form>
      {withdraw.form}
    </>
  );
}

export function RespondForm({ orgSlug, approvalId, rowVersion, withdrawRowVersion }: { orgSlug: string; approvalId: string; rowVersion: number; withdrawRowVersion?: number }) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(respondApprovalAction, {});
  const withdraw = useWithdraw(orgSlug, approvalId, withdrawRowVersion);
  const error = state.error ?? withdraw.error;
  return (
    <>
      <form action={action} className="dw-stack">
        <input type="hidden" name="orgSlug" value={orgSlug} />
        <input type="hidden" name="approvalId" value={approvalId} />
        <input type="hidden" name="rowVersion" value={rowVersion} />
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <TextAreaField id="approval-answer" name="note" label="Answer" maxLength={2000} rows={3} defaultValue={state.values?.note} required />
        <div className="dw-inline">
          <Busy pending={pending} label="Send Answer" busy="Sending…" />
          {withdraw.button}
        </div>
      </form>
      {withdraw.form}
    </>
  );
}

export function WithdrawForm({ orgSlug, approvalId, rowVersion }: { orgSlug: string; approvalId: string; rowVersion: number }) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(withdrawApprovalAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="approvalId" value={approvalId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-inline">
        <Busy pending={pending} label="Withdraw" busy="Withdrawing…" secondary />
      </div>
    </form>
  );
}

/** A property's approval limits (blank: no limit). */
export function LimitsForm({
  orgSlug,
  portal,
  propertyId,
  rowVersion,
  delegatedLimit,
  emergencyLimit,
  quotesRequired,
}: {
  orgSlug: string;
  portal: Portal;
  propertyId: string;
  rowVersion: number | null;
  delegatedLimit: string;
  emergencyLimit: string;
  quotesRequired: number;
}) {
  const [state, action, pending] = useActionState<ApprovalActionState, FormData>(saveLimitsAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      <input type="hidden" name="propertyId" value={propertyId} />
      <input type="hidden" name="rowVersion" value={rowVersion ?? ""} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid dw-form-grid--3">
        <Field id="limit-delegated" name="delegatedLimit" label="Approval Limit" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={state.values?.delegatedLimit ?? delegatedLimit} />
        <Field id="limit-emergency" name="emergencyLimit" label="Emergency Limit" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={state.values?.emergencyLimit ?? emergencyLimit} />
        <SelectField id="limit-quotes" name="quotesRequired" label="Quotes Required" defaultValue={state.values?.quotesRequired ?? String(quotesRequired)}>
          {[1, 2, 3, 4, 5].map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="dw-inline">
        <Busy pending={pending} label="Save" busy="Saving…" secondary />
      </div>
    </form>
  );
}
