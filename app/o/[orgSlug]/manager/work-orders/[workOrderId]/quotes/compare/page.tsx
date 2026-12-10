import type { Metadata } from "next";
import { QuoteCompareScreen } from "@/components/finance/QuoteCompareScreen";

export const metadata: Metadata = { title: "Compare Quotes" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <QuoteCompareScreen slug={orgSlug} workOrderId={workOrderId} />;
}
