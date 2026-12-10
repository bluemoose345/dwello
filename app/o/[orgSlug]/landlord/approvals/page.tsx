import type { Metadata } from "next";
import { ApprovalsScreen } from "@/components/finance/ApprovalsScreen";

export const metadata: Metadata = { title: "Approvals" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <ApprovalsScreen slug={orgSlug} portal="landlord" view={typeof view === "string" ? view : undefined} />;
}
