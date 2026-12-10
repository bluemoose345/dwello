import type { Metadata } from "next";
import { AssetFormScreen } from "@/components/assets/AssetFormScreen";

export const metadata: Metadata = { title: "Add Asset" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <AssetFormScreen slug={orgSlug} />;
}
