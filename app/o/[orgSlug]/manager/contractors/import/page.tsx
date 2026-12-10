import type { Metadata } from "next";
import { ContactImportScreen } from "@/components/contractors/ContactImportScreen";

export const metadata: Metadata = { title: "Import Contacts" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <ContactImportScreen slug={orgSlug} />;
}
