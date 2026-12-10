import type { Metadata } from "next";
import { AssetFormScreen } from "@/components/assets/AssetFormScreen";

export const metadata: Metadata = { title: "Edit Asset" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; assetId: string }> }) {
  const { orgSlug, assetId } = await params;
  return <AssetFormScreen slug={orgSlug} assetId={assetId} />;
}
