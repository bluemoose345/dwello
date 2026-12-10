import type { Metadata } from "next";
import { JobScreen } from "@/components/contractor-portal/JobScreen";

export const metadata: Metadata = { title: "Job" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; workOrderId: string }> }) {
  const { orgSlug, workOrderId } = await params;
  return <JobScreen slug={orgSlug} workOrderId={workOrderId} />;
}
