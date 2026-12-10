"use server";

import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getWorkspaceAccess, inWorkspace } from "@/server/auth/workspace";
import { markAllNotificationsRead, notificationPath, openNotification } from "@/modules/notifications/service";

function text(formData: FormData, name: string, max: number): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Marks one of the caller's own notifications read and opens what it is about. */
export async function openNotificationAction(formData: FormData): Promise<void> {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await getWorkspaceAccess(slug);
  const target = await inWorkspace(context, (tx) => openNotification(tx, context, text(formData, "notificationId", 64)));
  if (!target) {
    refresh();
    return;
  }
  // The nav count lives in the shared layout, which a plain redirect would keep.
  revalidatePath(`/o/${context.organization.slug}`, "layout");
  redirect(notificationPath(context.organization.slug, target));
}

export async function markAllNotificationsReadAction(formData: FormData): Promise<void> {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await getWorkspaceAccess(slug);
  await inWorkspace(context, (tx) => markAllNotificationsRead(tx, context));
  refresh();
}
