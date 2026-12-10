import type { Metadata } from "next";
import { AssetDetailScreen } from "@/components/assets/AssetDetailScreen";

export const metadata: Metadata = { title: "Asset" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; assetId: string }> }) {
  const { orgSlug, assetId } = await params;
  return <AssetDetailScreen slug={orgSlug} portal="landlord" assetId={assetId} />;
}
