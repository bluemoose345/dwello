import type { Metadata } from "next";
import { InspectionsScreen } from "@/components/inspections/InspectionsScreen";

export const metadata: Metadata = { title: "Inspections" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { orgSlug } = await params;
  const query = await searchParams;
  return <InspectionsScreen slug={orgSlug} portal="landlord" tab={one(query.tab)} propertyId={one(query.property)} />;
}
