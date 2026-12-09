import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LogIn } from "lucide-react";
import { AuthPanel } from "@/components/auth/AuthPanel";
import { PasswordSignInForm } from "@/components/auth/PasswordSignInForm";
import { Alert } from "@/components/ui/Alert";
import { getCurrentUser } from "@/server/auth/current-user";
import { DEV_USERS } from "@/server/auth/dev-users";
import { getAuthMode } from "@/server/auth/provider";
import { safeNextPath } from "@/server/auth/redirects";
import { devSignIn } from "@/app/sign-in/actions";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, { tone: "info" | "success" | "danger"; text: string }> = {
  "link-invalid": { tone: "danger", text: "That link is invalid or has expired. Use “Forgot your password?” below to get a new one." },
  "signed-out": { tone: "info", text: "You've been signed out." },
  "account-ready": { tone: "success", text: "Your login is ready. Sign in with your email address and new password." },
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const mode = getAuthMode();
  const next = typeof params.next === "string" ? safeNextPath(params.next) : undefined;
  if (mode !== "unconfigured" && (await getCurrentUser())) redirect(next ?? "/workspaces");
  const notice = typeof params.notice === "string" ? NOTICES[params.notice] : undefined;

  return (
    <AuthPanel title="Sign in to Dwello" titleId="sign-in-title">
      <div className="dw-stack">
        {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
        {mode === "supabase" ? <PasswordSignInForm next={next} /> : null}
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
        ) : null}
        {mode === "unconfigured" ? (
          <div className="dw-stack">
            <p className="dw-mt-0 dw-mb-0">
              Dwello is invite-only. Sign-in is being set up; once it is live you will receive an invitation with a link to
              set up your account.
            </p>
            <Alert tone="info">If you were expecting access, contact your property manager.</Alert>
          </div>
        ) : null}
      </div>
    </AuthPanel>
  );
}
