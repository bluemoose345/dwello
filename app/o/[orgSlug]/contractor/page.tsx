import type { Metadata } from "next";
import { JobsScreen } from "@/components/contractor-portal/JobsScreen";

export const metadata: Metadata = { title: "Jobs" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <JobsScreen slug={orgSlug} view={typeof view === "string" ? view : undefined} />;
}
