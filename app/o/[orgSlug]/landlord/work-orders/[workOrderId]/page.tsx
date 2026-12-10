import type { Metadata } from "next";
import { OwnerWorkOrderScreen } from "@/components/maintenance/OwnerWorkOrderScreen";

export const metadata: Metadata = { title: "Work Order" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <OwnerWorkOrderScreen slug={orgSlug} workOrderId={workOrderId} />;
}
