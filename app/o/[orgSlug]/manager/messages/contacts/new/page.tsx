import type { Metadata } from "next";
import { ContactLogNewScreen } from "@/components/messaging/ContactLogNewScreen";

export const metadata: Metadata = { title: "Log Contact" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ workOrder?: string | string[]; request?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { workOrder, request } = await searchParams;
  return <ContactLogNewScreen slug={orgSlug} workOrderId={one(workOrder)} requestId={one(request)} />;
}
