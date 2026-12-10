"use server";

import { refresh } from "next/cache";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError, forbidden } from "@/server/http/errors";
import { auditManualRun, canManageAutomation, runReminders, saveRuleSettings } from "@/modules/automation/service";
import { AUTOMATION_RULES } from "@/modules/automation/schema";

/** Automation settings (manager portal). The service checks automation.manage on an organization-wide grant. */

export interface AutomationActionState {
  error?: string;
  values?: Record<string, string>;
  /** Shown after a manual run. */
  status?: string;
  saved?: number;
}

function text(formData: FormData, name: string, max = 20): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function saveRulesAction(_previous: AutomationActionState, formData: FormData): Promise<AutomationActionState> {
  const values: Record<string, string> = {};
  for (const rule of AUTOMATION_RULES) {
    values[`days_${rule}`] = text(formData, `days_${rule}`, 4);
    values[`on_${rule}`] = text(formData, `on_${rule}`, 4);
  }
  try {
    const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
    await inWorkspace(context, (tx) => saveRuleSettings(tx, context, values));
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values };
    throw error;
  }
  refresh();
  return { saved: Date.now() };
}

export async function runRemindersAction(_previous: AutomationActionState, formData: FormData): Promise<AutomationActionState> {
  try {
    const { context } = await requirePortal(text(formData, "orgSlug", 63), "manager");
    if (!canManageAutomation(context)) throw forbidden();
    const summary = await runReminders({ organizationId: context.organization.id });
    await inWorkspace(context, (tx) => auditManualRun(tx, context, summary));
    refresh();
    if (summary.failed > 0) return { error: "Some reminders failed. Try again." };
    return { status: summary.sent === 1 ? "1 reminder sent." : `${summary.sent} reminders sent.`, saved: Date.now() };
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message };
    throw error;
  }
}
