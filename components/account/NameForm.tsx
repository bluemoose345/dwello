"use client";

import { useActionState } from "react";
import { saveDisplayNameAction, type NameState } from "@/app/account/actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { MAX_DISPLAY_NAME } from "@/modules/identity/profile-limits";

/** The person's own name, as the app and their emails show it. */
export function NameForm({ name }: { name: string }) {
  const [state, action] = useActionState<NameState, FormData>(saveDisplayNameAction, {});
  return (
    <form action={action} className="dw-stack">
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {state.saved ? <Alert tone="success">Saved.</Alert> : null}
      <Field id="account-name" name="displayName" label="Name" defaultValue={name} required maxLength={MAX_DISPLAY_NAME} autoComplete="name" />
      <span>
        <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
      </span>
    </form>
  );
}
