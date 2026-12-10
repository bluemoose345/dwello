import type { Metadata } from "next";
import { BudgetDetailScreen } from "@/components/finance/BudgetDetailScreen";

export const metadata: Metadata = { title: "Budget" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; budgetId: string }> }) {
  const { orgSlug, budgetId } = await params;
  return <BudgetDetailScreen slug={orgSlug} portal="landlord" budgetId={budgetId} />;
}
