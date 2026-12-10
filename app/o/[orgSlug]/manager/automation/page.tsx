import type { Metadata } from "next";
import { AutomationScreen } from "@/components/automation/AutomationScreen";

export const metadata: Metadata = { title: "Automation" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <AutomationScreen slug={orgSlug} />;
}
