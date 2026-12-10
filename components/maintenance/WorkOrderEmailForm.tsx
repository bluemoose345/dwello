"use client";

import { useActionState } from "react";
import Link from "next/link";
import { emailContractorAction, type WorkOrderEmailState } from "@/app/o/[orgSlug]/manager/work-orders/email-actions";
import { Alert } from "@/components/ui/Alert";
import { Field } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { TextAreaField } from "@/components/ui/TextAreaField";

export function WorkOrderEmailForm({
  orgSlug,
  workOrderId,
  to,
  subject,
  text,
  cancelHref,
}: {
  orgSlug: string;
  workOrderId: string;
  to: string;
  subject: string;
  text: string;
  cancelHref: string;
}) {
  const [state, action] = useActionState<WorkOrderEmailState, FormData>(emailContractorAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field id="email-to" label="To" value={to} readOnly />
      <Field id="email-subject" name="subject" label="Subject" maxLength={200} defaultValue={state.values?.subject ?? subject} required />
      <TextAreaField id="email-text" name="text" label="Message" rows={12} maxLength={10000} defaultValue={state.values?.text ?? text} required />
      <div className="dw-inline">
        <SubmitButton pendingLabel="Sending…">Send</SubmitButton>
        <Link href={cancelHref} className="dw-button dw-button--quiet">
          Cancel
        </Link>
      </div>
    </form>
  );
}
