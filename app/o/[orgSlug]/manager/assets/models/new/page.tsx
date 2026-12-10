import type { Metadata } from "next";
import { ModelFormScreen } from "@/components/assets/ModelScreens";

export const metadata: Metadata = { title: "Add Model" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <ModelFormScreen slug={orgSlug} />;
}
