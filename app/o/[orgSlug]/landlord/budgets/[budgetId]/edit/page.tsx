import type { Metadata } from "next";
import { BudgetEditScreen } from "@/components/finance/BudgetEditScreen";

export const metadata: Metadata = { title: "Edit Budget" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; budgetId: string }> }) {
  const { orgSlug, budgetId } = await params;
  return <BudgetEditScreen slug={orgSlug} portal="landlord" budgetId={budgetId} />;
}
