import type { Metadata } from "next";
import { PropertyDetailScreen } from "@/components/portfolio/PropertyDetailScreen";

export const metadata: Metadata = { title: "Property" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; propertyId: string }> }) {
  const { orgSlug, propertyId } = await params;
  return <PropertyDetailScreen slug={orgSlug} portal="landlord" propertyId={propertyId} />;
}
