import type { Metadata } from "next";
import { InvoiceNewScreen } from "@/components/finance/InvoiceNewScreen";

export const metadata: Metadata = { title: "Record Invoice" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <InvoiceNewScreen slug={orgSlug} workOrderId={workOrderId} />;
}
