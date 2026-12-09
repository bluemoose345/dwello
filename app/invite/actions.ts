"use server";

import { redirect } from "next/navigation";
import { endDevSession } from "@/server/auth/dev-provider";
import { getAuthMode } from "@/server/auth/provider";
import { passwordProblem } from "@/server/auth/password";
import { recordSignIn } from "@/server/auth/accounts";
import { getSignedInIdentity } from "@/server/auth/signed-in-identity";
import { getSupabaseAdmin } from "@/server/auth/supabase-admin";
import { createSupabaseServerClient, SUPABASE_PROVIDER_ID } from "@/server/auth/supabase";
import { PORTALS } from "@/server/authz/catalog";
import {
  InvitationError,
  invitationErrorMessage,
  inviterStillAuthorized,
  lookupInvitation,
  redeemInvitation,
  type InvitationDetails,
  type RedeemedInvitation,
} from "@/modules/identity/invitation-acceptance";
import { hashInvitationToken, invitationPath } from "@/modules/identity/invitation-tokens";

export interface AcceptInvitationState {
  error?: string;
  /** Show a "sign in instead" link: a login for this address already exists. */
  offerSignIn?: boolean;
  name?: string;
}

const NO_LONGER_VALID = "This invitation can no longer be used. Ask the person who invited you for a new link.";

async function openInvitation(token: unknown): Promise<{ tokenHash: string; invitation: InvitationDetails } | null> {
  const tokenHash = hashInvitationToken(token);
  if (!tokenHash) return null;
  const invitation = await lookupInvitation(tokenHash);
  if (!invitation || invitation.state !== "open") return null;
  return { tokenHash, invitation };
}

function portalPath(redeemed: RedeemedInvitation): string {
  return `/o/${redeemed.organizationSlug}/${PORTALS[redeemed.portal].path}`;
}

/** Someone already signed in with the invited address accepts with one click. */
export async function acceptAsSignedIn(_previous: AcceptInvitationState, formData: FormData): Promise<AcceptInvitationState> {
  const opened = await openInvitation(formData.get("token"));
  if (!opened) return { error: NO_LONGER_VALID };
  const { tokenHash, invitation } = opened;

  const identity = await getSignedInIdentity();
  if (!identity) return { error: "Your session has ended. Sign in again, then open the link once more." };
  if (identity.account && identity.account.status !== "active") {
    return { error: "Your access has been paused. Contact the person who invited you." };
  }
  if (!identity.email || identity.email !== invitation.email) {
    return { error: `This invitation is for ${invitation.email}. Sign in with that address to accept it.` };
  }
  if (!(await inviterStillAuthorized(invitation))) return { error: NO_LONGER_VALID };

  let redeemed: RedeemedInvitation;
  try {
    redeemed = await redeemInvitation(
      tokenHash,
      { provider: identity.provider, subject: identity.subject, email: identity.email },
      null,
    );
  } catch (error) {
    if (error instanceof InvitationError) return { error: invitationErrorMessage(error.code) };
    throw error;
  }
  await recordSignIn(identity.provider, identity.subject);
  redirect(portalPath(redeemed));
}

/**
 * A new person chooses their name and password. Dwello creates their Supabase
 * login (no email is sent), redeems the invitation for it in one database
 * transaction, then signs them in. If redemption is refused, the login just
 * created is removed again.
 */
export async function acceptWithPassword(_previous: AcceptInvitationState, formData: FormData): Promise<AcceptInvitationState> {
  const name = String(formData.get("name") ?? "").trim().slice(0, 200);
  if (getAuthMode() !== "supabase") return { error: "Accepting invitations isn't available here.", name };
  const admin = getSupabaseAdmin();
  if (!admin) {
    return { error: "Dwello isn't ready to create new logins yet. Let the person who invited you know.", name };
  }

  const opened = await openInvitation(formData.get("token"));
  if (!opened) return { error: NO_LONGER_VALID, name };
  const { tokenHash, invitation } = opened;
  if (invitation.accountExists) {
    return { error: `You already have a Dwello login for ${invitation.email}. Sign in to accept.`, offerSignIn: true, name };
  }

  if (!name) return { error: "Enter your name.", name };
  const password = String(formData.get("password") ?? "");
  const confirmation = String(formData.get("confirmPassword") ?? "");
  const problem = passwordProblem(password, invitation.email);
  if (problem) return { error: problem, name };
  if (password !== confirmation) return { error: "The two passwords don't match.", name };

  if (!(await inviterStillAuthorized(invitation))) return { error: NO_LONGER_VALID, name };

  const { data, error } = await admin.auth.admin.createUser({
    email: invitation.email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) {
    if (error?.code === "email_exists" || error?.code === "user_already_exists") {
      return {
        error: `A login for ${invitation.email} already exists. Sign in with it to accept, or use “Forgot your password?” on the sign-in page.`,
        offerSignIn: true,
        name,
      };
    }
    if (error?.code === "weak_password") return { error: "That password is too easy to guess. Try a longer one.", name };
    if (error?.status === 429) return { error: "Too many attempts. Wait a few minutes, then try again.", name };
    console.error(
      JSON.stringify({ level: "error", message: "invited account creation failed", code: error?.code, status: error?.status }),
    );
    return { error: "Your login couldn't be created. Try again in a moment.", name };
  }

  const authUserId = data.user.id;
  let redeemed: RedeemedInvitation;
  try {
    redeemed = await redeemInvitation(
      tokenHash,
      { provider: SUPABASE_PROVIDER_ID, subject: authUserId, email: invitation.email },
      name,
    );
  } catch (redeemError) {
    const { error: cleanupError } = await admin.auth.admin.deleteUser(authUserId);
    if (cleanupError) {
      console.error(
        JSON.stringify({ level: "error", message: "could not remove login after refused invitation", code: cleanupError.code }),
      );
    }
    if (redeemError instanceof InvitationError) return { error: invitationErrorMessage(redeemError.code), name };
    throw redeemError;
  }

  const supabase = await createSupabaseServerClient();
  const { error: signInError } = await supabase.auth.signInWithPassword({ email: invitation.email, password });
  if (signInError) redirect("/sign-in?notice=account-ready");
  await recordSignIn(SUPABASE_PROVIDER_ID, authUserId);
  redirect(portalPath(redeemed));
}

/** Signs out the current browser session and comes back to the same invitation. */
export async function signOutForInvitation(formData: FormData): Promise<void> {
  const token = formData.get("token");
  const mode = getAuthMode();
  if (mode === "dev") await endDevSession();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut({ scope: "local" });
  }
  redirect(hashInvitationToken(token) ? invitationPath(String(token)) : "/sign-in?notice=signed-out");
}
