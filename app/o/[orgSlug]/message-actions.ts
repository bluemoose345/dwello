"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { PORTALS, type Portal } from "@/server/authz/catalog";
import { AppError, notFoundError } from "@/server/http/errors";
import { sendMessage, setConversationFlag, startConversation } from "@/modules/messaging/service";

/**
 * Message actions for every portal. requirePortal checks the user may open
 * the portal named in the form; the service checks the conversation's
 * participants again for that portal.
 */

export interface MessageActionState {
  error?: string;
  values?: Record<string, string>;
  /** Set on success so the reply box starts empty again. */
  done?: number;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function portalContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const portal = text(formData, "portal", 20);
  if (!Object.hasOwn(PORTALS, portal)) throw notFoundError();
  const { context } = await requirePortal(slug, portal as Portal);
  return { slug, portal: portal as Portal, context };
}

function failure(error: unknown, values?: Record<string, string>): MessageActionState {
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function startConversationAction(_previous: MessageActionState, formData: FormData): Promise<MessageActionState> {
  const values = {
    kind: text(formData, "kind", 20),
    location: text(formData, "location", 80),
    subject: text(formData, "subject", 120),
    body: typeof formData.get("body") === "string" ? String(formData.get("body")).slice(0, 4001) : "",
  };
  let destination: string;
  try {
    const { slug, portal, context } = await portalContext(formData);
    const workOrderId = text(formData, "workOrderId", 64);
    const { id } = await inWorkspace(context, (tx) =>
      startConversation(tx, context, portal, {
        kind: values.kind || undefined,
        location: values.location || undefined,
        workOrderId: workOrderId || undefined,
        subject: values.subject,
        body: values.body,
      }),
    );
    destination = `${portalBase(slug, portal)}/messages/${id}`;
  } catch (error) {
    return failure(error, values);
  }
  redirect(destination);
}

export async function sendMessageAction(_previous: MessageActionState, formData: FormData): Promise<MessageActionState> {
  const body = typeof formData.get("body") === "string" ? String(formData.get("body")).slice(0, 4001) : "";
  try {
    const { portal, context } = await portalContext(formData);
    await inWorkspace(context, (tx) => sendMessage(tx, context, portal, { conversationId: text(formData, "conversationId", 64), body }));
  } catch (error) {
    return failure(error, { body });
  }
  refresh();
  return { done: Date.now() };
}

/** Stars or archives a conversation for the caller. Archiving returns to the inbox. */
export async function setConversationFlagAction(formData: FormData): Promise<void> {
  const { slug, portal, context } = await portalContext(formData);
  const flag = text(formData, "flag", 20) === "archived" ? "archived" : "starred";
  const on = text(formData, "on", 5) === "true";
  await inWorkspace(context, (tx) => setConversationFlag(tx, context, portal, { conversationId: text(formData, "conversationId", 64), flag, on }));
  if (flag === "archived" && on) redirect(`${portalBase(slug, portal)}/messages`);
  refresh();
}
