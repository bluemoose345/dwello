"use client";

import { useActionState } from "react";
import { closeOccurrenceAction, occurrenceWorkOrderAction, scheduleStatusAction, type PreventiveActionState } from "@/app/o/[orgSlug]/preventive-actions";

function ErrorText({ state }: { state: PreventiveActionState }) {
  return state.error ? (
    <span role="alert" className="dw-small">
      {state.error}
    </span>
  ) : null;
}

/** Create Work Order, Done and Skip for one due occurrence. */
export function OccurrenceActions({ orgSlug, occurrenceId, name }: { orgSlug: string; occurrenceId: string; name: string }) {
  const [created, create, creating] = useActionState<PreventiveActionState, FormData>(occurrenceWorkOrderAction, {});
  const [closed, close, closing] = useActionState<PreventiveActionState, FormData>(closeOccurrenceAction, {});
  const busy = creating || closing;
  return (
    <span className="dw-inline">
      <form action={create} className="dw-inline">
        <input type="hidden" name="orgSlug" value={orgSlug} />
        <input type="hidden" name="occurrenceId" value={occurrenceId} />
        <button type="submit" className="dw-button dw-button--secondary dw-button--small" disabled={busy} aria-label={`Start ${name}`}>
          Create Work Order
        </button>
      </form>
      <form action={close} className="dw-inline">
        <input type="hidden" name="orgSlug" value={orgSlug} />
        <input type="hidden" name="occurrenceId" value={occurrenceId} />
        <button type="submit" name="action" value="done" className="dw-button dw-button--quiet dw-button--small" disabled={busy} aria-label={`Mark ${name} Done`}>
          Done
        </button>
        <button type="submit" name="action" value="skip" className="dw-button dw-button--quiet dw-button--small" disabled={busy} aria-label={`Skip ${name}`}>
          Skip
        </button>
      </form>
      <ErrorText state={created.error ? created : closed} />
    </span>
  );
}

const CHANGE_LABELS = { pause: "Pause", resume: "Resume", end: "End" } as const;

/** Pause or resume, and end, a schedule. */
export function ScheduleStatusButtons({ orgSlug, scheduleId, rowVersion, changes }: { orgSlug: string; scheduleId: string; rowVersion: number; changes: (keyof typeof CHANGE_LABELS)[] }) {
  const [state, action, pending] = useActionState<PreventiveActionState, FormData>(scheduleStatusAction, {});
  return (
    <form action={action} className="dw-inline">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="scheduleId" value={scheduleId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {changes.map((change) => (
        <button key={change} type="submit" name="change" value={change} className="dw-button dw-button--secondary" disabled={pending}>
          {CHANGE_LABELS[change]}
        </button>
      ))}
      <ErrorText state={state} />
    </form>
  );
}
