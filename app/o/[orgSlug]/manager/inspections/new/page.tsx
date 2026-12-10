import type { Metadata } from "next";
import { ScheduleInspectionScreen } from "@/components/inspections/InspectionFormScreens";

export const metadata: Metadata = { title: "Schedule Inspection" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orgSlug } = await params;
  const { location } = await searchParams;
  return <ScheduleInspectionScreen slug={orgSlug} location={typeof location === "string" ? location : undefined} />;
}
