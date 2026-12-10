"use server";

import { refresh } from "next/cache";
import { getCurrentUser } from "@/server/auth/current-user";
import { withScope } from "@/server/db/scope";
import { PhotoRejected, processProfilePhoto } from "@/server/storage/images";
import { setDisplayName, setProfilePhoto } from "@/modules/identity/profile-photo";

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
