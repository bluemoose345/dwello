import type { Metadata } from "next";
import { TemplateFormScreen } from "@/components/inspections/InspectionFormScreens";

export const metadata: Metadata = { title: "Add Template" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <TemplateFormScreen slug={orgSlug} />;
}
