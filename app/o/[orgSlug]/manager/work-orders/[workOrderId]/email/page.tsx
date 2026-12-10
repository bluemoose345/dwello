import type { Metadata } from "next";
import { WorkOrderEmailScreen } from "@/components/maintenance/WorkOrderEmailScreen";

export const metadata: Metadata = { title: "Email Contractor" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <WorkOrderEmailScreen slug={orgSlug} workOrderId={workOrderId} />;
}
