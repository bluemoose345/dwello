"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestPasswordReset, type ResetRequestState } from "@/app/forgot-password/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";

export function ForgotPasswordForm() {
  const [state, formAction] = useActionState<ResetRequestState, FormData>(requestPasswordReset, {});
  if (state.sent) {
    return (
      <div className="dw-stack">
        <Alert tone="success">
          If that address belongs to a Dwello account, a reset link is on its way. It works once and expires soon, so
          open it on this device.
        </Alert>
        <Link href="/sign-in" className="dw-auth__link">
          Back to sign in
        </Link>
      </div>
    );
  }
  return (
    <form action={formAction} className="dw-stack" noValidate>
      <p className="dw-mt-0 dw-mb-0">Enter the email address you sign in with and we&apos;ll send you a link to choose a new password.</p>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field id="reset-email" name="email" type="email" label="Email address" autoComplete="username" inputMode="email" required />
      <SubmitButton pendingLabel="Sending…">Send reset link</SubmitButton>
      <Link href="/sign-in" className="dw-auth__link">
        Back to sign in
      </Link>
    </form>
  );
}
