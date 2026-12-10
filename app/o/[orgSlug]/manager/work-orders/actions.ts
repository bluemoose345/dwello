"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { requestCalendarSync } from "@/server/google/after-change";
import { AppError } from "@/server/http/errors";
import {
  addWorkOrderNote,
  assignContractor,
  changeWorkOrderStatus,
  createWorkOrder,
  linkRequest,
  setWorkOrderPriority,
  updateWorkOrderCosts,
} from "@/modules/maintenance/work-orders";
import { OverlapError, rescheduleAppointment, scheduleAppointment, setAppointmentOutcome } from "@/modules/maintenance/appointments";

export interface WorkOrderActionState {
  error?: string;
  values?: Record<string, string>;
  /** The contractor already has a visit in that window; the form offers Book Anyway. */
  overlap?: boolean;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function managerContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { context, slug };
}

function failure(error: unknown, values?: Record<string, string>): WorkOrderActionState {
  if (error instanceof OverlapError) return { error: error.message, values, overlap: true };
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function createWorkOrderAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  const { context, slug } = await managerContext(formData);
  const values = {
    propertyId: text(formData, "propertyId", 64),
    unitId: text(formData, "unitId", 64),
    category: text(formData, "category", 40),
    title: text(formData, "title", 120),
    description: text(formData, "description", 4000),
    priority: text(formData, "priority", 20),
    targetDate: text(formData, "targetDate", 10),
    accessNotes: text(formData, "accessNotes", 1000),
    contractorId: text(formData, "contractorId", 64),
    contractorContactId: text(formData, "contractorContactId", 64),
    requestId: text(formData, "requestId", 64),
  };
  let id: string;
  try {
    id = (await inWorkspace(context, (tx) => createWorkOrder(tx, context, values))).id;
  } catch (error) {
    return failure(error, values);
  }
  redirect(`${portalBase(slug, "manager")}/work-orders/${id}`);
}

async function run(formData: FormData, change: (context: Awaited<ReturnType<typeof managerContext>>["context"]) => Promise<unknown>, values?: Record<string, string>) {
  try {
    const { context } = await managerContext(formData);
    await change(context);
    // Visits and their work order's status show on Dwello calendars.
    requestCalendarSync(context.organization.id);
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return {};
}

const version = (formData: FormData) => Number(text(formData, "rowVersion", 12));

export async function changeWorkOrderStatusAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  return run(formData, (context) =>
    inWorkspace(context, (tx) =>
      changeWorkOrderStatus(tx, context, { workOrderId: text(formData, "workOrderId", 64), status: text(formData, "status", 30), rowVersion: version(formData) }),
    ),
  );
}

export async function setWorkOrderPriorityAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  return run(formData, (context) =>
    inWorkspace(context, (tx) =>
      setWorkOrderPriority(tx, context, { workOrderId: text(formData, "workOrderId", 64), priority: text(formData, "priority", 20), rowVersion: version(formData) }),
    ),
  );
}

export async function assignContractorAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  return run(formData, (context) =>
    inWorkspace(context, (tx) =>
      assignContractor(tx, context, {
        workOrderId: text(formData, "workOrderId", 64),
        contractorId: text(formData, "contractorId", 64),
        contractorContactId: text(formData, "contractorContactId", 64),
        rowVersion: version(formData),
      }),
    ),
  );
}

export async function addWorkOrderNoteAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  const body = text(formData, "body", 4000);
  return run(formData, (context) => inWorkspace(context, (tx) => addWorkOrderNote(tx, context, { workOrderId: text(formData, "workOrderId", 64), body })), { body });
}

export async function updateWorkOrderCostsAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  const values = { startedOn: text(formData, "startedOn", 10), expected: text(formData, "expected", 20), actual: text(formData, "actual", 20) };
  return run(formData, (context) => inWorkspace(context, (tx) => updateWorkOrderCosts(tx, context, { workOrderId: text(formData, "workOrderId", 64), ...values })), values);
}

export async function linkRequestAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  return run(formData, (context) =>
    inWorkspace(context, (tx) => linkRequest(tx, context, { workOrderId: text(formData, "workOrderId", 64), requestId: text(formData, "requestId", 64) })),
  );
}

function visitWindow(formData: FormData) {
  return {
    date: text(formData, "date", 10),
    startTime: text(formData, "startTime", 5),
    endTime: text(formData, "endTime", 5),
  };
}

export async function scheduleAppointmentAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  const values = visitWindow(formData);
  return run(
    formData,
    (context) =>
      inWorkspace(context, (tx) =>
        scheduleAppointment(tx, context, { ...values, workOrderId: text(formData, "workOrderId", 64), allowOverlap: formData.get("allowOverlap") === "on" }),
      ),
    values,
  );
}

export async function rescheduleAppointmentAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  const values = visitWindow(formData);
  return run(
    formData,
    (context) =>
      inWorkspace(context, (tx) =>
        rescheduleAppointment(tx, context, {
          ...values,
          appointmentId: text(formData, "appointmentId", 64),
          rowVersion: version(formData),
          allowOverlap: formData.get("allowOverlap") === "on",
        }),
      ),
    values,
  );
}

export async function appointmentOutcomeAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  return run(formData, (context) =>
    inWorkspace(context, (tx) =>
      setAppointmentOutcome(tx, context, { appointmentId: text(formData, "appointmentId", 64), outcome: text(formData, "outcome", 20), rowVersion: version(formData) }),
    ),
  );
}
