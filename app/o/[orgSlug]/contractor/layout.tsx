import type { ReactNode } from "react";
import { PortalLayout } from "@/components/shell/PortalLayout";

export const dynamic = "force-dynamic";

export default async function Layout({ children, params }: { children: ReactNode; params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return (
    <PortalLayout slug={orgSlug} portal="contractor">
      {children}
    </PortalLayout>
  );
}
