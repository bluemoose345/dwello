"use client";

import { useActionState } from "react";
import { sendMessageAction, startConversationAction, type MessageActionState } from "@/app/o/[orgSlug]/message-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CONVERSATION_KIND_LABELS } from "@/modules/messaging/labels";
import type { ConversationKind } from "@/modules/messaging/schema";
import type { MessageLocation } from "@/modules/messaging/service";
import type { Portal } from "@/server/authz/catalog";

function Submit({ pending, children, pendingLabel }: { pending: boolean; children: string; pendingLabel: string }) {
  return (
    <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

const KINDS: readonly ConversationKind[] = ["tenant", "owner", "internal"];

/**
 * A new conversation. Staff choose who it is with and where (or come from a
 * work order, which decides the place); landlords and tenants choose a
 * property or home only when they have more than one.
 */
export function NewMessageForm({
  orgSlug,
  portal,
  locations,
  workOrderId,
  defaultKind,
}: {
  orgSlug: string;
  portal: Portal;
  locations: MessageLocation[];
  workOrderId?: string;
  defaultKind?: ConversationKind;
}) {
  const [state, action, pending] = useActionState<MessageActionState, FormData>(startConversationAction, {});
  const values = state.values;
  const chooseLocation = !workOrderId && (portal === "manager" || locations.length > 1);
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      {workOrderId ? <input type="hidden" name="workOrderId" value={workOrderId} /> : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        {portal === "manager" ? (
          <SelectField id="message-kind" name="kind" label="To" defaultValue={values?.kind ?? defaultKind ?? "tenant"} required>
            {KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {CONVERSATION_KIND_LABELS[kind]}
              </option>
            ))}
          </SelectField>
        ) : null}
        {chooseLocation ? (
          <SelectField id="message-location" name="location" label={portal === "tenant" ? "Home" : "Property"} defaultValue={values?.location ?? ""} required>
            <option value="" disabled>
              Choose
            </option>
            {locations.map((location) => (
              <option key={location.value} value={location.value}>
                {location.label}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <Field id="message-subject" name="subject" label="Subject" maxLength={120} defaultValue={values?.subject} />
      <TextAreaField id="message-body" name="body" label="Message" maxLength={4000} defaultValue={values?.body} required />
      <div>
        <Submit pending={pending} pendingLabel="Sending…">
          Send
        </Submit>
      </div>
    </form>
  );
}

/** Reply box under a conversation. The form clears itself after sending. */
export function ReplyForm({ orgSlug, portal, conversationId }: { orgSlug: string; portal: Portal; conversationId: string }) {
  const [state, action, pending] = useActionState<MessageActionState, FormData>(sendMessageAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      <input type="hidden" name="conversationId" value={conversationId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <TextAreaField id="message-reply" name="body" label="Reply" maxLength={4000} defaultValue={state.error ? state.values?.body : undefined} required />
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel="Sending…">
          Send
        </Submit>
      </div>
    </form>
  );
}
