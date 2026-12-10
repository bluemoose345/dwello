"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { completeJob, replyToVisit, startJob } from "@/modules/maintenance/jobs";

/** Contractor portal actions. requirePortal checks the login may open the portal; each service call checks the job is the company's. */

export interface JobActionState {
  error?: string;
  values?: Record<string, string>;
}

function text(formData: FormData, name: string, max = 4000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function contractorAccess(formData: FormData) {
  const { context } = await requirePortal(text(formData, "orgSlug", 63), "contractor");
  return context;
}

function failure(error: unknown, values?: Record<string, string>): JobActionState {
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

export async function replyToVisitAction(_previous: JobActionState, formData: FormData): Promise<JobActionState> {
  const context = await contractorAccess(formData);
  const note = text(formData, "note", 1000);
  try {
    await inWorkspace(context, (tx) =>
      replyToVisit(tx, context, {
        workOrderId: text(formData, "workOrderId", 64),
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

export async function jobProgressAction(_previous: JobActionState, formData: FormData): Promise<JobActionState> {
  const context = await contractorAccess(formData);
  const step = text(formData, "step", 20);
  const note = text(formData, "note");
  const input = { workOrderId: text(formData, "workOrderId", 64), rowVersion: Number(text(formData, "rowVersion", 12)), note: note || undefined };
  try {
    if (step === "start") await inWorkspace(context, (tx) => startJob(tx, context, input));
    else if (step === "complete") await inWorkspace(context, (tx) => completeJob(tx, context, input));
    else return { error: "Unknown step." };
  } catch (error) {
    return failure(error, { note });
  }
  refresh();
  return {};
}
