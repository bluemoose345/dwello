"use client";

import { useActionState } from "react";
import { updatePassword, type NewPasswordState } from "@/app/reset-password/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";

export function NewPasswordForm({ email, minLength }: { email?: string; minLength: number }) {
  const [state, formAction] = useActionState<NewPasswordState, FormData>(updatePassword, {});
  return (
    <form action={formAction} className="dw-stack" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {email ? <input type="hidden" name="username" autoComplete="username" value={email} readOnly /> : null}
      <Field
        id="new-password"
        name="password"
        type="password"
        label="New password"
        autoComplete="new-password"
        minLength={minLength}
        required
        hint={`At least ${minLength} characters. A few unrelated words work well, and password managers are welcome.`}
      />
      <Field id="confirm-password" name="confirmPassword" type="password" label="Confirm new password" autoComplete="new-password" required />
      <SubmitButton pendingLabel="Saving…">Save new password</SubmitButton>
    </form>
  );
}
