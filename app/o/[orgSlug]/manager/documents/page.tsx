import type { Metadata } from "next";
import { DocumentsScreen } from "@/components/documents/DocumentsScreen";

export const metadata: Metadata = { title: "Documents" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <DocumentsScreen slug={orgSlug} portal="manager" view={typeof view === "string" ? view : undefined} />;
}
