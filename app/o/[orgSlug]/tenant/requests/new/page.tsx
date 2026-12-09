import type { Metadata } from "next";
import { NewRequestScreen } from "@/components/maintenance/NewRequestScreen";

export const metadata: Metadata = { title: "Report Problem" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <NewRequestScreen slug={orgSlug} portal="tenant" />;
}
