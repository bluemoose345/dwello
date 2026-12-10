import type { Metadata } from "next";
import { ScheduleFormScreen } from "@/components/preventive/ScheduleFormScreen";

export const metadata: Metadata = { title: "Add Schedule" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgSlug } = await params;
  const { asset } = await searchParams;
  return <ScheduleFormScreen slug={orgSlug} assetId={typeof asset === "string" ? asset : undefined} />;
}
