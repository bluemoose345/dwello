import type { ReactNode } from "react";
import { Brand } from "@/components/shell/Brand";
import { Card } from "@/components/ui/Card";

/** Centered brand + card layout shared by sign-in, password and invitation screens. */
export function AuthPanel({ title, titleId, wide, children }: { title: string; titleId: string; wide?: boolean; children?: ReactNode }) {
  return (
    <div className="dw-auth">
      <div className={wide ? "dw-auth__panel dw-auth__panel--wide" : "dw-auth__panel"}>
        <Brand className="dw-brand dw-auth__brand" />
        <Card title={title} labelledBy={titleId}>
          {children}
        </Card>
      </div>
    </div>
  );
}
