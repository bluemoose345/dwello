"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { requestCalendarSync } from "@/server/google/after-change";
import { AppError } from "@/server/http/errors";
import { closeOccurrence, createOccurrenceWorkOrder, createSchedule, setScheduleStatus, updateSchedule } from "@/modules/preventive/service";

/**
 * Preventive maintenance actions (manager portal). requirePortal checks the
 * user may open the manager portal; the service checks preventive.manage on
 * the schedule's property (and work_order.manage when it creates a job).
 */

export interface PreventiveActionState {
  error?: string;
  values?: Record<string, string | string[]>;
  done?: number;
}

function text(formData: FormData, name: string, max = 200): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function managerContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { slug, context };
}

function failure(error: unknown, values?: PreventiveActionState["values"]): PreventiveActionState {
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

const SCHEDULE_FIELDS: Record<string, number> = {
  location: 80,
  assetId: 64,
  name: 120,
  category: 30,
  priority: 20,
  recurrence: 30,
  intervalCount: 4,
  intervalUnit: 10,
  startsOn: 10,
  endsOn: 10,
  leadDays: 4,
  contractorId: 64,
  estimate: 20,
  checklist: 4000,
};

export async function saveScheduleAction(_previous: PreventiveActionState, formData: FormData): Promise<PreventiveActionState> {
  const fields = Object.fromEntries(Object.entries(SCHEDULE_FIELDS).map(([name, max]) => [name, text(formData, name, max)]));
  const seasonMonths = formData.getAll("seasonMonths").filter((value): value is string => typeof value === "string").slice(0, 12);
  const autoWorkOrder = formData.get("autoWorkOrder") === "on";
  const values = { ...fields, seasonMonths, autoWorkOrder: autoWorkOrder ? "on" : "" };
  const scheduleId = text(formData, "scheduleId", 64);
  let destination: string;
  try {
    const { slug, context } = await managerContext(formData);
    const input = { ...fields, seasonMonths, autoWorkOrder };
    if (scheduleId) {
      await inWorkspace(context, (tx) => updateSchedule(tx, context, scheduleId, input, Number(text(formData, "rowVersion", 12))));
      destination = `${portalBase(slug, "manager")}/preventive/${scheduleId}`;
    } else {
      const created = await inWorkspace(context, (tx) => createSchedule(tx, context, input));
      destination = `${portalBase(slug, "manager")}/preventive/${created.id}`;
    }
    requestCalendarSync(context.organization.id);
  } catch (error) {
    return failure(error, values);
  }
  redirect(destination);
}

export async function scheduleStatusAction(_previous: PreventiveActionState, formData: FormData): Promise<PreventiveActionState> {
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) => setScheduleStatus(tx, context, text(formData, "scheduleId", 64), text(formData, "change", 10), Number(text(formData, "rowVersion", 12))));
    requestCalendarSync(context.organization.id);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}

export async function occurrenceWorkOrderAction(_previous: PreventiveActionState, formData: FormData): Promise<PreventiveActionState> {
  let destination: string;
  try {
    const { slug, context } = await managerContext(formData);
    const created = await inWorkspace(context, (tx) => createOccurrenceWorkOrder(tx, context, text(formData, "occurrenceId", 64)));
    destination = `${portalBase(slug, "manager")}/work-orders/${created.id}`;
  } catch (error) {
    return failure(error);
  }
  redirect(destination);
}

export async function closeOccurrenceAction(_previous: PreventiveActionState, formData: FormData): Promise<PreventiveActionState> {
  try {
    const { context } = await managerContext(formData);
    await inWorkspace(context, (tx) => closeOccurrence(tx, context, { occurrenceId: text(formData, "occurrenceId", 64), action: text(formData, "action", 10) }));
    requestCalendarSync(context.organization.id);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}
