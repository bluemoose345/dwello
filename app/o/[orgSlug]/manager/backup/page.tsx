import type { Metadata } from "next";
import { BackupScreen } from "@/components/backup/BackupScreen";

export const metadata: Metadata = { title: "Backup" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <BackupScreen slug={orgSlug} />;
}
