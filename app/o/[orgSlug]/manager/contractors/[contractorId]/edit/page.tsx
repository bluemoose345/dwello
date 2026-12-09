import type { Metadata } from "next";
import { ContractorFormScreen } from "@/components/contractors/ContractorFormScreen";

export const metadata: Metadata = { title: "Edit Contractor" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; contractorId: string }> }) {
  const { orgSlug, contractorId } = await params;
  return <ContractorFormScreen slug={orgSlug} contractorId={contractorId} />;
}
