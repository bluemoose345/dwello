import type { Metadata } from "next";
import { MemberScreen } from "@/components/people/MemberScreen";

export const metadata: Metadata = { title: "Member" };

export default async function Page({ params }: { params: Promise<{ orgSlug: string; membershipId: string }> }) {
  const { orgSlug, membershipId } = await params;
  return <MemberScreen slug={orgSlug} membershipId={membershipId} />;
}
