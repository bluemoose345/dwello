"use server";

import { refresh } from "next/cache";
import { appOrigin } from "@/server/auth/redirects";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { createInvitation, invitationEmail, recordInvitationEmailed, renewInvitationLink, revokeInvitation, type InvitationResult } from "@/modules/identity/invitations";
import { sendEmail } from "@/modules/email/outgoing";
import { publicAppUrl } from "@/modules/google/service";
import { invitationPath } from "@/modules/identity/invitation-tokens";
import { addMemberAccess, removeMemberAccess, setMemberStatus, type MemberChangeResult } from "@/modules/identity/members";
import { saveMemberDetails } from "@/modules/identity/member-profile";
import { cancelEmailChange, requestMemberEmailChange } from "@/modules/identity/email-change";
import { canSendEmailChangeLinks, deliverEmailChangeLink, type EmailChangeState } from "@/app/account/email-link";

export interface InviteFormValues {
  email: string;
  displayName: string;
  phone: string;
  roleKey: string;
  scope: string;
  propertyId: string;
  partyId: string;
  contactId: string;
}

export interface InvitationLinkState {
  error?: string;
  /** The link, shown once. It is not stored anywhere Dwello can show it again. */
  link?: string;
  /** The link's token, so the person can email the link they were just shown. */
  token?: string;
  email?: string;
  expiresOn?: string;
  invitationId?: string;
  values?: InviteFormValues;
}

function text(formData: FormData, name: string, max = 400): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function managerContext(formData: FormData) {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
  return context;
}

async function linkState(result: InvitationResult, timezone: string): Promise<InvitationLinkState> {
  if (!result.ok) return { error: result.error.message };
  return {
    link: `${await appOrigin()}${invitationPath(result.token)}`,
    token: result.token,
    email: result.email,
    invitationId: result.invitationId,
    expiresOn: new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: timezone }).format(result.expiresAt),
  };
}

export async function createInvitationAction(_previous: InvitationLinkState, formData: FormData): Promise<InvitationLinkState> {
  const context = await managerContext(formData);
  const values: InviteFormValues = {
    email: text(formData, "email", 320),
    displayName: text(formData, "displayName", 200),
    phone: text(formData, "phone", 40),
    roleKey: text(formData, "roleKey", 64),
    scope: text(formData, "scope", 20),
    propertyId: text(formData, "propertyId", 64),
    partyId: text(formData, "partyId", 64),
    contactId: text(formData, "contactId", 64),
  };
  try {
    const result = await inWorkspace(context, (tx) =>
      createInvitation(tx, context, {
        email: values.email,
        displayName: values.displayName || undefined,
        phone: values.phone || undefined,
        roleKey: values.roleKey,
        scope: values.scope,
        propertyId: values.scope === "property" ? values.propertyId || undefined : undefined,
        partyId: values.partyId || undefined,
        contactId: values.contactId || undefined,
      }),
    );
    const state = await linkState(result, context.organization.timezone);
    if (state.error) return { ...state, values };
    refresh();
    return state;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values };
    throw error;
  }
}

export async function renewInvitationAction(_previous: InvitationLinkState, formData: FormData): Promise<InvitationLinkState> {
  const context = await managerContext(formData);
  try {
    const result = await inWorkspace(context, (tx) => renewInvitationLink(tx, context, text(formData, "invitationId", 64)));
    const state = await linkState(result, context.organization.timezone);
    if (!state.error) refresh();
    return state;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export async function revokeInvitationAction(_previous: InvitationLinkState, formData: FormData): Promise<InvitationLinkState> {
  const context = await managerContext(formData);
  try {
    const result = await inWorkspace(context, (tx) => revokeInvitation(tx, context, text(formData, "invitationId", 64)));
    if (!result.ok) return { error: result.error.message };
    refresh();
    return {};
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export interface InvitationEmailState {
  error?: string;
  sent?: boolean;
}

/** Emails a just-shown invitation link from the person's own Gmail, to the invited address only. */
export async function emailInvitationAction(_previous: InvitationEmailState, formData: FormData): Promise<InvitationEmailState> {
  const context = await managerContext(formData);
  const invitationId = text(formData, "invitationId", 64);
  try {
    const origin = publicAppUrl() ?? (await appOrigin());
    const built = await inWorkspace(context, (tx) => invitationEmail(tx, context, { invitationId, token: text(formData, "token", 64), origin }));
    if (!built.ok) return { error: built.error.message };
    const sent = await sendEmail(context.userId, built.email);
    if (!sent.ok) return { error: sent.error };
    await inWorkspace(context, (tx) => recordInvitationEmailed(tx, context, invitationId));
    return { sent: true };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export interface MemberChangeState {
  error?: string;
  /** Bumped on success so the form can clear. */
  done?: number;
}

async function memberChange(formData: FormData, change: (context: Awaited<ReturnType<typeof managerContext>>, membershipId: string) => Promise<MemberChangeResult>): Promise<MemberChangeState> {
  const context = await managerContext(formData);
  try {
    const result = await change(context, text(formData, "membershipId", 64));
    if (!result.ok) return { error: result.error.message };
    refresh();
    return { done: Date.now() };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export async function addMemberAccessAction(_previous: MemberChangeState, formData: FormData): Promise<MemberChangeState> {
  return memberChange(formData, (context, membershipId) => {
    const where = text(formData, "where", 64);
    return inWorkspace(context, (tx) =>
      addMemberAccess(tx, context, { membershipId, roleKey: text(formData, "roleKey", 64), propertyId: where && where !== "organization" ? where : null }),
    );
  });
}

export async function removeMemberAccessAction(_previous: MemberChangeState, formData: FormData): Promise<MemberChangeState> {
  return memberChange(formData, (context, membershipId) =>
    inWorkspace(context, (tx) => removeMemberAccess(tx, context, { membershipId, assignmentId: text(formData, "assignmentId", 64) })),
  );
}

export async function setMemberStatusAction(_previous: MemberChangeState, formData: FormData): Promise<MemberChangeState> {
  const status = text(formData, "status", 20) === "suspended" ? "suspended" : "active";
  return memberChange(formData, (context, membershipId) => inWorkspace(context, (tx) => setMemberStatus(tx, context, { membershipId, status })));
}

/** Name (when the form has it) and phone. */
export async function saveMemberDetailsAction(_previous: MemberChangeState, formData: FormData): Promise<MemberChangeState> {
  const displayName = formData.has("displayName") ? text(formData, "displayName", 200) : undefined;
  return memberChange(formData, (context, membershipId) =>
    inWorkspace(context, (tx) => saveMemberDetails(tx, context, { membershipId, phone: text(formData, "phone", 40), displayName })),
  );
}

/** Emails a link to the member's new address; their address changes when they use it. */
export async function changeMemberEmailAction(_previous: EmailChangeState, formData: FormData): Promise<EmailChangeState> {
  const context = await managerContext(formData);
  if (!canSendEmailChangeLinks()) return { error: "Email isn't set up." };
  try {
    const request = await inWorkspace(context, (tx) =>
      requestMemberEmailChange(tx, context, { membershipId: text(formData, "membershipId", 64), newEmail: text(formData, "newEmail", 320) }),
    );
    if (!request.ok) return { error: request.error.message };
    const state = await deliverEmailChangeLink(context, request);
    refresh();
    return state;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}

export async function cancelMemberEmailChangeAction(_previous: EmailChangeState, formData: FormData): Promise<EmailChangeState> {
  const context = await managerContext(formData);
  try {
    const result = await inWorkspace(context, (tx) => cancelEmailChange(tx, context, text(formData, "changeId", 64)));
    if (!result.ok) return { error: result.error.message };
    refresh();
    return { done: Date.now() };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}
