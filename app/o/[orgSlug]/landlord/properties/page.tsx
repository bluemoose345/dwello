import type { Metadata } from "next";
import { PropertiesScreen } from "@/components/portfolio/PropertiesScreen";

export const metadata: Metadata = { title: "Properties" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <PropertiesScreen slug={orgSlug} portal="landlord" />;
}
