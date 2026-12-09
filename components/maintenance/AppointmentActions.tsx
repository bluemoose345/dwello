"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { respondToAppointmentAction, type RequestActionState } from "@/app/o/[orgSlug]/request-actions";
import {
  appointmentOutcomeAction,
  rescheduleAppointmentAction,
  scheduleAppointmentAction,
  type WorkOrderActionState,
} from "@/app/o/[orgSlug]/manager/work-orders/actions";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import type { Portal } from "@/server/authz/catalog";

interface WorkOrderTarget {
  orgSlug: string;
  workOrderId: string;
}

/** Date, start and end of a visit. Keeps typed values when the server refuses them. */
function VisitWindowForm({
  idPrefix,
  hidden,
  initial,
  submitLabel,
  action,
  onCancel,
}: {
  idPrefix: string;
  hidden: Record<string, string>;
  initial?: { date?: string; startTime?: string; endTime?: string };
  submitLabel: string;
  action: (state: WorkOrderActionState, formData: FormData) => Promise<WorkOrderActionState>;
  onCancel?: () => void;
}) {
  const [state, formAction, pending] = useActionState<WorkOrderActionState, FormData>(action, {});
  const values = state.values ?? initial ?? {};

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="dw-stack" onSubmit={onSubmit}>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {state.error ? <Alert tone={state.overlap ? "warning" : "danger"}>{state.error}</Alert> : null}
      <div className="dw-form-grid dw-form-grid--3">
        <Field id={`${idPrefix}-date`} name="date" label="Date" type="date" defaultValue={values.date} required />
        <Field id={`${idPrefix}-start`} name="startTime" label="Start" type="time" step={900} defaultValue={values.startTime} required />
        <Field id={`${idPrefix}-end`} name="endTime" label="End" type="time" step={900} defaultValue={values.endTime} required />
      </div>
      {state.overlap ? <CheckField id={`${idPrefix}-overlap`} name="allowOverlap" label="Book Anyway" /> : null}
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
        {onCancel ? (
          <button type="button" className="dw-button dw-button--quiet" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function ScheduleVisitForm({ target }: { target: WorkOrderTarget }) {
  return <VisitWindowForm idPrefix="visit" hidden={{ ...target }} submitLabel="Book Visit" action={scheduleAppointmentAction} />;
}

/** Move, finish, miss or cancel one scheduled visit. */
export function VisitControls({
  target,
  appointmentId,
  rowVersion,
  window,
}: {
  target: WorkOrderTarget;
  appointmentId: string;
  rowVersion: number;
  window: { date: string; startTime: string; endTime: string };
}) {
  const [moving, setMoving] = useState(false);
  const [state, action, pending] = useActionState<WorkOrderActionState, FormData>(appointmentOutcomeAction, {});
  if (moving) {
    return (
      <VisitWindowForm
        idPrefix={`move-${appointmentId}`}
        hidden={{ ...target, appointmentId, rowVersion: String(rowVersion) }}
        initial={window}
        submitLabel="Save"
        action={rescheduleAppointmentAction}
        onCancel={() => setMoving(false)}
      />
    );
  }
  const outcome = (value: string, text: string, variant: string) => (
    <form action={action}>
      <input type="hidden" name="orgSlug" value={target.orgSlug} />
      <input type="hidden" name="workOrderId" value={target.workOrderId} />
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="outcome" value={value} />
      <button type="submit" className={`dw-button dw-button--${variant} dw-button--small`} disabled={pending} aria-disabled={pending}>
        {text}
      </button>
    </form>
  );
  return (
    <div className="dw-stack">
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-inline">
        <button type="button" className="dw-button dw-button--secondary dw-button--small" onClick={() => setMoving(true)}>
          Move
        </button>
        {outcome("completed", "Done", "secondary")}
        {outcome("missed", "Missed", "secondary")}
        {outcome("cancelled", "Cancel Visit", "quiet")}
      </div>
    </div>
  );
}

/** The tenant's reply to a visit: confirm, or ask for another time. */
export function VisitResponseForm({ orgSlug, portal, requestId, appointmentId, confirmed }: { orgSlug: string; portal: Portal; requestId: string; appointmentId: string; confirmed: boolean }) {
  const [asking, setAsking] = useState(false);
  const [state, action, pending] = useActionState<RequestActionState, FormData>(respondToAppointmentAction, {});
  const hidden = (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="appointmentId" value={appointmentId} />
    </>
  );
  if (asking) {
    return (
      <form action={action} className="dw-stack">
        {hidden}
        <input type="hidden" name="response" value="reschedule_requested" />
        {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
        <Field id={`visit-note-${appointmentId}`} name="note" label="Better Times" defaultValue={state.values?.note} maxLength={1000} autoComplete="off" />
        <div className="dw-inline">
          <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
            {pending ? "Sending…" : "Send"}
          </button>
          <button type="button" className="dw-button dw-button--quiet" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="dw-stack">
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-inline">
        {confirmed ? null : (
          <form action={action}>
            {hidden}
            <input type="hidden" name="response" value="confirmed" />
            <button type="submit" className="dw-button dw-button--small" disabled={pending} aria-disabled={pending}>
              Confirm
            </button>
          </form>
        )}
        <button type="button" className="dw-button dw-button--secondary dw-button--small" onClick={() => setAsking(true)}>
          Request New Time
        </button>
      </div>
    </div>
  );
}
