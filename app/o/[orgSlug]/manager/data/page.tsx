import type { Metadata } from "next";
import { DataScreen } from "@/components/backup/DataScreen";

export const metadata: Metadata = { title: "Data" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <DataScreen slug={orgSlug} />;
}
