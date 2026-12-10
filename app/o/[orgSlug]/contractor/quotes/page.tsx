import type { Metadata } from "next";
import { QuotesScreen } from "@/components/contractor-portal/QuotesScreen";

export const metadata: Metadata = { title: "Quotes" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <QuotesScreen slug={orgSlug} view={typeof view === "string" ? view : undefined} />;
}
