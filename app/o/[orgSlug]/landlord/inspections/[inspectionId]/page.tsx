import type { Metadata } from "next";
import { InspectionDetailScreen } from "@/components/inspections/InspectionDetailScreen";

export const metadata: Metadata = { title: "Inspection" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; inspectionId: string }> }) {
  const { orgSlug, inspectionId } = await params;
  return <InspectionDetailScreen slug={orgSlug} portal="landlord" inspectionId={inspectionId} />;
}
