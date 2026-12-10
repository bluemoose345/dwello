import type { Metadata } from "next";
import { NewMessageScreen } from "@/components/messaging/NewMessageScreen";

export const metadata: Metadata = { title: "New Message" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ workOrder?: string | string[]; to?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { workOrder, to } = await searchParams;
  return <NewMessageScreen slug={orgSlug} portal="manager" workOrderId={one(workOrder)} kind={one(to)} />;
}
