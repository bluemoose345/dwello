"use client";

import Link from "next/link";
import { useActionState } from "react";
import { acceptAsSignedIn, acceptWithPassword, type AcceptInvitationState } from "@/app/invite/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { SubmitButton } from "@/components/ui/SubmitButton";

/** New person: their name and a password. The email address is fixed by the invitation. */
export function NewAccountForm({
  token,
  email,
  suggestedName,
  minLength,
  signInHref,
}: {
  token: string;
  email: string;
  suggestedName: string;
  minLength: number;
  signInHref: string;
}) {
  const [state, formAction] = useActionState<AcceptInvitationState, FormData>(acceptWithPassword, {});
  return (
    <form action={formAction} className="dw-stack" noValidate>
      {state.error ? (
        <Alert tone="danger">
          {state.error}
          {state.offerSignIn ? (
            <>
              {" "}
              <Link href={signInHref}>Sign In</Link>
            </>
          ) : null}
        </Alert>
      ) : null}
      <input type="hidden" name="token" value={token} />
      {/* Lets password managers save the new password under the right address. */}
      <input type="hidden" name="username" autoComplete="username" value={email} readOnly />
      <Field
        id="invite-name"
        name="name"
        label="Name"
        autoComplete="name"
        required
        maxLength={200}
        defaultValue={state.name ?? suggestedName}
      />
      <PasswordField
        id="invite-password"
        name="password"
        label="Password"
        autoComplete="new-password"
        minLength={minLength}
        required
      />
      <PasswordField id="invite-confirm" name="confirmPassword" label="Confirm Password" autoComplete="new-password" required />
      <SubmitButton pendingLabel="Creating…">Create Login</SubmitButton>
      <Link className="dw-auth__link" href={signInHref}>
        Sign In Instead
      </Link>
    </form>
  );
}

/** Someone already signed in with the invited address. */
export function AcceptSignedInForm({ token }: { token: string }) {
  const [state, formAction] = useActionState<AcceptInvitationState, FormData>(acceptAsSignedIn, {});
  return (
    <form action={formAction} className="dw-stack">
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <input type="hidden" name="token" value={token} />
      <SubmitButton pendingLabel="Accepting…">Accept Invitation</SubmitButton>
    </form>
  );
}
