import type { Metadata } from "next";
import { MessagesScreen } from "@/components/messaging/MessagesScreen";

export const metadata: Metadata = { title: "Messages" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ view?: string | string[]; q?: string | string[] }> }) {
  const { orgSlug } = await params;
  const { view, q } = await searchParams;
  return <MessagesScreen slug={orgSlug} portal="landlord" view={one(view)} search={one(q)} />;
}
