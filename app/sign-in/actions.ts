"use server";

import { redirect } from "next/navigation";
import { endDevSession, startDevSession } from "@/server/auth/dev-provider";
import { DEV_SUBJECTS } from "@/server/auth/dev-users";
import { isDevAuthEnabled } from "@/server/auth/provider";

/** Local development only: sign in as a seeded demo user. */
export async function devSignIn(formData: FormData): Promise<void> {
  if (!isDevAuthEnabled()) throw new Error("Development sign-in is disabled.");
  const subject = String(formData.get("subject") ?? "");
  if (!DEV_SUBJECTS.has(subject)) throw new Error("Unknown demo user.");
  await startDevSession(subject);
  redirect("/workspaces");
}

export async function signOut(): Promise<void> {
  if (isDevAuthEnabled()) await endDevSession();
  redirect("/sign-in");
}
