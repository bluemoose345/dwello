"use client";

import { startTransition, useActionState, useState, type FormEvent, type ReactNode } from "react";
import { Alert } from "@/components/ui/Alert";
import { PhotoPicker } from "@/components/ui/PhotoPicker";

type UploadState = { error?: string; done?: number };

/**
 * Photo upload for any record: the picker, any extra fields (children) and an
 * Upload button once photos are chosen. Submitted by hand so the extra fields
 * keep their values; the picker starts empty again after each upload.
 */
export function PhotoUploadForm({
  id,
  action,
  fields,
  children,
}: {
  id: string;
  action: (state: UploadState, data: FormData) => Promise<UploadState>;
  fields: Record<string, string>;
  children?: ReactNode;
}) {
  const [state, formAction, pending] = useActionState<UploadState, FormData>(action, {});
  const [count, setCount] = useState(0);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="dw-stack" onSubmit={onSubmit}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {children}
      <PhotoPicker key={state.done ?? 0} id={id} label={null} onCountChange={setCount} />
      {count > 0 ? (
        <div className="dw-inline">
          <button type="submit" className="dw-button" disabled={pending} aria-disabled={pending}>
            {pending ? "Uploading…" : "Upload"}
          </button>
        </div>
      ) : null}
    </form>
  );
}
