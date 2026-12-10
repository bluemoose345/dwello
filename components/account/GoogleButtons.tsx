"use client";

import { useFormStatus } from "react-dom";
import { disconnectGoogleAction, setDailyEmailAction, syncGoogleCalendarAction } from "@/app/account/google-actions";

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

export function DailyEmailButton({ enabled }: { enabled: boolean }) {
  return (
    <form action={setDailyEmailAction}>
      <input type="hidden" name="enabled" value={enabled ? "off" : "on"} />
      <PendingButton variant={enabled ? "quiet" : "secondary"} pendingLabel="Saving…">
        {enabled ? "Turn Off" : "Turn On"}
      </PendingButton>
    </form>
  );
}
