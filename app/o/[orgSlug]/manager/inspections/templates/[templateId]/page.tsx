import type { Metadata } from "next";
import { TemplateFormScreen } from "@/components/inspections/InspectionFormScreens";

export const metadata: Metadata = { title: "Template" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; templateId: string }> }) {
  const { orgSlug, templateId } = await params;
  return <TemplateFormScreen slug={orgSlug} templateId={templateId} />;
}
