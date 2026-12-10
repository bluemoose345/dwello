"use client";

import Link from "next/link";
import { useActionState } from "react";
import {
  addComplianceAction,
  addContactAction,
  removeComplianceAction,
  removeContactAction,
  updateContactAction,
  verifyComplianceAction,
  type ContractorActionState,
} from "@/app/o/[orgSlug]/manager/contractors/actions";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import { PhoneField } from "@/components/ui/PhoneField";
import { SelectField } from "@/components/ui/SelectField";
import { COMPLIANCE_TYPE_LABELS, CONTACT_ROLE_LABELS } from "@/modules/contractors/labels";
import type { ContactView } from "@/modules/contractors/service";

const value = (state: ContractorActionState, name: string) => {
  const raw = state.values?.[name];
  return typeof raw === "string" ? raw : undefined;
};

export function AddContactForm({ orgSlug, contractorId }: { orgSlug: string; contractorId: string }) {
  const [state, action, pending] = useActionState<ContractorActionState, FormData>(addContactAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="contractorId" value={contractorId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="contact-name" name="name" label="Name" defaultValue={value(state, "name")} maxLength={200} required autoComplete="off" />
        <SelectField id="contact-role" name="role" label="Role" defaultValue={value(state, "role") ?? "dispatch"}>
          {Object.entries(CONTACT_ROLE_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <PhoneField id="contact-phone" name="phone" defaultValue={value(state, "phone")} autoComplete="off" />
        <Field id="contact-email" name="email" label="Email Address" type="email" defaultValue={value(state, "email")} maxLength={320} autoComplete="off" />
      </div>
      <div className="dw-between">
        <CheckField id="contact-primary" name="isPrimary" label="Primary Contact" />
        <button type="submit" className="dw-button dw-button--secondary" disabled={pending} aria-disabled={pending}>
          {pending ? "Adding…" : "Add Contact"}
        </button>
      </div>
    </form>
  );
}

/** Edits one contact in place of the add form; Cancel returns to the plain page. */
export function EditContactForm({ orgSlug, contact, cancelHref }: { orgSlug: string; contact: ContactView; cancelHref: string }) {
  const [state, action, pending] = useActionState<ContractorActionState, FormData>(updateContactAction, {});
  return (
    <form action={action} className="dw-stack" key={state.values ? JSON.stringify(state.values) : contact.id}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="contactId" value={contact.id} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="edit-contact-name" name="name" label="Name" defaultValue={value(state, "name") ?? contact.name} maxLength={200} required autoComplete="off" />
        <SelectField id="edit-contact-role" name="role" label="Role" defaultValue={value(state, "role") ?? contact.role}>
          {Object.entries(CONTACT_ROLE_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <PhoneField id="edit-contact-phone" name="phone" defaultValue={value(state, "phone") ?? contact.phone ?? ""} autoComplete="off" />
        <Field id="edit-contact-email" name="email" label="Email Address" type="email" defaultValue={value(state, "email") ?? contact.email ?? ""} maxLength={320} autoComplete="off" />
      </div>
      <div className="dw-between">
        <CheckField id="edit-contact-primary" name="isPrimary" label="Primary Contact" defaultChecked={contact.isPrimary} />
        <span className="dw-inline">
          <Link href={cancelHref} className="dw-button dw-button--quiet" scroll={false}>
            Cancel
          </Link>
          <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
            {pending ? "Saving…" : "Save Contact"}
          </button>
        </span>
      </div>
    </form>
  );
}

export function AddComplianceForm({ orgSlug, contractorId }: { orgSlug: string; contractorId: string }) {
  const [state, action, pending] = useActionState<ContractorActionState, FormData>(addComplianceAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="contractorId" value={contractorId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <SelectField id="compliance-type" name="itemType" label="Type" defaultValue={value(state, "itemType") ?? "insurance"}>
          {Object.entries(COMPLIANCE_TYPE_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <Field id="compliance-expires" name="expiresOn" label="Expires" type="date" defaultValue={value(state, "expiresOn")} />
        <Field id="compliance-number" name="identifier" label="Number" defaultValue={value(state, "identifier")} maxLength={100} autoComplete="off" />
        <Field id="compliance-issuer" name="issuer" label="Issuer" defaultValue={value(state, "issuer")} maxLength={200} autoComplete="off" />
      </div>
      <div className="dw-between">
        <CheckField id="compliance-verified" name="verified" label="Verified" />
        <button type="submit" className="dw-button dw-button--secondary" disabled={pending} aria-disabled={pending}>
          {pending ? "Adding…" : "Add Item"}
        </button>
      </div>
    </form>
  );
}

function RowButton({
  action,
  orgSlug,
  field,
  id,
  label,
  ariaLabel,
  variant = "quiet",
}: {
  action: (state: ContractorActionState, data: FormData) => Promise<ContractorActionState>;
  orgSlug: string;
  field: "contactId" | "itemId";
  id: string;
  label: string;
  ariaLabel: string;
  variant?: "quiet" | "secondary";
}) {
  const [state, formAction, pending] = useActionState<ContractorActionState, FormData>(action, {});
  return (
    <form action={formAction} className="dw-inline">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name={field} value={id} />
      <button type="submit" className={`dw-button dw-button--${variant} dw-button--small`} disabled={pending} aria-label={ariaLabel}>
        {label}
      </button>
      {state.error ? <span role="alert" className="dw-small">{state.error}</span> : null}
    </form>
  );
}

export function RemoveContactButton({ orgSlug, contactId, name }: { orgSlug: string; contactId: string; name: string }) {
  return <RowButton action={removeContactAction} orgSlug={orgSlug} field="contactId" id={contactId} label="Remove" ariaLabel={`Remove ${name}`} />;
}

export function ComplianceRowActions({ orgSlug, itemId, verified, name }: { orgSlug: string; itemId: string; verified: boolean; name: string }) {
  return (
    <span className="dw-inline">
      {verified ? null : (
        <RowButton action={verifyComplianceAction} orgSlug={orgSlug} field="itemId" id={itemId} label="Verify" ariaLabel={`Verify ${name}`} variant="secondary" />
      )}
      <RowButton action={removeComplianceAction} orgSlug={orgSlug} field="itemId" id={itemId} label="Remove" ariaLabel={`Remove ${name}`} />
    </span>
  );
}
