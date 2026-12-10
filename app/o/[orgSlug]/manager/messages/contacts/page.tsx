import type { Metadata } from "next";
import { ContactLogScreen } from "@/components/messaging/ContactLogScreen";

export const metadata: Metadata = { title: "Contact Log" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view } = await searchParams;
  return <ContactLogScreen slug={orgSlug} view={typeof view === "string" ? view : undefined} />;
}
