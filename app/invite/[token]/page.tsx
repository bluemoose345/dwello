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

export const metadata: Metadata = { title: "Accept your invitation" };
export const dynamic = "force-dynamic";

const CLOSED: Record<Exclude<InvitationState, "open">, { title: string; text: string }> = {
  expired: {
    title: "This invitation has expired",
    text: "Invitation links work for 7 days. Ask the person who invited you to create a new link.",
  },
  revoked: {
    title: "This invitation was cancelled",
    text: "Ask the person who invited you if you should still have access.",
  },
  redeemed: {
    title: "This invitation has already been used",
    text: "If you accepted it, sign in with the email address it was sent to.",
  },
  unavailable: {
    title: "This invitation can't be used",
    text: "The workspace isn't available right now. Contact the person who invited you.",
  },
};

function Summary({ invitation }: { invitation: InvitationDetails }) {
  const expires = new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: invitation.organizationTimezone,
  }).format(invitation.expiresAt);
  return (
    <div className="dw-stack">
      <p className="dw-mt-0 dw-mb-0">
        {invitation.inviterName ?? "Someone"} invited you to <strong>{invitation.organizationName}</strong> on Dwello.
      </p>
      <dl className="dw-details">
        <div>
          <dt>Email address</dt>
          <dd>{invitation.email}</dd>
        </div>
        <div>
          <dt>Access</dt>
          <dd>{invitation.roleName}</dd>
        </div>
        <div>
          <dt>For</dt>
          <dd>{invitation.partyName ? `${invitation.scopeLabel} (${invitation.partyName})` : invitation.scopeLabel}</dd>
        </div>
        <div>
          <dt>Link expires</dt>
          <dd>{expires}</dd>
        </div>
      </dl>
    </div>
  );
}

export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const tokenHash = hashInvitationToken(token);
  const invitation = tokenHash ? await lookupInvitation(tokenHash) : null;

  if (!invitation) {
    return (
      <AuthPanel title="This link isn't valid" titleId="invite-title">
        <p className="dw-mt-0 dw-mb-0">
          Check that you copied the whole link. If it was replaced by a newer link, use that one, or ask the person who
          invited you to send a new one.
        </p>
      </AuthPanel>
    );
  }

  if (invitation.state !== "open") {
    const closed = CLOSED[invitation.state];
    return (
      <AuthPanel title={closed.title} titleId="invite-title">
        <div className="dw-stack">
          <p className="dw-mt-0 dw-mb-0">{closed.text}</p>
          {invitation.state === "redeemed" ? (
            <Link href="/sign-in" className="dw-button dw-auth__submit">
              Go to sign in
            </Link>
          ) : null}
        </div>
      </AuthPanel>
    );
  }

  const path = invitationPath(token);
  const signInHref = `/sign-in?next=${encodeURIComponent(path)}`;
  const identity = getAuthMode() === "unconfigured" ? null : await getSignedInIdentity();

  let body;
  if (identity && identity.email === invitation.email) {
    body = (
      <>
        <p className="dw-mt-0 dw-mb-0">You’re signed in as {invitation.email}.</p>
        <AcceptSignedInForm token={token} />
      </>
    );
  } else if (identity) {
    body = (
      <>
        <Alert tone="warning">
          You’re signed in as {identity.email ?? "a different account"}, but this invitation is for {invitation.email}.
          Sign out, then accept it with the invited address.
        </Alert>
        <form action={signOutForInvitation}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" className="dw-button dw-button--secondary dw-auth__submit">
            Sign out and continue
          </button>
        </form>
      </>
    );
  } else if (invitation.accountExists) {
    body = (
      <>
        <p className="dw-mt-0 dw-mb-0">You already have a Dwello login for this address. Sign in to accept.</p>
        <Link href={signInHref} className="dw-button dw-auth__submit">
          Sign in to accept
        </Link>
      </>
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
    body = (
      <Alert tone="warning">
        Dwello isn’t ready to create new logins yet. Let the person who invited you know, then open this link again.
      </Alert>
    );
  }

  return (
    <AuthPanel title={`Join ${invitation.organizationName}`} titleId="invite-title">
      <div className="dw-stack">
        <Summary invitation={invitation} />
        {body}
      </div>
    </AuthPanel>
  );
}
