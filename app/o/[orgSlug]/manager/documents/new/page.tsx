import type { Metadata } from "next";
import { DocumentNewScreen } from "@/components/documents/DocumentNewScreen";

export const metadata: Metadata = { title: "Upload Document" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ location?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { location } = await searchParams;
  return <DocumentNewScreen slug={orgSlug} location={typeof location === "string" ? location : undefined} />;
}
