import type { Metadata } from "next";
import { ScheduleScreen } from "@/components/maintenance/ScheduleScreen";

export const metadata: Metadata = { title: "Schedule" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <ScheduleScreen slug={orgSlug} />;
}
