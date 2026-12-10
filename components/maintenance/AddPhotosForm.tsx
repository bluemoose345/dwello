"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { addRequestPhotosAction, type RequestActionState } from "@/app/o/[orgSlug]/request-actions";
import { Alert } from "@/components/ui/Alert";
import { PhotoPicker } from "@/components/ui/PhotoPicker";
import type { Portal } from "@/server/authz/catalog";

/** Add photos to an existing request. The picker starts empty again after a successful upload. */
export function AddPhotosForm({ orgSlug, portal, requestId }: { orgSlug: string; portal: Portal; requestId: string }) {
  const [state, formAction, pending] = useActionState<RequestActionState, FormData>(addRequestPhotosAction, {});
  const [count, setCount] = useState(0);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form className="dw-stack" onSubmit={onSubmit}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="portal" value={portal} />
      <input type="hidden" name="requestId" value={requestId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <PhotoPicker key={state.done ?? 0} id="add-photos" label={null} onCountChange={setCount} />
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
