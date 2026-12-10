import type { Metadata } from "next";
import { WorkOrdersScreen } from "@/components/maintenance/WorkOrdersScreen";

export const metadata: Metadata = { title: "Work Orders" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <WorkOrdersScreen slug={orgSlug} portal="landlord" view={typeof view === "string" ? view : undefined} />;
}
