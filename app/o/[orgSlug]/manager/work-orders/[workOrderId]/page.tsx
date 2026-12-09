import type { Metadata } from "next";
import { WorkOrderDetailScreen } from "@/components/maintenance/WorkOrderDetailScreen";

export const metadata: Metadata = { title: "Work Order" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <WorkOrderDetailScreen slug={orgSlug} workOrderId={workOrderId} />;
}
