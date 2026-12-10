import type { Metadata } from "next";
import { InvoiceDetailScreen } from "@/components/finance/InvoiceDetailScreen";

export const metadata: Metadata = { title: "Invoice" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; invoiceId: string }> }) {
  const { orgSlug, invoiceId } = await params;
  return <InvoiceDetailScreen slug={orgSlug} portal="landlord" invoiceId={invoiceId} />;
}
