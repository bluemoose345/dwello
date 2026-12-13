"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { useFormStatus } from "react-dom";
import {
  addMemberAccessAction,
  removeMemberAccessAction,
  saveMemberDetailsAction,
  setMemberStatusAction,
  type MemberChangeState,
} from "@/app/o/[orgSlug]/manager/people/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { PhoneField } from "@/components/ui/PhoneField";
import { MAX_DISPLAY_NAME } from "@/modules/identity/profile-limits";
import { SelectField } from "@/components/ui/SelectField";
import type { AddableRole } from "@/modules/identity/members";

function SmallSubmit({ children, pendingLabel, variant, label }: { children: string; pendingLabel: string; variant: "secondary" | "quiet"; label?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={`dw-button dw-button--${variant} dw-button--small`} disabled={pending} aria-disabled={pending} aria-label={pending ? undefined : label}>
      {pending ? pendingLabel : children}
    </button>
  );
}

/** Removes one role from a member. */
export function RemoveAccessButton({ orgSlug, membershipId, assignmentId, label }: { orgSlug: string; membershipId: string; assignmentId: string; label: string }) {
  const [state, action] = useActionState<MemberChangeState, FormData>(removeMemberAccessAction, {});
  return (
    <form action={action} className="dw-stack-sm">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="membershipId" value={membershipId} />
      <input type="hidden" name="assignmentId" value={assignmentId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <span>
        <SmallSubmit variant="quiet" pendingLabel="Removing…" label={`Remove ${label}`}>
          Remove
        </SmallSubmit>
      </span>
    </form>
  );
}

/** The member's name (when the viewer may change it) and phone number, digits only. */
export function MemberDetailsForm({ orgSlug, membershipId, phone, name }: { orgSlug: string; membershipId: string; phone: string | null; name: string | null }) {
  const [state, action] = useActionState<MemberChangeState, FormData>(saveMemberDetailsAction, {});
  return (
    <form action={action} className="dw-stack-sm">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="membershipId" value={membershipId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {state.done ? <Alert tone="success">Saved</Alert> : null}
      {name !== null ? <Field key={`n${name}`} id="member-name" name="displayName" label="Name" defaultValue={name} required maxLength={MAX_DISPLAY_NAME} autoComplete="off" /> : null}
      <PhoneField key={phone ?? ""} id="member-phone" name="phone" defaultValue={phone ?? ""} autoComplete="off" />
      <span>
        <SmallSubmit variant="secondary" pendingLabel="Saving…">
          Save
        </SmallSubmit>
      </span>
    </form>
  );
}

/** Suspend or Reactivate. */
export function MemberStatusButton({ orgSlug, membershipId, status }: { orgSlug: string; membershipId: string; status: "suspended" | "active" }) {
  const [state, action] = useActionState<MemberChangeState, FormData>(setMemberStatusAction, {});
  return (
    <form action={action} className="dw-stack-sm">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="membershipId" value={membershipId} />
      <input type="hidden" name="status" value={status} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <span>
        <SmallSubmit variant="secondary" pendingLabel={status === "suspended" ? "Suspending…" : "Reactivating…"}>
          {status === "suspended" ? "Suspend" : "Reactivate"}
        </SmallSubmit>
      </span>
    </form>
  );
}

function AccessFields({ roles, properties }: { roles: AddableRole[]; properties: { id: string; name: string }[] }) {
  const [roleKey, setRoleKey] = useState(roles[0]?.key ?? "");
  const [where, setWhere] = useState("organization");
  const role = roles.find((candidate) => candidate.key === roleKey);
  const places = role
    ? [
        ...(role.organizationScope ? [{ value: "organization", label: "All Properties" }] : []),
        ...properties.filter((property) => role.propertyIds.includes(property.id)).map((property) => ({ value: property.id, label: property.name })),
      ]
    : [];
  const whereValue = places.some((place) => place.value === where) ? where : (places[0]?.value ?? "");
  return (
    <>
      <SelectField id="member-role" name="roleKey" label="Role" value={roleKey} onChange={(event) => setRoleKey(event.target.value)} required>
        {roles.map((candidate) => (
          <option key={candidate.key} value={candidate.key}>
            {candidate.name}
          </option>
        ))}
      </SelectField>
      <SelectField id="member-where" name="where" label="Properties" value={whereValue} onChange={(event) => setWhere(event.target.value)}>
        {places.map((place) => (
          <option key={place.value} value={place.value}>
            {place.label}
          </option>
        ))}
      </SelectField>
    </>
  );
}

/** Gives a member another staff role. Submitted by hand so the controlled selects keep their values. */
export function AddAccessForm({ orgSlug, membershipId, roles, properties }: { orgSlug: string; membershipId: string; roles: AddableRole[]; properties: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<MemberChangeState, FormData>(addMemberAccessAction, {});
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  }
  return (
    <form onSubmit={submit} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="membershipId" value={membershipId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <AccessFields key={state.done ?? 0} roles={roles} properties={properties} />
      <button type="submit" className="dw-button dw-auth__submit" disabled={pending} aria-disabled={pending}>
        {pending ? "Adding…" : "Add Access"}
      </button>
    </form>
  );
}
