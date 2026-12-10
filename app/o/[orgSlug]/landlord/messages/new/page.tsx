import type { Metadata } from "next";
import { NewMessageScreen } from "@/components/messaging/NewMessageScreen";

export const metadata: Metadata = { title: "New Message" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <NewMessageScreen slug={orgSlug} portal="landlord" />;
}
