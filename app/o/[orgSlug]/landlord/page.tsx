import type { Metadata } from "next";
import { Building2, DoorOpen, KeyRound, House } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PropertyTable } from "@/components/portfolio/PropertyTable";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { listProperties, portfolioSummary, type PropertyView } from "@/modules/portfolio/service";

export const metadata: Metadata = { title: "Landlord dashboard" };

export default async function LandlordDashboard({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context, displayName } = await requirePortal(orgSlug, "landlord");
  const { summary, page } = await inWorkspace(context, async (tx) => ({
    summary: await portfolioSummary(tx, context),
    page: await listProperties(tx, context, { limit: 10 }),
  }));
  const properties = page.items.filter((item): item is PropertyView => item.basis !== "occupant");
  const base = portalBase(orgSlug, "landlord");

  return (
    <>
      <PageHeader title="Landlord dashboard" subtitle={`Welcome, ${displayName.split(" ")[0]}. Figures cover only the properties you own.`} />
      <section className="dw-grid dw-grid--4" aria-label="Your portfolio">
        <Kpi icon={<Building2 size={19} />} value={summary.properties} label="Owned properties" />
        <Kpi icon={<DoorOpen size={19} />} value={summary.units} label="Units" />
        <Kpi icon={<KeyRound size={19} />} value={summary.occupiedUnits} label="Occupied units" />
        <Kpi icon={<House size={19} />} value={summary.vacantUnits} label="Vacant units" />
      </section>
      <Card title="My properties" icon={<Building2 size={16} aria-hidden="true" />} padded={properties.length === 0}>
        {properties.length === 0 ? (
          <EmptyState title="No owned properties">No properties are recorded as owned by you in this workspace.</EmptyState>
        ) : (
          <PropertyTable properties={properties} basePath={`${base}/properties`} />
        )}
      </Card>
      <Alert tone="info" title="Coming in Phase 3.">
        Approvals, quote comparison, budgets and spending reports.
      </Alert>
    </>
  );
}
