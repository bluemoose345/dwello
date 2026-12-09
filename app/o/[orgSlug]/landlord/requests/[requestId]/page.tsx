import type { Metadata } from "next";
import { RequestDetailScreen } from "@/components/maintenance/RequestDetailScreen";

export const metadata: Metadata = { title: "Request" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; requestId: string }> }) {
  const { orgSlug, requestId } = await params;
  return <RequestDetailScreen slug={orgSlug} portal="landlord" requestId={requestId} />;
}
