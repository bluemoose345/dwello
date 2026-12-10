import type { Metadata } from "next";
import { AssetsScreen } from "@/components/assets/AssetsScreen";

export const metadata: Metadata = { title: "Assets" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const view = one(query.view);
  return (
    <AssetsScreen
      slug={orgSlug}
      portal="landlord"
      tab={one(query.tab)}
      filter={{ q: one(query.q), propertyId: one(query.property), category: one(query.category), view: view === "retired" || view === "all" ? view : "current" }}
    />
  );
}
