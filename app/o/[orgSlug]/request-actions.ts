"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { PORTALS, type Portal } from "@/server/authz/catalog";
import { AppError } from "@/server/http/errors";
import {
  addRequestComment,
  cancelOwnRequest,
  changeRequestStatus,
  createRequest,
  setRequestPriority,
} from "@/modules/maintenance/requests";
import { respondToAppointment } from "@/modules/maintenance/appointments";
import { addRequestPhotos } from "@/modules/maintenance/photos";
import { PhotoRejected, photosFromForm, type ProcessedPhoto } from "@/server/storage/images";

/**
 * Maintenance request actions, shared by every portal. The portal named in
 * the form only picks the layout to return to: requirePortal checks the user
 * may open it, and every service call checks the user's scope again.
 */

export interface RequestActionState {
  error?: string;
  /** Echoed back so a failed form keeps what was typed. */
  values?: Record<string, string>;
  /** Set on success by actions whose form should start empty again. */
  done?: number;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function portalAccess(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const portalValue = text(formData, "portal", 20);
  if (!(portalValue in PORTALS)) throw new AppError("validation_failed", "Unknown portal.");
  const portal = portalValue as Portal;
  const { context } = await requirePortal(slug, portal);
  return { context, slug, portal };
}

function failure(error: unknown, values?: Record<string, string>): RequestActionState {
  if (error instanceof PhotoRejected) return { error: error.message, values };
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function createRequestAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context, slug, portal } = await portalAccess(formData);
  const values = {
    propertyId: text(formData, "propertyId", 64),
    unitId: text(formData, "unitId", 64),
    category: text(formData, "category", 40),
    title: text(formData, "title", 120),
    description: text(formData, "description", 4000),
    priority: text(formData, "priority", 20),
    source: text(formData, "source", 20),
    preferredTimes: text(formData, "preferredTimes", 500),
    entryPermitted: formData.get("entryPermitted") === "on" ? "on" : "",
    petsPresent: formData.get("petsPresent") === "on" ? "on" : "",
  };
  let created: { id: string };
  try {
    // Photos are checked and re-encoded before the transaction opens.
    const photos: ProcessedPhoto[] = await photosFromForm(formData);
    created = await inWorkspace(context, async (tx) => {
      const request = await createRequest(tx, context, {
        propertyId: values.propertyId || undefined,
        unitId: values.unitId || undefined,
        category: values.category,
        title: values.title,
        description: values.description,
        priority: values.priority,
        source: values.source || undefined,
        preferredTimes: values.preferredTimes || undefined,
        entryPermitted: values.entryPermitted === "on",
        petsPresent: values.petsPresent === "on",
      });
      await addRequestPhotos(tx, context, request.id, photos);
      return request;
    });
  } catch (error) {
    return failure(error, values);
  }
  redirect(`${portalBase(slug, portal)}/requests/${created.id}`);
}

export async function changeRequestStatusAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context } = await portalAccess(formData);
  try {
    await inWorkspace(context, (tx) =>
      changeRequestStatus(tx, context, {
        requestId: text(formData, "requestId", 64),
        status: text(formData, "status", 20),
        rowVersion: Number(text(formData, "rowVersion", 12)),
      }),
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return {};
}

export async function setRequestPriorityAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context } = await portalAccess(formData);
  try {
    await inWorkspace(context, (tx) =>
      setRequestPriority(tx, context, {
        requestId: text(formData, "requestId", 64),
        priority: text(formData, "priority", 20),
        rowVersion: Number(text(formData, "rowVersion", 12)),
      }),
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return {};
}

export async function addRequestCommentAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context } = await portalAccess(formData);
  const body = text(formData, "body", 4000);
  try {
    await inWorkspace(context, (tx) =>
      addRequestComment(tx, context, {
        requestId: text(formData, "requestId", 64),
        body,
        internal: formData.get("internal") === "on",
      }),
    );
  } catch (error) {
    return failure(error, { body });
  }
  refresh();
  return {};
}

export async function cancelRequestAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context } = await portalAccess(formData);
  try {
    await inWorkspace(context, (tx) => cancelOwnRequest(tx, context, text(formData, "requestId", 64)));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return {};
}

/** A tenant confirms a visit or asks for another time. */
export async function respondToAppointmentAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context } = await portalAccess(formData);
  const note = text(formData, "note", 1000);
  try {
    await inWorkspace(context, (tx) =>
      respondToAppointment(tx, context, {
        requestId: text(formData, "requestId", 64),
        appointmentId: text(formData, "appointmentId", 64),
        response: text(formData, "response", 30),
        note: note || undefined,
      }),
    );
  } catch (error) {
    return failure(error, { note });
  }
  refresh();
  return {};
}

export async function addRequestPhotosAction(_previous: RequestActionState, formData: FormData): Promise<RequestActionState> {
  const { context } = await portalAccess(formData);
  try {
    const photos = await photosFromForm(formData);
    if (photos.length === 0) return { error: "Choose a photo." };
    await inWorkspace(context, (tx) => addRequestPhotos(tx, context, text(formData, "requestId", 64), photos));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}
