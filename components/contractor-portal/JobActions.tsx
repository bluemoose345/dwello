"use client";

import { useActionState, useState } from "react";
import { jobProgressAction, replyToVisitAction, type JobActionState } from "@/app/o/[orgSlug]/contractor/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { TextAreaField } from "@/components/ui/TextAreaField";

interface JobTarget {
  orgSlug: string;
  workOrderId: string;
}

/** Start Work, or Mark Complete with what was done. */
export function JobProgress({ target, rowVersion, canStart, canComplete }: { target: JobTarget; rowVersion: number; canStart: boolean; canComplete: boolean }) {
  const [completing, setCompleting] = useState(false);
  const [state, action, pending] = useActionState<JobActionState, FormData>(async (previous, formData) => {
    const next = await jobProgressAction(previous, formData);
    if (!next.error) setCompleting(false);
    return next;
  }, {});
  if (!canStart && !canComplete) return null;
  const hidden = (step: string) => (
    <>
      <input type="hidden" name="orgSlug" value={target.orgSlug} />
      <input type="hidden" name="workOrderId" value={target.workOrderId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="step" value={step} />
    </>
  );
  if (canComplete && completing) {
    return (
      <form action={action} className="dw-stack">
        {hidden("complete")}
        {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
        <TextAreaField id="job-work-done" name="note" label="Work Done" rows={4} maxLength={4000} defaultValue={state.values?.note} required />
        <div className="dw-inline">
          <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
            {pending ? "Saving…" : "Mark Complete"}
          </button>
          <button type="button" className="dw-button dw-button--quiet" onClick={() => setCompleting(false)}>
            Cancel
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="dw-stack">
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {canStart ? (
        <form action={action}>
          {hidden("start")}
          <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
            {pending ? "Saving…" : "Start Work"}
          </button>
        </form>
      ) : (
        <button type="button" className="dw-button" onClick={() => setCompleting(true)}>
          Mark Complete
        </button>
      )}
    </div>
  );
}

/** Confirm a visit, or ask for another time. */
export function VisitReply({ target, appointmentId, confirmed }: { target: JobTarget; appointmentId: string; confirmed: boolean }) {
  const [asking, setAsking] = useState(false);
  const [state, action, pending] = useActionState<JobActionState, FormData>(async (previous, formData) => {
    const next = await replyToVisitAction(previous, formData);
    if (!next.error) setAsking(false);
    return next;
  }, {});
  const hidden = (response: string) => (
    <>
      <input type="hidden" name="orgSlug" value={target.orgSlug} />
      <input type="hidden" name="workOrderId" value={target.workOrderId} />
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <input type="hidden" name="response" value={response} />
    </>
  );
  if (asking) {
    return (
      <form action={action} className="dw-stack">
        {hidden("reschedule_requested")}
        {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
        <Field id={`visit-note-${appointmentId}`} name="note" label="Better Times" defaultValue={state.values?.note} maxLength={1000} autoComplete="off" required />
        <div className="dw-inline">
          <button type="submit" className="dw-button dw-button--small" disabled={pending} aria-disabled={pending}>
            {pending ? "Sending…" : "Send"}
          </button>
          <button type="button" className="dw-button dw-button--quiet dw-button--small" onClick={() => setAsking(false)}>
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
            {hidden("confirmed")}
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
