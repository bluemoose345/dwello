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

export const metadata: Metadata = { title: "Sign In" };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, { tone: "info" | "success" | "danger"; text: string }> = {
  "link-invalid": { tone: "danger", text: "That link is invalid or has expired." },
  "signed-out": { tone: "info", text: "Signed out." },
  "account-ready": { tone: "success", text: "Login created. Sign in." },
};

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const mode = getAuthMode();
  const next = typeof params.next === "string" ? safeNextPath(params.next) : undefined;
  if (mode !== "unconfigured" && (await getCurrentUser())) redirect(next ?? "/workspaces");
  const notice = typeof params.notice === "string" ? NOTICES[params.notice] : undefined;

  return (
    <AuthPanel title="Sign In" titleId="sign-in-title">
      <div className="dw-stack">
        {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
        {mode === "supabase" ? <PasswordSignInForm next={next} /> : null}
        {mode === "dev" ? (
          <div className="dw-stack">
            {DEV_USERS.map((user) => (
              <form key={user.subject} action={devSignIn} className="dw-between">
                <input type="hidden" name="subject" value={user.subject} />
                <span className="dw-table__primary">{user.name}</span>
                <button type="submit" className="dw-button dw-button--secondary dw-button--small">
                  <LogIn size={14} aria-hidden="true" />
                  Sign In
                </button>
              </form>
            ))}
          </div>
        ) : null}
        {mode === "unconfigured" ? (
          <Alert tone="info">Sign-in isn’t available yet.</Alert>
        ) : null}
      </div>
    </AuthPanel>
  );
}
