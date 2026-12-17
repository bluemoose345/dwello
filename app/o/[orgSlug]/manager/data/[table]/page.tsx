import type { Metadata } from "next";
import { DataTableScreen } from "@/components/backup/DataTableScreen";
import { tableLabel } from "@/server/backup/tables";

export async function generateMetadata({ params }: { params: Promise<{ table: string }> }): Promise<Metadata> {
  const { table } = await params;
  return { title: tableLabel(decodeURIComponent(table).split(".")[1] ?? "Data") };
}

export default async function Page({ params }: { params: Promise<{ orgSlug: string; table: string }> }) {
  const { orgSlug, table } = await params;
  return <DataTableScreen slug={orgSlug} table={decodeURIComponent(table)} />;
}
