"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** Primary submit button that disables itself while its form is sending. */
export function SubmitButton({ children, pendingLabel }: { children: ReactNode; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="dw-button dw-auth__submit" disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}
