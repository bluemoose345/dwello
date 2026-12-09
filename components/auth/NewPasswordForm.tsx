"use client";

import { useActionState } from "react";
import { updatePassword, type NewPasswordState } from "@/app/reset-password/actions";
import { Alert } from "@/components/ui/Alert";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";

export function NewPasswordForm({ email, minLength }: { email?: string; minLength: number }) {
  const [state, formAction] = useActionState<NewPasswordState, FormData>(updatePassword, {});
  return (
    <form action={formAction} className="dw-stack" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {email ? <input type="hidden" name="username" autoComplete="username" value={email} readOnly /> : null}
      <PasswordField
        id="new-password"
        name="password"
        label="New Password"
        autoComplete="new-password"
        minLength={minLength}
        required
      />
      <PasswordField id="confirm-password" name="confirmPassword" label="Confirm Password" autoComplete="new-password" required />
      <SubmitButton pendingLabel="Saving…">Save Password</SubmitButton>
    </form>
  );
}
