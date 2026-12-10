import type { Metadata } from "next";
import { BudgetNewScreen } from "@/components/finance/BudgetNewScreen";

export const metadata: Metadata = { title: "New Budget" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <BudgetNewScreen slug={orgSlug} portal="landlord" />;
}
