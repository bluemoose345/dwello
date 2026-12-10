import type { Metadata } from "next";
import { BudgetsScreen } from "@/components/finance/BudgetsScreen";

export const metadata: Metadata = { title: "Budgets" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <BudgetsScreen slug={orgSlug} portal="landlord" view={typeof view === "string" ? view : undefined} />;
}
