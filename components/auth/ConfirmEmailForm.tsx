"use client";

import { useActionState } from "react";
import { confirmEmailAction, type ConfirmEmailState } from "@/app/confirm-email/actions";
import { Alert } from "@/components/ui/Alert";
import { SubmitButton } from "@/components/ui/SubmitButton";

export function ConfirmEmailForm({ token }: { token: string }) {
  const [state, action] = useActionState<ConfirmEmailState, FormData>(confirmEmailAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="token" value={token} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <SubmitButton pendingLabel="Confirming…">Confirm Email</SubmitButton>
    </form>
  );
}
