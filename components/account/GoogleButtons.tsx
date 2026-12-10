"use client";

import { useFormStatus } from "react-dom";
import { disconnectGoogleAction, syncGoogleCalendarAction } from "@/app/account/google-actions";

function PendingButton({ children, pendingLabel, variant }: { children: string; pendingLabel: string; variant: "secondary" | "quiet" }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={`dw-button dw-button--${variant} dw-button--small`} disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

export function SyncNowButton() {
  return (
    <form action={syncGoogleCalendarAction}>
      <PendingButton variant="secondary" pendingLabel="Syncing…">
        Sync Now
      </PendingButton>
    </form>
  );
}

export function DisconnectGoogleButton() {
  return (
    <form action={disconnectGoogleAction}>
      <PendingButton variant="quiet" pendingLabel="Disconnecting…">
        Disconnect
      </PendingButton>
    </form>
  );
}
