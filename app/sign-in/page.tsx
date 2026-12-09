import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LogIn } from "lucide-react";
import { Brand } from "@/components/shell/Brand";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { getCurrentUser } from "@/server/auth/current-user";
import { DEV_USERS } from "@/server/auth/dev-users";
import { getAuthMode } from "@/server/auth/provider";
import { devSignIn } from "@/app/sign-in/actions";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function SignInPage() {
  const mode = getAuthMode();
  if (mode !== "unconfigured" && (await getCurrentUser())) redirect("/workspaces");

  return (
    <div className="dw-auth">
      <div className="dw-auth__panel">
        <Brand className="dw-brand dw-auth__brand" />
        <Card title="Sign in to Dwello" labelledBy="sign-in-title">
          {mode === "dev" ? (
            <div className="dw-stack">
              <Alert tone="warning" title="Local development sign-in.">
                These are fictional demo accounts. This option is compiled out of production builds.
              </Alert>
              {DEV_USERS.map((user) => (
                <form key={user.subject} action={devSignIn} className="dw-between">
                  <input type="hidden" name="subject" value={user.subject} />
                  <span>
                    <span className="dw-table__primary">{user.name}</span>
                    <span className="dw-table__secondary">{user.description}</span>
                  </span>
                  <button type="submit" className="dw-button dw-button--secondary dw-button--small">
                    <LogIn size={14} aria-hidden="true" />
                    Continue as {user.name.split(" ")[0]}
                  </button>
                </form>
              ))}
            </div>
          ) : (
            <div className="dw-stack">
              <p className="dw-mt-0 dw-mb-0">
                Dwello is invite-only. Sign-in with Supabase Auth is being connected; once it is live you will
                receive an invitation email with a link to set up your account.
              </p>
              <Alert tone="info">If you were expecting access, contact your property manager.</Alert>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
