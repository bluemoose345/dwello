import type { Metadata } from "next";
import { PeopleScreen } from "@/components/people/PeopleScreen";

export const metadata: Metadata = { title: "People" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <PeopleScreen slug={orgSlug} />;
}
