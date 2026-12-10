import type { Metadata } from "next";
import { JobInvoiceScreen } from "@/components/contractor-portal/JobInvoiceScreen";

export const metadata: Metadata = { title: "Send Invoice" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <JobInvoiceScreen slug={orgSlug} workOrderId={workOrderId} />;
}
