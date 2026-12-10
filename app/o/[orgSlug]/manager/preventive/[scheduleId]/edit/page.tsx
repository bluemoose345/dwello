import type { Metadata } from "next";
import { ScheduleFormScreen } from "@/components/preventive/ScheduleFormScreen";

export const metadata: Metadata = { title: "Edit Schedule" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; scheduleId: string }> }) {
  const { orgSlug, scheduleId } = await params;
  return <ScheduleFormScreen slug={orgSlug} scheduleId={scheduleId} />;
}
