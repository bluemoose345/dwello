"use client";

import { useActionState } from "react";
import { logContactAction, type MessageActionState } from "@/app/o/[orgSlug]/message-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CONTACT_CHANNEL_LABELS, CONTACT_DIRECTION_LABELS } from "@/modules/messaging/labels";
import { CONTACT_CHANNELS, CONTACT_DIRECTIONS } from "@/modules/messaging/schema";
import type { MessageLocation } from "@/modules/messaging/service";

/** A call, email, text or visit for the contact log, with an optional follow-up. */
export function ContactLogForm({
  orgSlug,
  target,
  locations,
  organizationWide,
  assignees,
  contacts,
  now,
}: {
  orgSlug: string;
  target?: { kind: "work_order" | "request"; id: string };
  locations: MessageLocation[];
  organizationWide: boolean;
  assignees: { id: string; name: string }[];
  contacts: string[];
  /** Local date and time now, in the organization's time zone. */
  now: string;
}) {
  const [state, action, pending] = useActionState<MessageActionState, FormData>(logContactAction, {});
  const values = state.values;
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {target ? (
        <>
          <input type="hidden" name="targetKind" value={target.kind} />
          <input type="hidden" name="targetId" value={target.id} />
        </>
      ) : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="contact-name" name="contactName" label="Contact" list="contact-names" maxLength={120} defaultValue={values?.contactName} required autoComplete="off" />
        <datalist id="contact-names">
          {contacts.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Field id="contact-when" name="occurredAt" label="When" type="datetime-local" max={now} defaultValue={values?.occurredAt ?? now} required />
        <SelectField id="contact-channel" name="channel" label="Channel" defaultValue={values?.channel ?? "phone"} required>
          {CONTACT_CHANNELS.map((channel) => (
            <option key={channel} value={channel}>
              {CONTACT_CHANNEL_LABELS[channel]}
            </option>
          ))}
        </SelectField>
        <SelectField id="contact-direction" name="direction" label="Direction" defaultValue={values?.direction ?? "inbound"} required>
          {CONTACT_DIRECTIONS.map((direction) => (
            <option key={direction} value={direction}>
              {CONTACT_DIRECTION_LABELS[direction]}
            </option>
          ))}
        </SelectField>
        {target ? null : (
          <SelectField id="contact-location" name="location" label="Property" defaultValue={values?.location ?? ""} required={!organizationWide}>
            <option value="" disabled={!organizationWide}>
              {organizationWide ? "Organization" : "Choose"}
            </option>
            {locations.map((location) => (
              <option key={location.value} value={location.value}>
                {location.label}
              </option>
            ))}
          </SelectField>
        )}
      </div>
      <TextAreaField id="contact-summary" name="summary" label="Summary" maxLength={2000} defaultValue={values?.summary} required />
      <Field id="contact-outcome" name="outcome" label="Outcome" maxLength={500} defaultValue={values?.outcome} autoComplete="off" />
      <div className="dw-form-grid">
        <Field id="contact-follow-up" name="followUpOn" label="Follow Up On" type="date" defaultValue={values?.followUpOn} />
        <SelectField id="contact-assignee" name="followUpUserId" label="Follow Up By" defaultValue={values?.followUpUserId ?? ""}>
          <option value="">None</option>
          {assignees.map((assignee) => (
            <option key={assignee.id} value={assignee.id}>
              {assignee.name}
            </option>
          ))}
        </SelectField>
      </div>
      <div>
        <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
