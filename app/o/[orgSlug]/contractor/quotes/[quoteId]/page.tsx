import type { Metadata } from "next";
import { QuoteScreen } from "@/components/contractor-portal/QuoteScreen";

export const metadata: Metadata = { title: "Quote" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; quoteId: string }> }) {
  const { orgSlug, quoteId } = await params;
  return <QuoteScreen slug={orgSlug} quoteId={quoteId} />;
}
