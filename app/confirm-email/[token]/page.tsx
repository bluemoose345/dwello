import type { Metadata } from "next";
import Link from "next/link";
import { AuthPanel } from "@/components/auth/AuthPanel";
import { ConfirmEmailForm } from "@/components/auth/ConfirmEmailForm";
import { lookupEmailChange, type EmailChangeState } from "@/modules/identity/email-change";

export const metadata: Metadata = { title: "Confirm Email" };
export const dynamic = "force-dynamic";

const CLOSED: Record<Exclude<EmailChangeState, "open">, string> = {
  confirmed: "Email Changed",
  expired: "Link Expired",
  cancelled: "Invalid Link",
};

/** Where an email change link lands. Opening it changes nothing; the button does. */
export default async function ConfirmEmailPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const change = await lookupEmailChange(token);
  if (!change) return <AuthPanel title="Invalid Link" titleId="confirm-email-title" />;

  if (change.state !== "open") {
    return (
      <AuthPanel title={CLOSED[change.state]} titleId="confirm-email-title">
        {change.state === "confirmed" ? (
          <Link href="/workspaces" className="dw-button dw-auth__submit">
            Continue
          </Link>
        ) : null}
      </AuthPanel>
    );
  }

  return (
    <AuthPanel title="Confirm Email" titleId="confirm-email-title">
      <div className="dw-stack">
        <dl className="dw-details">
          <div>
            <dt>New Email</dt>
            <dd>{change.newEmail}</dd>
          </div>
        </dl>
        <ConfirmEmailForm token={token} />
      </div>
    </AuthPanel>
  );
}
