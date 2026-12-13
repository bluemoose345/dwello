"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { EmailChangeState } from "@/app/account/email-link";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";

type EmailChangeAction = (previous: EmailChangeState, formData: FormData) => Promise<EmailChangeState>;

function Hidden({ values }: { values: Record<string, string> }) {
  return (
    <>
      {Object.entries(values).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}

function Submit({ children, pendingLabel, quiet }: { children: string; pendingLabel: string; quiet?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={`dw-button dw-button--${quiet ? "quiet" : "secondary"} dw-button--small`}
      disabled={pending}
      aria-disabled={pending}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

/** New address (and, for your own, your password); the link goes to the new address. */
export function ChangeEmailForm({ action, hidden, idPrefix, withPassword }: { action: EmailChangeAction; hidden: Record<string, string>; idPrefix: string; withPassword: boolean }) {
  const [state, formAction] = useActionState<EmailChangeState, FormData>(action, {});
  return (
    <form action={formAction} className="dw-stack-sm">
      <Hidden values={hidden} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {state.sent ? <Alert tone="success">Link Sent</Alert> : null}
      <Field key={state.done ?? 0} id={`${idPrefix}-new-email`} name="newEmail" label="New Email" type="email" required maxLength={320} autoComplete="off" />
      {withPassword ? <PasswordField key={`p${state.done ?? 0}`} id={`${idPrefix}-password`} name="password" label="Password" required autoComplete="current-password" /> : null}
      <span>
        <Submit pendingLabel="Sending…">Send Link</Submit>
      </span>
    </form>
  );
}

/** Stops a waiting link from working. */
export function CancelEmailChangeButton({ action, hidden, label }: { action: EmailChangeAction; hidden: Record<string, string>; label: string }) {
  const [state, formAction] = useActionState<EmailChangeState, FormData>(action, {});
  return (
    <form action={formAction} className="dw-stack-sm" aria-label={label}>
      <Hidden values={hidden} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <span>
        <Submit quiet pendingLabel="Cancelling…">
          Cancel
        </Submit>
      </span>
    </form>
  );
}
