import type { Metadata } from "next";
import { AccountScreen } from "@/components/account/AccountScreen";

export const metadata: Metadata = { title: "Account" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ google?: string }> }) {
  const { orgSlug } = await params;
  const { google } = await searchParams;
  return <AccountScreen slug={orgSlug} portal="contractor" outcome={google} />;
}
