"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError, notFoundError } from "@/server/http/errors";
import { requestCalendarSync } from "@/server/google/after-change";
import { PhotoRejected, photosFromForm } from "@/server/storage/images";
import {
  addResultPhotos,
  cancelInspection,
  completeInspection,
  createFindingRequest,
  createTemplate,
  getInspection,
  respondToInspection,
  saveResults,
  scheduleInspection,
  setTemplateArchived,
  updateTemplate,
} from "@/modules/inspections/service";

/**
 * Inspection actions. Manager actions need the manager portal and the service
 * checks inspection.manage on the inspection's property (templates: an
 * organization-wide grant). The tenant's answer needs the tenant portal and
 * the service checks the inspection was for their household.
 */

export interface InspectionActionState {
  error?: string;
  values?: Record<string, string>;
  done?: number;
}

function text(formData: FormData, name: string, max = 200): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function portalContext(formData: FormData, portal: "manager" | "tenant") {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, portal);
  return { slug, context };
}

function failure(error: unknown, values?: Record<string, string>): InspectionActionState {
  if (error instanceof PhotoRejected) return { error: error.message, values };
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function saveTemplateAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  const values = { name: text(formData, "name", 120), inspectionType: text(formData, "inspectionType", 20), checklist: text(formData, "checklist", 20000) };
  const templateId = text(formData, "templateId", 64);
  let destination: string;
  try {
    const { slug, context } = await portalContext(formData, "manager");
    if (templateId) await inWorkspace(context, (tx) => updateTemplate(tx, context, templateId, values, Number(text(formData, "rowVersion", 12))));
    else await inWorkspace(context, (tx) => createTemplate(tx, context, values));
    destination = `${portalBase(slug, "manager")}/inspections?tab=templates`;
  } catch (error) {
    return failure(error, values);
  }
  redirect(destination);
}

export async function templateArchiveAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  try {
    const { context } = await portalContext(formData, "manager");
    await inWorkspace(context, (tx) => setTemplateArchived(tx, context, text(formData, "templateId", 64), text(formData, "change", 10) === "archive"));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}

export async function scheduleInspectionAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  const values = { templateId: text(formData, "templateId", 64), location: text(formData, "location", 80), scheduledOn: text(formData, "scheduledOn", 10) };
  let destination: string;
  try {
    const { slug, context } = await portalContext(formData, "manager");
    const created = await inWorkspace(context, (tx) => scheduleInspection(tx, context, values));
    requestCalendarSync(context.organization.id);
    destination = `${portalBase(slug, "manager")}/inspections/${created.id}`;
  } catch (error) {
    return failure(error, values);
  }
  redirect(destination);
}

/** The result lines posted by the results form ("line" repeats each result id). */
function resultLines(formData: FormData) {
  return formData
    .getAll("line")
    .filter((value): value is string => typeof value === "string")
    .slice(0, 200)
    .map((id) => ({
      id,
      result: text(formData, `result:${id}`, 10),
      condition: text(formData, `condition:${id}`, 10),
      note: text(formData, `note:${id}`, 2000),
      action: text(formData, `action:${id}`, 2000),
      dueOn: text(formData, `dueOn:${id}`, 10),
    }));
}

/** Saves the results; with intent "complete" it also completes the inspection, all or nothing. */
export async function saveResultsAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  try {
    const { context } = await portalContext(formData, "manager");
    const inspectionId = text(formData, "inspectionId", 64);
    const complete = text(formData, "intent", 10) === "complete";
    await inWorkspace(context, async (tx) => {
      await saveResults(tx, context, inspectionId, resultLines(formData), Number(text(formData, "rowVersion", 12)));
      if (!complete) return;
      const saved = await getInspection(tx, context, "manager", inspectionId);
      if (!saved) throw notFoundError();
      await completeInspection(tx, context, inspectionId, { overallCondition: text(formData, "overallCondition", 20), summary: text(formData, "summary", 4000) }, saved.rowVersion);
    });
    if (complete) requestCalendarSync(context.organization.id);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}

export async function cancelInspectionAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  try {
    const { context } = await portalContext(formData, "manager");
    await inWorkspace(context, (tx) => cancelInspection(tx, context, text(formData, "inspectionId", 64), Number(text(formData, "rowVersion", 12))));
    requestCalendarSync(context.organization.id);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}

export async function findingRequestAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  const values = { title: text(formData, "title", 120), category: text(formData, "category", 30), priority: text(formData, "priority", 20) };
  try {
    const { context } = await portalContext(formData, "manager");
    await inWorkspace(context, (tx) => createFindingRequest(tx, context, { resultId: text(formData, "resultId", 64), ...values }));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { done: Date.now() };
}

export async function respondInspectionAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  const values = { response: text(formData, "response", 10), comment: text(formData, "comment", 2000) };
  try {
    const { context } = await portalContext(formData, "tenant");
    await inWorkspace(context, (tx) => respondToInspection(tx, context, text(formData, "inspectionId", 64), values));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { done: Date.now() };
}

export async function addResultPhotosAction(_previous: InspectionActionState, formData: FormData): Promise<InspectionActionState> {
  const values = { resultId: text(formData, "resultId", 64) };
  try {
    const { context } = await portalContext(formData, "manager");
    const photos = await photosFromForm(formData);
    if (photos.length === 0) return { error: "Choose a photo.", values };
    await inWorkspace(context, (tx) => addResultPhotos(tx, context, values.resultId, photos));
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { done: Date.now(), values };
}
