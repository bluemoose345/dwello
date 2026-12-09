"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { createInvitationAction, type InvitationLinkState, type InviteFormValues } from "@/app/o/[orgSlug]/manager/people/actions";
import { Alert } from "@/components/ui/Alert";
import { CopyField } from "@/components/ui/CopyField";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import type { InvitationOptions } from "@/modules/identity/invitations";

/** Shows a freshly issued link once, with what the administrator needs to do next. */
export function InvitationLinkNotice({ state }: { state: InvitationLinkState }) {
  if (!state.link) return null;
  return (
    <div className="dw-stack">
      <Alert tone="success" title="Link ready.">
        Copy it and send it to {state.email} yourself, by email or text. Dwello doesn’t send it. It works once, until{" "}
        {state.expiresOn}. This is the only time it’s shown; if it gets lost, create a new link.
      </Alert>
      <CopyField label={`Invitation link for ${state.email}`} value={state.link} />
    </div>
  );
}

function InviteFields({ orgSlug, options, initial }: { orgSlug: string; options: InvitationOptions; initial?: InviteFormValues }) {
  const defaultRole = options.roles.find((role) => role.key === "property_manager") ?? options.roles[0];
  const [roleKey, setRoleKey] = useState(initial?.roleKey || defaultRole?.key || "");
  const role = options.roles.find((candidate) => candidate.key === roleKey);
  const initialWhere = initial?.scope === "property" ? initial.propertyId : "organization";
  const [where, setWhere] = useState(initialWhere || "organization");
  const [partyId, setPartyId] = useState(initial?.partyId ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");

  const staffRoles = options.roles.filter((candidate) => candidate.relationship === null);
  const relationshipRoles = options.roles.filter((candidate) => candidate.relationship !== null);
  const places = role
    ? [
        ...(role.organizationScope ? [{ value: "organization", label: "All properties, including ones added later" }] : []),
        ...options.properties
          .filter((property) => role.propertyIds.includes(property.id))
          .map((property) => ({ value: property.id, label: `${property.name} only` })),
      ]
    : [];
  const whereValue = places.some((place) => place.value === where) ? where : (places[0]?.value ?? "");
  const parties = role?.relationship
    ? options.parties.filter((party) => (role.relationship === "ownership" ? party.isOwner : party.isOccupant))
    : [];

  function chooseParty(id: string) {
    setPartyId(id);
    const party = options.parties.find((candidate) => candidate.id === id);
    if (party?.email && !email) setEmail(party.email);
    if (party && party.partyType === "person" && !displayName) setDisplayName(party.displayName);
  }

  return (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <SelectField
        id="invite-role"
        name="roleKey"
        label="Access"
        value={roleKey}
        onChange={(event) => setRoleKey(event.target.value)}
        hint={role?.description}
        required
      >
        {staffRoles.length > 0 ? (
          <optgroup label="Your team (manager portal)">
            {staffRoles.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {relationshipRoles.length > 0 ? (
          <optgroup label="Owners and tenants">
            {relationshipRoles.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </SelectField>

      {role && !role.relationship ? (
        <>
          <SelectField id="invite-where" name="where" label="For" value={whereValue} onChange={(event) => setWhere(event.target.value)}>
            {places.map((place) => (
              <option key={place.value} value={place.value}>
                {place.label}
              </option>
            ))}
          </SelectField>
          <input type="hidden" name="scope" value={whereValue === "organization" ? "organization" : "property"} />
          <input type="hidden" name="propertyId" value={whereValue === "organization" ? "" : whereValue} />
        </>
      ) : null}

      {role?.relationship ? (
        <>
          <input type="hidden" name="scope" value="organization" />
          {parties.length > 0 ? (
            <SelectField
              id="invite-party"
              name="partyId"
              label={role.relationship === "ownership" ? "Owner" : "Tenant"}
              value={partyId}
              onChange={(event) => chooseParty(event.target.value)}
              hint={
                role.relationship === "ownership"
                  ? "They will see the properties this owner owns, and nothing else."
                  : "They will see their own home, and nothing else."
              }
              required
            >
              <option value="">Choose…</option>
              {parties.map((party) => (
                <option key={party.id} value={party.id}>
                  {party.displayName}
                </option>
              ))}
            </SelectField>
          ) : (
            <Alert tone="info">
              {role.relationship === "ownership"
                ? "Every owner recorded in this workspace already has a login or a waiting invitation."
                : "Every current tenant recorded in this workspace already has a login or a waiting invitation."}
            </Alert>
          )}
        </>
      ) : null}

      <Field
        id="invite-email"
        name="email"
        type="email"
        label="Their email address"
        autoComplete="off"
        required
        maxLength={320}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        hint="This becomes their sign-in address. Only this address can accept the link."
      />
      <Field
        id="invite-name"
        name="displayName"
        label="Their name (optional)"
        autoComplete="off"
        maxLength={200}
        value={displayName}
        onChange={(event) => setDisplayName(event.target.value)}
        hint="Shown here until they accept. They confirm their own name when they do."
      />
    </>
  );
}

export function InviteForm({ orgSlug, options }: { orgSlug: string; options: InvitationOptions }) {
  const [state, formAction, pending] = useActionState<InvitationLinkState, FormData>(createInvitationAction, {});
  if (options.roles.length === 0) {
    return <Alert tone="info">There is no access you can give in this workspace.</Alert>;
  }

  // Submitted through onSubmit rather than <form action>: React resets a form
  // after its action runs, which would leave the controlled "Access" list
  // showing a different role from the one held in state. The fields clear
  // after a successful invitation by remounting (key) instead.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <div className="dw-stack">
      <InvitationLinkNotice state={state} />
      <form onSubmit={submit} className="dw-stack" noValidate>
        {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
        <InviteFields key={state.invitationId ?? "new"} orgSlug={orgSlug} options={options} initial={state.values} />
        <button type="submit" className="dw-button dw-auth__submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Creating link…" : "Create invitation link"}
        </button>
      </form>
    </div>
  );
}
