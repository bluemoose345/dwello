import type { Metadata } from "next";
import { ContractorFormScreen } from "@/components/contractors/ContractorFormScreen";

export const metadata: Metadata = { title: "Add Contractor" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <ContractorFormScreen slug={orgSlug} />;
}
