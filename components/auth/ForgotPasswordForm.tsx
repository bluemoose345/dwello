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
        <Alert tone="success">Check your email for a reset link.</Alert>
        <Link href="/sign-in" className="dw-auth__link">
          Back to Sign In
        </Link>
      </div>
    );
  }
  return (
    <form action={formAction} className="dw-stack" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field id="reset-email" name="email" type="email" label="Email Address" autoComplete="username" inputMode="email" required />
      <SubmitButton pendingLabel="Sending…">Send Reset Link</SubmitButton>
      <Link href="/sign-in" className="dw-auth__link">
        Back to Sign In
      </Link>
    </form>
  );
}
