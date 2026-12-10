"use server";

import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { BUDGET_CATEGORIES, createBudget, reviseBudget } from "@/modules/finance/budgets";

export interface BudgetActionState {
  error?: string;
  values?: Record<string, string>;
}

function text(formData: FormData, name: string, max = 2000): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Budgets are set by staff (manager portal) and by owners (landlord portal). */
async function scope(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const portal = text(formData, "portal", 20) === "landlord" ? "landlord" : "manager";
  const { context } = await requirePortal(slug, portal);
  return { slug, portal, context } as const;
}

function amounts(formData: FormData): Record<string, string> {
  return Object.fromEntries(BUDGET_CATEGORIES.map((category) => [category, text(formData, `amount_${category}`, 20)]));
}

export async function createBudgetAction(_previous: BudgetActionState, formData: FormData): Promise<BudgetActionState> {
  const values = { propertyId: text(formData, "propertyId", 64), periodStart: text(formData, "periodStart", 10), periodEnd: text(formData, "periodEnd", 10), ...amounts(formData) };
  let target: string;
  try {
    const { slug, portal, context } = await scope(formData);
    const { id } = await inWorkspace(context, (tx) =>
      createBudget(tx, context, { propertyId: values.propertyId, periodStart: values.periodStart, periodEnd: values.periodEnd, amounts: amounts(formData) }),
    );
    target = `${portalBase(slug, portal)}/budgets/${id}`;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values };
    throw error;
  }
  redirect(target);
}

export async function reviseBudgetAction(_previous: BudgetActionState, formData: FormData): Promise<BudgetActionState> {
  const values = { note: text(formData, "note"), ...amounts(formData) };
  const budgetId = text(formData, "budgetId", 64);
  let target: string;
  try {
    const { slug, portal, context } = await scope(formData);
    await inWorkspace(context, (tx) => reviseBudget(tx, context, { budgetId, rowVersion: Number(text(formData, "rowVersion", 12)), amounts: amounts(formData), note: values.note }));
    target = `${portalBase(slug, portal)}/budgets/${budgetId}`;
  } catch (error) {
    if (error instanceof AppError && error.status < 500) return { error: error.message, values };
    throw error;
  }
  redirect(target);
}
