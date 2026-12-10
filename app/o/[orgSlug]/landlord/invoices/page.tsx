import type { Metadata } from "next";
import { InvoicesScreen } from "@/components/finance/InvoicesScreen";

export const metadata: Metadata = { title: "Invoices" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <InvoicesScreen slug={orgSlug} portal="landlord" view={typeof view === "string" ? view : undefined} />;
}
