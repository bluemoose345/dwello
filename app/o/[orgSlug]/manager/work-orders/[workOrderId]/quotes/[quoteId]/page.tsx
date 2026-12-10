import type { Metadata } from "next";
import { QuoteDetailScreen } from "@/components/finance/QuoteDetailScreen";

export const metadata: Metadata = { title: "Quote" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string; quoteId: string }> }) {
  const { orgSlug, workOrderId, quoteId } = await params;
  return <QuoteDetailScreen slug={orgSlug} workOrderId={workOrderId} quoteId={quoteId} />;
}
