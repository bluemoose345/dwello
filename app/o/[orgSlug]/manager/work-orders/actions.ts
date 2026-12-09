"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import {
  addWorkOrderNote,
  assignContractor,
  changeWorkOrderStatus,
  createWorkOrder,
  linkRequest,
  setWorkOrderPriority,
} from "@/modules/maintenance/work-orders";

export interface WorkOrderActionState {
  error?: string;
  values?: Record<string, string>;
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

export async function linkRequestAction(_previous: WorkOrderActionState, formData: FormData): Promise<WorkOrderActionState> {
  return run(formData, (context) =>
    inWorkspace(context, (tx) => linkRequest(tx, context, { workOrderId: text(formData, "workOrderId", 64), requestId: text(formData, "requestId", 64) })),
  );
}
