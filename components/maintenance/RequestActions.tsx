"use client";

import { useActionState } from "react";
import {
  addRequestCommentAction,
  cancelRequestAction,
  changeRequestStatusAction,
  setRequestPriorityAction,
  type RequestActionState,
} from "@/app/o/[orgSlug]/request-actions";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { PRIORITY_LABELS, STATUS_LABELS } from "@/modules/maintenance/labels";
import type { RequestPriority, RequestStatus } from "@/modules/maintenance/requests";
import type { Portal } from "@/server/authz/catalog";

interface Target {
  orgSlug: string;
  portal: Portal;
  requestId: string;
}

function Hidden({ orgSlug, portal, requestId, rowVersion }: Target & { rowVersion?: number }) {
  return (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      <input type="hidden" name="requestId" value={requestId} />
      {rowVersion === undefined ? null : <input type="hidden" name="rowVersion" value={rowVersion} />}
    </>
  );
}

function Submit({ pending, children, pendingLabel, variant = "primary" }: { pending: boolean; children: string; pendingLabel: string; variant?: "primary" | "secondary" | "danger" }) {
  const className = variant === "primary" ? "dw-button" : `dw-button dw-button--${variant}`;
  return (
    <button type="submit" className={className} disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

/** Status and priority for staff. Keyed by row version so each save starts from the saved values. */
export function TriageForms({ target, rowVersion, status, nextStatuses, priority }: { target: Target; rowVersion: number; status: RequestStatus; nextStatuses: readonly RequestStatus[]; priority: RequestPriority }) {
  const [statusState, statusAction, statusPending] = useActionState<RequestActionState, FormData>(changeRequestStatusAction, {});
  const [priorityState, priorityAction, priorityPending] = useActionState<RequestActionState, FormData>(setRequestPriorityAction, {});
  const error = statusState.error ?? priorityState.error;
  return (
    <div className="dw-stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <form key={`status-${rowVersion}`} action={statusAction} className="dw-form-row">
        <Hidden {...target} rowVersion={rowVersion} />
        <SelectField id="triage-status" name="status" label="Status" defaultValue={status} disabled={nextStatuses.length === 0}>
          {[status, ...nextStatuses].map((value) => (
            <option key={value} value={value}>
              {STATUS_LABELS[value]}
            </option>
          ))}
        </SelectField>
        <Submit pending={statusPending} pendingLabel="Saving…" variant="secondary">
          Save
        </Submit>
      </form>
      <form key={`priority-${rowVersion}`} action={priorityAction} className="dw-form-row">
        <Hidden {...target} rowVersion={rowVersion} />
        <SelectField id="triage-priority" name="priority" label="Priority" defaultValue={priority}>
          {Object.entries(PRIORITY_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </SelectField>
        <Submit pending={priorityPending} pendingLabel="Saving…" variant="secondary">
          Save
        </Submit>
      </form>
    </div>
  );
}

/** A message on the request; staff may mark it as an internal note. */
export function CommentForm({ target, allowInternal }: { target: Target; allowInternal: boolean }) {
  const [state, action, pending] = useActionState<RequestActionState, FormData>(addRequestCommentAction, {});
  return (
    <form action={action} className="dw-stack">
      <Hidden {...target} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id="request-comment" name="body" label="Message" defaultValue={state.values?.body} maxLength={4000} required />
      <div className="dw-between">
        {allowInternal ? <CheckField id="request-internal" name="internal" label="Internal Note" /> : <span />}
        <Submit pending={pending} pendingLabel="Posting…">
          Post
        </Submit>
      </div>
    </form>
  );
}

/** A tenant withdraws a request nobody has reviewed yet. */
export function CancelRequestForm({ target }: { target: Target }) {
  const [state, action, pending] = useActionState<RequestActionState, FormData>(cancelRequestAction, {});
  return (
    <form action={action} className="dw-stack">
      <Hidden {...target} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Submit pending={pending} pendingLabel="Cancelling…" variant="danger">
        Cancel Request
      </Submit>
    </form>
  );
}
