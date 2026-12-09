"use client";

import Link from "next/link";
import { useActionState } from "react";
import { acceptAsSignedIn, acceptWithPassword, type AcceptInvitationState } from "@/app/invite/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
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
              <Link href={signInHref}>Sign in</Link>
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
        label="Your name"
        autoComplete="name"
        required
        maxLength={200}
        defaultValue={state.name ?? suggestedName}
      />
      <Field
        id="invite-password"
        name="password"
        type="password"
        label="Choose a password"
        autoComplete="new-password"
        minLength={minLength}
        required
        hint={`At least ${minLength} characters. A few unrelated words work well, and password managers are welcome.`}
      />
      <Field id="invite-confirm" name="confirmPassword" type="password" label="Confirm password" autoComplete="new-password" required />
      <SubmitButton pendingLabel="Setting up your login…">Accept and create login</SubmitButton>
      <Link className="dw-auth__link" href={signInHref}>
        Already have a Dwello login? Sign in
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
      <SubmitButton pendingLabel="Accepting…">Accept invitation</SubmitButton>
    </form>
  );
}
