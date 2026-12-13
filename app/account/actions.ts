"use server";

import { refresh } from "next/cache";
import { getCurrentUser } from "@/server/auth/current-user";
import { withScope } from "@/server/db/scope";
import { PhotoRejected, processProfilePhoto } from "@/server/storage/images";
import { setDisplayName, setProfilePhoto } from "@/modules/identity/profile-photo";
import { getAuthMode } from "@/server/auth/provider";
import { getSignedInIdentity } from "@/server/auth/signed-in-identity";
import { passwordMatches } from "@/server/auth/supabase";
import { getWorkspaceAccess, inWorkspace } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { cancelEmailChange, recordPasswordFailure, requestOwnEmailChange, tooManyPasswordFailures } from "@/modules/identity/email-change";
import { canSendEmailChangeLinks, deliverEmailChangeLink, type EmailChangeState } from "@/app/account/email-link";

/** Profile photo actions: a signed-in person changes or removes only their own photo. */

export interface ProfilePhotoState {
  error?: string;
  done?: number;
}

export async function saveProfilePhotoAction(_previous: ProfilePhotoState, formData: FormData): Promise<ProfilePhotoState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in again." };
  const upload = formData.get("photo");
  if (typeof upload !== "object" || upload === null || !("arrayBuffer" in upload) || upload.size === 0) return { error: "Choose a photo." };
  let photo: Buffer;
  try {
    photo = await processProfilePhoto(Buffer.from(await upload.arrayBuffer()));
  } catch (error) {
    if (error instanceof PhotoRejected) return { error: error.message };
    throw error;
  }
  await withScope({ userId: user.id }, (tx) => setProfilePhoto(tx, user.id, photo));
  refresh();
  return { done: Date.now() };
}

export async function removeProfilePhotoAction(): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await withScope({ userId: user.id }, (tx) => setProfilePhoto(tx, user.id, null));
  refresh();
}

export interface NameState {
  error?: string;
  saved?: number;
}

export async function saveDisplayNameAction(_previous: NameState, formData: FormData): Promise<NameState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in again." };
  const name = formData.get("displayName");
  const saved = typeof name === "string" && (await withScope({ userId: user.id }, (tx) => setDisplayName(tx, user.id, name)));
  if (!saved) return { error: "Enter a name." };
  refresh();
  return { saved: Date.now() };
}

function field(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, max) : "";
}

/**
 * The person's own new email address. Asks for their password again (a
 * signed-in session alone can't move the account), then emails a link to the
 * new address; the address changes when that link is used.
 */
export async function requestOwnEmailChangeAction(_previous: EmailChangeState, formData: FormData): Promise<EmailChangeState> {
  const { context } = await getWorkspaceAccess(field(formData, "orgSlug", 63).trim());
  if (!canSendEmailChangeLinks()) return { error: "Email isn't set up." };
  try {
    if (getAuthMode() === "supabase") {
      const identity = await getSignedInIdentity();
      if (!identity?.email || identity.account?.userId !== context.userId) return { error: "Sign in again." };
      if (await inWorkspace(context, (tx) => tooManyPasswordFailures(tx, context))) return { error: "Wait a few minutes, then try again." };
      const checked = await passwordMatches(identity.subject, identity.email, field(formData, "password", 1024));
      if (checked === "limited") return { error: "Too many attempts. Try again later." };
      if (checked !== "ok") {
        await inWorkspace(context, (tx) => recordPasswordFailure(tx, context));
        return { error: "Incorrect password." };
      }
    }
    const request = await inWorkspace(context, (tx) => requestOwnEmailChange(tx, context, field(formData, "newEmail", 320)));
    if (!request.ok) return { error: request.error.message };
    const state = await deliverEmailChangeLink(context, request);
    refresh();
    return state;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

/** Stops the person's own email change link from working. */
export async function cancelOwnEmailChangeAction(_previous: EmailChangeState, formData: FormData): Promise<EmailChangeState> {
  const { context } = await getWorkspaceAccess(field(formData, "orgSlug", 63).trim());
  try {
    const result = await inWorkspace(context, (tx) => cancelEmailChange(tx, context, field(formData, "changeId", 64)));
    if (!result.ok) return { error: result.error.message };
    refresh();
    return { done: Date.now() };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}
