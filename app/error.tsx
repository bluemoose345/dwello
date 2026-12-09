"use client";

import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="dw-auth">
      <div className="dw-auth__panel">
        <Card>
          <EmptyState
            title="Something went wrong"
            action={
              <button type="button" className="dw-button dw-button--secondary" onClick={reset}>
                Try again
              </button>
            }
          >
            Please try again. If it keeps happening, share this reference with support: {error.digest ?? "n/a"}
          </EmptyState>
        </Card>
      </div>
    </div>
  );
}
