import type { Metadata } from "next";
import { AssetFormScreen } from "@/components/assets/AssetFormScreen";

export const metadata: Metadata = { title: "Add Asset" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgSlug } = await params;
  const { model } = await searchParams;
  return <AssetFormScreen slug={orgSlug} modelId={typeof model === "string" ? model : undefined} />;
}
