import type { Metadata } from "next";
import { ModelDetailScreen } from "@/components/assets/ModelScreens";

export const metadata: Metadata = { title: "Model" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; modelId: string }> }) {
  const { orgSlug, modelId } = await params;
  return <ModelDetailScreen slug={orgSlug} modelId={modelId} />;
}
