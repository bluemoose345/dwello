"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { renewInvitationAction, revokeInvitationAction, type InvitationLinkState } from "@/app/o/[orgSlug]/manager/people/actions";
import { Alert } from "@/components/ui/Alert";
import { InvitationLinkNotice } from "@/components/people/InviteForm";

function SmallSubmit({
  children,
  pendingLabel,
  variant,
  label,
}: {
  children: string;
  pendingLabel: string;
  variant: "secondary" | "quiet";
  label: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={`dw-button dw-button--${variant} dw-button--small`}
      disabled={pending}
      aria-disabled={pending}
      aria-label={pending ? undefined : label}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}

/** "New link" and "Cancel" for one waiting invitation. A new link is shown once, right here. */
export function InvitationRowActions({ orgSlug, invitationId, email, canEmail }: { orgSlug: string; invitationId: string; email: string; canEmail: boolean }) {
  const [renewed, renewAction] = useActionState<InvitationLinkState, FormData>(renewInvitationAction, {});
  const [revoked, revokeAction] = useActionState<InvitationLinkState, FormData>(revokeInvitationAction, {});
  const error = renewed.error ?? revoked.error;
  return (
    <div className="dw-stack">
      <div className="dw-inline">
        <form action={renewAction}>
          <input type="hidden" name="orgSlug" value={orgSlug} />
          <input type="hidden" name="invitationId" value={invitationId} />
          <SmallSubmit variant="secondary" pendingLabel="Creating…" label={`New Link for ${email}`}>
            New Link
          </SmallSubmit>
        </form>
        <form action={revokeAction}>
          <input type="hidden" name="orgSlug" value={orgSlug} />
          <input type="hidden" name="invitationId" value={invitationId} />
          <SmallSubmit variant="quiet" pendingLabel="Cancelling…" label={`Cancel Invitation for ${email}`}>
            Cancel
          </SmallSubmit>
        </form>
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <InvitationLinkNotice state={renewed} orgSlug={orgSlug} canEmail={canEmail} />
    </div>
  );
}
