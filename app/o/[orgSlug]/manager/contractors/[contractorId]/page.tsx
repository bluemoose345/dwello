import type { Metadata } from "next";
import { ContractorDetailScreen } from "@/components/contractors/ContractorDetailScreen";

export const metadata: Metadata = { title: "Contractor" };

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string; contractorId: string }>;
  searchParams: Promise<{ contact?: string | string[] }>;
}) {
  const { orgSlug, contractorId } = await params;
  const { contact } = await searchParams;
  return <ContractorDetailScreen slug={orgSlug} contractorId={contractorId} editContactId={typeof contact === "string" ? contact : null} />;
}
