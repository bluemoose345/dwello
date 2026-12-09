"use client";

import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="dw-auth">
      <div className="dw-auth__panel">
        <Card>
          <EmptyState
            title="Something Went Wrong"
            action={
              <button type="button" className="dw-button dw-button--secondary" onClick={reset}>
                Try Again
              </button>
            }
          />
        </Card>
      </div>
    </div>
  );
}
