import type { Metadata } from "next";
import { NewWorkOrderScreen } from "@/components/maintenance/NewWorkOrderScreen";

export const metadata: Metadata = { title: "New Work Order" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ request?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { request } = await searchParams;
  return <NewWorkOrderScreen slug={orgSlug} requestId={typeof request === "string" ? request : undefined} />;
}
