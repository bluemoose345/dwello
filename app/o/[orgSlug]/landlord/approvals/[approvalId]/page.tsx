import type { Metadata } from "next";
import { ApprovalDetailScreen } from "@/components/finance/ApprovalDetailScreen";

export const metadata: Metadata = { title: "Approval" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; approvalId: string }> }) {
  const { orgSlug, approvalId } = await params;
  return <ApprovalDetailScreen slug={orgSlug} portal="landlord" approvalId={approvalId} />;
}
