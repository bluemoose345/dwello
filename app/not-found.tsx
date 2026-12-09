import Link from "next/link";
import { Brand } from "@/components/shell/Brand";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";

export default function NotFound() {
  return (
    <div className="dw-auth">
      <div className="dw-auth__panel">
        <Brand className="dw-brand dw-auth__brand" />
        <Card>
          <EmptyState
            title="Page not found"
            action={
              <Link href="/workspaces" className="dw-button dw-button--secondary">
                Back to your workspaces
              </Link>
            }
          >
            The page does not exist, or your account does not have access to it.
          </EmptyState>
        </Card>
      </div>
    </div>
  );
}
