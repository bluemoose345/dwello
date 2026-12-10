"use client";

import { startTransition, useActionState, useRef, useState, type FormEvent } from "react";
import { addTenantAction, changeOwnerAction, moveOutAction, type PeopleState } from "@/app/o/[orgSlug]/manager/properties/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { PhoneField } from "@/components/ui/PhoneField";
import { SelectField } from "@/components/ui/SelectField";
import type { PartyOption } from "@/modules/portfolio/people";

/** Pick a recorded person or company, or add a new one (name, email, phone). */
function PartyFields({ idPrefix, label, parties, canAdd }: { idPrefix: string; label: string; parties: PartyOption[]; canAdd: boolean }) {
  const [choice, setChoice] = useState(parties.length === 0 && canAdd ? "new:person" : "");
  const adding = choice.startsWith("new:");
  return (
    <>
      <SelectField id={`${idPrefix}-party`} name="party" label={label} value={choice} onChange={(event) => setChoice(event.target.value)} required>
        {parties.length > 0 ? (
          <option value="" disabled>
            Choose
          </option>
        ) : null}
        {parties.map((party) => (
          <option key={party.id} value={party.id}>
            {party.name}
          </option>
        ))}
        {canAdd ? (
          <>
            <option value="new:person">New Person</option>
            <option value="new:company">New Company</option>
          </>
        ) : null}
      </SelectField>
      {adding ? (
        <>
          <Field id={`${idPrefix}-name`} name="name" label="Name" maxLength={200} required autoComplete="off" />
          <Field id={`${idPrefix}-email`} name="email" label="Email Address" type="email" maxLength={320} autoComplete="off" />
          <PhoneField id={`${idPrefix}-phone`} name="phone" autoComplete="off" />
        </>
      ) : null}
    </>
  );
}

/** Submitted by hand: React resets a form after its action, which would put the controlled select back. */
function useManualSubmit(action: (data: FormData) => void) {
  const formRef = useRef<HTMLFormElement>(null);
  function send(extra?: Record<string, string>) {
    if (!formRef.current) return;
    const data = new FormData(formRef.current);
    for (const [key, value] of Object.entries(extra ?? {})) data.set(key, value);
    startTransition(() => action(data));
  }
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send();
  }
  return { formRef, send, onSubmit };
}

export function ChangeOwnerForm({ orgSlug, propertyId, parties, canAdd, today }: { orgSlug: string; propertyId: string; parties: PartyOption[]; canAdd: boolean; today: string }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(changeOwnerAction, {});
  const { formRef, onSubmit } = useManualSubmit(action);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="dw-stack" key={state.done ?? 0}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="propertyId" value={propertyId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <PartyFields idPrefix="owner" label="Owner" parties={parties} canAdd={canAdd} />
        <Field id="owner-starts" name="startsOn" label="Starts On" type="date" defaultValue={today} required />
      </div>
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : "Save Owner"}
        </button>
      </div>
    </form>
  );
}

export function AddTenantForm({
  orgSlug,
  propertyId,
  units,
  parties,
  canAdd,
  today,
}: {
  orgSlug: string;
  propertyId: string;
  units: { id: string; unitNumber: string }[];
  parties: PartyOption[];
  canAdd: boolean;
  today: string;
}) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(addTenantAction, {});
  const { formRef, send, onSubmit } = useManualSubmit(action);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="dw-stack" key={state.done ?? 0}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="propertyId" value={propertyId} />
      {state.overlap ? (
        <Alert tone="warning">
          <span className="dw-inline">
            <span>Also Renting {state.overlap.join(" · ")}</span>
            <button type="button" className="dw-button dw-button--secondary dw-button--small" disabled={pending} onClick={() => send({ confirmOverlap: "yes" })}>
              Add Anyway
            </button>
          </span>
        </Alert>
      ) : state.error ? (
        <Alert tone="danger">{state.error}</Alert>
      ) : null}
      <div className="dw-form-grid">
        <SelectField id="tenant-unit" name="unitId" label="Unit" defaultValue={units[0]?.id} required>
          {units.map((unit) => (
            <option key={unit.id} value={unit.id}>
              {unit.unitNumber}
            </option>
          ))}
        </SelectField>
        <PartyFields idPrefix="tenant" label="Tenant" parties={parties} canAdd={canAdd} />
        <Field id="tenant-starts" name="startsOn" label="Move In" type="date" defaultValue={today} required />
      </div>
      <div className="dw-inline">
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Adding…" : "Add Tenant"}
        </button>
      </div>
    </form>
  );
}

/** Move Out opens a date and a confirm button in the row. */
export function MoveOutButton({ orgSlug, propertyId, memberId, name, today }: { orgSlug: string; propertyId: string; memberId: string; name: string; today: string }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(moveOutAction, {});
  // Open until a move-out saves (state.done changes) after it was opened.
  const [openedAt, setOpenedAt] = useState<{ done: number | undefined } | null>(null);
  const open = openedAt !== null && state.done === openedAt.done;
  if (!open) {
    return (
      <button type="button" className="dw-button dw-button--quiet dw-button--small" aria-label={`Move Out ${name}`} onClick={() => setOpenedAt({ done: state.done })}>
        Move Out
      </button>
    );
  }
  return (
    <form action={action} className="dw-inline dw-inline--end">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="propertyId" value={propertyId} />
      <input type="hidden" name="memberId" value={memberId} />
      {state.error ? (
        <span role="alert" className="dw-small">
          {state.error}
        </span>
      ) : null}
      <input type="date" name="endsOn" className="dw-input dw-input--small" defaultValue={today} aria-label="Move Out Date" required />
      <button type="submit" className="dw-button dw-button--secondary dw-button--small" disabled={pending} aria-disabled={pending}>
        {pending ? "Saving…" : "Confirm"}
      </button>
      <button type="button" className="dw-button dw-button--quiet dw-button--small" onClick={() => setOpenedAt(null)} disabled={pending}>
        Cancel
      </button>
    </form>
  );
}
