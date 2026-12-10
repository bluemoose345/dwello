import type { Metadata } from "next";
import { ModelFormScreen } from "@/components/assets/ModelScreens";

export const metadata: Metadata = { title: "Edit Model" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; modelId: string }> }) {
  const { orgSlug, modelId } = await params;
  return <ModelFormScreen slug={orgSlug} modelId={modelId} />;
}
