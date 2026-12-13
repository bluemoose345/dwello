"use server";

import { refresh } from "next/cache";
import { getCurrentUser } from "@/server/auth/current-user";
import { getWorkspaceAccess } from "@/server/auth/workspace";
import { sendTestEmail } from "@/modules/email/outgoing";
import { setEmailDigest } from "@/modules/google/digest";
import { disconnectGoogle, googleDeps, syncCalendar } from "@/modules/google/service";

/** Google actions act only on the signed-in person's own connection. */

export async function syncGoogleCalendarAction(): Promise<void> {
  const user = await getCurrentUser();
  const deps = googleDeps();
  if (!user || !deps) return;
  try {
    await syncCalendar(user.id, deps);
  } catch (error) {
    console.error("google: sync now failed", { error: error instanceof Error ? error.message : "unknown" });
  }
  refresh();
}

export async function disconnectGoogleAction(): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await disconnectGoogle(user.id, googleDeps());
  refresh();
}

export async function setDailyEmailAction(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await setEmailDigest(user.id, formData.get("enabled") === "on");
  refresh();
}

export interface TestEmailState {
  sent?: number;
  error?: string;
}

/** Emails the signed-in person at their own sign-in address only, from a workspace they belong to. */
export async function sendTestEmailAction(_previous: TestEmailState, formData: FormData): Promise<TestEmailState> {
  const slug = formData.get("orgSlug");
  if (typeof slug !== "string" || !slug || slug.length > 63) return { error: "Email not sent. Try again." };
  const { context } = await getWorkspaceAccess(slug);
  const outcome = await sendTestEmail(context.userId, context.organization.id);
  return outcome.ok ? { sent: Date.now() } : { error: outcome.error };
}
