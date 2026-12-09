"use client";

import Link from "next/link";
import { useActionState } from "react";
import { passwordSignIn, type SignInState } from "@/app/sign-in/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";

export function PasswordSignInForm({ next }: { next?: string }) {
  const [state, formAction] = useActionState<SignInState, FormData>(passwordSignIn, {});
  return (
    <form action={formAction} className="dw-stack" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field
        id="sign-in-email"
        name="email"
        type="email"
        label="Email Address"
        autoComplete="username"
        inputMode="email"
        required
        defaultValue={state.email}
      />
      <PasswordField
        id="sign-in-password"
        name="password"
        label="Password"
        autoComplete="current-password"
        required
      />
      <SubmitButton pendingLabel="Signing In…">Sign In</SubmitButton>
      <Link href="/forgot-password" className="dw-auth__link">
        Forgot Password?
      </Link>
    </form>
  );
}
