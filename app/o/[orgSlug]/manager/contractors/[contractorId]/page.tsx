import type { Metadata } from "next";
import { ContractorDetailScreen } from "@/components/contractors/ContractorDetailScreen";

export const metadata: Metadata = { title: "Contractor" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; contractorId: string }> }) {
  const { orgSlug, contractorId } = await params;
  return <ContractorDetailScreen slug={orgSlug} contractorId={contractorId} />;
}
