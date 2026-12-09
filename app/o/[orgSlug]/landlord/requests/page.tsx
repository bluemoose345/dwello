import type { Metadata } from "next";
import { RequestsScreen } from "@/components/maintenance/RequestsScreen";

export const metadata: Metadata = { title: "Requests" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <RequestsScreen slug={orgSlug} portal="landlord" view={typeof view === "string" ? view : undefined} />;
}
