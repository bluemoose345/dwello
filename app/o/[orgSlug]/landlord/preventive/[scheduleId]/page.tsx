import type { Metadata } from "next";
import { ScheduleDetailScreen } from "@/components/preventive/ScheduleDetailScreen";

export const metadata: Metadata = { title: "Schedule" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; scheduleId: string }> }) {
  const { orgSlug, scheduleId } = await params;
  return <ScheduleDetailScreen slug={orgSlug} portal="landlord" scheduleId={scheduleId} />;
}
