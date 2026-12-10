import type { Metadata } from "next";
import { DocumentDetailScreen } from "@/components/documents/DocumentDetailScreen";

export const metadata: Metadata = { title: "Document" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; documentId: string }> }) {
  const { orgSlug, documentId } = await params;
  return <DocumentDetailScreen slug={orgSlug} documentId={documentId} />;
}
