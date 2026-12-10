import type { Metadata } from "next";
import { AssetLabelsScreen } from "@/components/assets/AssetLabelsScreen";

export const metadata: Metadata = { title: "Labels" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { orgSlug } = await params;
  const query = await searchParams;
  return <AssetLabelsScreen slug={orgSlug} assetId={one(query.asset)} propertyId={one(query.property)} />;
}
