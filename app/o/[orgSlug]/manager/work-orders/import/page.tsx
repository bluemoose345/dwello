import type { Metadata } from "next";
import { WorkOrderImportScreen } from "@/components/maintenance/WorkOrderImportScreen";

export const metadata: Metadata = { title: "Import Work Orders" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <WorkOrderImportScreen slug={orgSlug} />;
}
