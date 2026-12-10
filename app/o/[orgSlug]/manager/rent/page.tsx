import type { Metadata } from "next";
import { RentScreen } from "@/components/rent/RentScreen";

export const metadata: Metadata = { title: "Rent" };

export default async function Page({ params, searchParams }: { params: Promise<{ orgSlug: string }>; searchParams: Promise<{ unit?: string }> }) {
  const { orgSlug } = await params;
  const { unit } = await searchParams;
  return <RentScreen slug={orgSlug} unitId={typeof unit === "string" ? unit : null} />;
}
