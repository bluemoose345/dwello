"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import {
  createInvitationAction,
  emailInvitationAction,
  type InvitationEmailState,
  type InvitationLinkState,
  type InviteFormValues,
} from "@/app/o/[orgSlug]/manager/people/actions";
import { Alert } from "@/components/ui/Alert";
import { CopyField } from "@/components/ui/CopyField";
import { Field } from "@/components/ui/Field";
import { PhoneField } from "@/components/ui/PhoneField";
import { SelectField } from "@/components/ui/SelectField";
import type { InvitationOptions } from "@/modules/identity/invitations";

/** Sends the link just shown from the person's own Gmail, only when they press it. */
function EmailInvitationButton({ orgSlug, invitationId, token, email }: { orgSlug: string; invitationId: string; token: string; email: string }) {
  const [state, action, pending] = useActionState<InvitationEmailState, FormData>(emailInvitationAction, {});
  if (state.sent) return <Alert tone="success">{`Emailed to ${email}.`}</Alert>;
  return (
    <form action={action} className="dw-stack-sm">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invitationId" value={invitationId} />
      <input type="hidden" name="token" value={token} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <span>
        <button type="submit" className="dw-button dw-button--secondary dw-button--small" disabled={pending} aria-disabled={pending}>
          {pending ? "Sending…" : "Email Invitation"}
        </button>
      </span>
    </form>
  );
}

/** A freshly issued link. It is shown once, here; it is emailed only when the person presses Email Invitation. */
export function InvitationLinkNotice({ state, orgSlug, canEmail }: { state: InvitationLinkState; orgSlug: string; canEmail: boolean }) {
  if (!state.link) return null;
  return (
    <div className="dw-stack-sm">
      <CopyField label="Invitation Link" value={state.link} />
      {canEmail && state.token && state.invitationId && state.email ? (
        <EmailInvitationButton key={state.token} orgSlug={orgSlug} invitationId={state.invitationId} token={state.token} email={state.email} />
      ) : null}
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
  const [contactId, setContactId] = useState(initial?.contactId ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");

  const staffRoles = options.roles.filter((candidate) => candidate.relationship === null);
  const relationshipRoles = options.roles.filter((candidate) => candidate.relationship === "ownership" || candidate.relationship === "occupancy");
  const contractorRoles = options.roles.filter((candidate) => candidate.relationship === "contractor");
  const places = role
    ? [
        ...(role.organizationScope ? [{ value: "organization", label: "All Properties" }] : []),
        ...options.properties
          .filter((property) => role.propertyIds.includes(property.id))
          .map((property) => ({ value: property.id, label: property.name })),
      ]
    : [];
  const whereValue = places.some((place) => place.value === where) ? where : (places[0]?.value ?? "");
  const partyRole = role?.relationship === "ownership" || role?.relationship === "occupancy";
  const parties = partyRole
    ? options.parties.filter((party) => (role.relationship === "ownership" ? party.isOwner : party.isOccupant))
    : [];

  function chooseParty(id: string) {
    setPartyId(id);
    const party = options.parties.find((candidate) => candidate.id === id);
    if (party?.email && !email) setEmail(party.email);
    if (party && party.partyType === "person" && !displayName) setDisplayName(party.displayName);
  }

  function chooseContact(id: string) {
    setContactId(id);
    const contact = options.contacts.find((candidate) => candidate.id === id);
    if (contact?.email && !email) setEmail(contact.email);
    if (contact && !displayName) setDisplayName(contact.name);
  }

  return (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <SelectField
        id="invite-role"
        name="roleKey"
        label="Role"
        value={roleKey}
        onChange={(event) => setRoleKey(event.target.value)}
        required
      >
        {staffRoles.length > 0 ? (
          <optgroup label="Staff">
            {staffRoles.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {relationshipRoles.length > 0 ? (
          <optgroup label="Owners and Tenants">
            {relationshipRoles.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {contractorRoles.length > 0 ? (
          <optgroup label="Contractors">
            {contractorRoles.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </SelectField>

      {role && !role.relationship ? (
        <>
          <SelectField id="invite-where" name="where" label="Properties" value={whereValue} onChange={(event) => setWhere(event.target.value)}>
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

      {role?.relationship === "contractor" ? (
        <>
          <input type="hidden" name="scope" value="organization" />
          {options.contacts.length > 0 ? (
            <SelectField id="invite-contact" name="contactId" label="Contact" value={contactId} onChange={(event) => chooseContact(event.target.value)} required>
              <option value="">Select…</option>
              {options.contacts.map((contact) => (
                <option key={contact.id} value={contact.id}>
                  {`${contact.name}, ${contact.contractorName}`}
                </option>
              ))}
            </SelectField>
          ) : (
            <Alert tone="info">No contacts to invite.</Alert>
          )}
        </>
      ) : null}

      {partyRole && role ? (
        <>
          <input type="hidden" name="scope" value="organization" />
          {parties.length > 0 ? (
            <SelectField
              id="invite-party"
              name="partyId"
              label={role.relationship === "ownership" ? "Owner" : "Tenant"}
              value={partyId}
              onChange={(event) => chooseParty(event.target.value)}
              required
            >
              <option value="">Select…</option>
              {parties.map((party) => (
                <option key={party.id} value={party.id}>
                  {party.displayName}
                </option>
              ))}
            </SelectField>
          ) : (
            <Alert tone="info">{role.relationship === "ownership" ? "No owners to invite." : "No tenants to invite."}</Alert>
          )}
        </>
      ) : null}

      <Field
        id="invite-email"
        name="email"
        type="email"
        label="Email Address"
        autoComplete="off"
        required
        maxLength={320}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <Field
        id="invite-name"
        name="displayName"
        label="Name"
        autoComplete="off"
        maxLength={200}
        value={displayName}
        onChange={(event) => setDisplayName(event.target.value)}
      />
      <PhoneField id="invite-phone" name="phone" autoComplete="off" defaultValue={initial?.phone ?? ""} />
    </>
  );
}

export function InviteForm({ orgSlug, options, canEmail }: { orgSlug: string; options: InvitationOptions; canEmail: boolean }) {
  const [state, formAction, pending] = useActionState<InvitationLinkState, FormData>(createInvitationAction, {});
  if (options.roles.length === 0) {
    return <Alert tone="info">No roles to give.</Alert>;
  }

  // Submitted through onSubmit rather than <form action>: React resets a form
  // after its action runs, which would leave the controlled "Role" list
  // showing a different role from the one held in state. The fields clear
  // after a successful invitation by remounting (key) instead.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <div className="dw-stack">
      <InvitationLinkNotice state={state} orgSlug={orgSlug} canEmail={canEmail} />
      <form onSubmit={submit} className="dw-stack" noValidate>
        {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
        <InviteFields key={state.invitationId ?? "new"} orgSlug={orgSlug} options={options} initial={state.values} />
        <button type="submit" className="dw-button dw-auth__submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Creating…" : "Create Link"}
        </button>
      </form>
    </div>
  );
}
