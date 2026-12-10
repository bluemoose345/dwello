import type { Metadata } from "next";
import { DocumentsScreen } from "@/components/documents/DocumentsScreen";

export const metadata: Metadata = { title: "Documents" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <DocumentsScreen slug={orgSlug} portal="landlord" />;
}
