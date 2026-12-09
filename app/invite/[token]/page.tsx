import type { Metadata } from "next";
import Link from "next/link";
import { AuthPanel } from "@/components/auth/AuthPanel";
import { AcceptSignedInForm, NewAccountForm } from "@/components/auth/AcceptInvitationForms";
import { Alert } from "@/components/ui/Alert";
import { getAuthMode } from "@/server/auth/provider";
import { PASSWORD_MIN_LENGTH } from "@/server/auth/password";
import { getSignedInIdentity } from "@/server/auth/signed-in-identity";
import { canCreateInvitedAccounts } from "@/server/auth/supabase-admin";
import { lookupInvitation, type InvitationDetails, type InvitationState } from "@/modules/identity/invitation-acceptance";
import { hashInvitationToken, invitationPath } from "@/modules/identity/invitation-tokens";
import { signOutForInvitation } from "@/app/invite/actions";

export const metadata: Metadata = { title: "Invitation" };
export const dynamic = "force-dynamic";

const CLOSED: Record<Exclude<InvitationState, "open">, string> = {
  expired: "Invitation Expired",
  revoked: "Invitation Cancelled",
  redeemed: "Invitation Already Used",
  unavailable: "Invitation Unavailable",
};

function Summary({ invitation }: { invitation: InvitationDetails }) {
  const expires = new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: invitation.organizationTimezone,
  }).format(invitation.expiresAt);
  return (
    <dl className="dw-details">
      <div>
        <dt>Workspace</dt>
        <dd>{invitation.organizationName}</dd>
      </div>
      <div>
        <dt>Email Address</dt>
        <dd>{invitation.email}</dd>
      </div>
      <div>
        <dt>Role</dt>
        <dd>{invitation.roleName}</dd>
      </div>
      {invitation.scopeLabel ? (
        <div>
          <dt>Property</dt>
          <dd>{invitation.scopeLabel}</dd>
        </div>
      ) : null}
      {invitation.inviterName ? (
        <div>
          <dt>Invited By</dt>
          <dd>{invitation.inviterName}</dd>
        </div>
      ) : null}
      <div>
        <dt>Expires</dt>
        <dd>{expires}</dd>
      </div>
    </dl>
  );
}

export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const tokenHash = hashInvitationToken(token);
  const invitation = tokenHash ? await lookupInvitation(tokenHash) : null;

  if (!invitation) {
    return <AuthPanel title="Invalid Link" titleId="invite-title" />;
  }

  if (invitation.state !== "open") {
    return (
      <AuthPanel title={CLOSED[invitation.state]} titleId="invite-title">
        {invitation.state === "redeemed" ? (
          <Link href="/sign-in" className="dw-button dw-auth__submit">
            Sign In
          </Link>
        ) : null}
      </AuthPanel>
    );
  }

  const path = invitationPath(token);
  const signInHref = `/sign-in?next=${encodeURIComponent(path)}`;
  const identity = getAuthMode() === "unconfigured" ? null : await getSignedInIdentity();

  let body;
  if (identity && identity.email === invitation.email) {
    body = <AcceptSignedInForm token={token} />;
  } else if (identity) {
    body = (
      <>
        <Alert tone="warning">{`Signed in as ${identity.email ?? "another account"}.`}</Alert>
        <form action={signOutForInvitation}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" className="dw-button dw-button--secondary dw-auth__submit">
            Sign Out
          </button>
        </form>
      </>
    );
  } else if (invitation.accountExists) {
    body = (
      <Link href={signInHref} className="dw-button dw-auth__submit">
        Sign In to Accept
      </Link>
    );
  } else if (canCreateInvitedAccounts()) {
    body = (
      <NewAccountForm
        token={token}
        email={invitation.email}
        suggestedName={invitation.displayName ?? ""}
        minLength={PASSWORD_MIN_LENGTH}
        signInHref={signInHref}
      />
    );
  } else {
    body = <Alert tone="warning">New logins aren’t available yet.</Alert>;
  }

  return (
    <AuthPanel title="Invitation" titleId="invite-title">
      <div className="dw-stack">
        <Summary invitation={invitation} />
        {body}
      </div>
    </AuthPanel>
  );
}
