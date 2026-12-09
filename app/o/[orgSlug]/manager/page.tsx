import type { Metadata } from "next";
import { Building2, DoorOpen, KeyRound, House } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PropertyTable } from "@/components/portfolio/PropertyTable";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Kpi } from "@/components/ui/Kpi";
import { EmergencyAlert, OpenRequestsCard } from "@/components/maintenance/OpenRequestsCard";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere } from "@/server/authz/policy";
import { listRequests, requestSummary } from "@/modules/maintenance/requests";
import { listProperties, portfolioSummary, type PropertyView } from "@/modules/portfolio/service";

export const metadata: Metadata = { title: "Dashboard" };

export default async function ManagerDashboard({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context } = await requirePortal(orgSlug, "manager");
  const seesRequests = holdsAnywhere(context, "request.view");
  const canCreateRequests = context.grants.some((grant) => grant.relationship === null && grant.permissions.has("request.create"));
  const { summary, page, requests, requestCounts } = await inWorkspace(context, async (tx) => ({
    summary: await portfolioSummary(tx, context),
    page: await listProperties(tx, context, { limit: 5 }),
    requests: seesRequests ? await listRequests(tx, context, { limit: 5 }) : [],
    requestCounts: seesRequests ? await requestSummary(tx, context) : null,
  }));
  const properties = page.items.filter((item): item is PropertyView => item.basis !== "occupant");
  const base = portalBase(orgSlug, "manager");

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={canCreateRequests ? <ButtonLink href={`${base}/requests/new`}>New Request</ButtonLink> : undefined}
      />
      {requestCounts ? <EmergencyAlert count={requestCounts.emergencies} requestsPath={`${base}/requests`} /> : null}
      <section className="dw-grid dw-grid--4" aria-label="Portfolio Summary">
        <Kpi icon={<Building2 size={19} />} value={summary.properties} label="Properties" />
        <Kpi icon={<DoorOpen size={19} />} value={summary.units} label="Units" />
        <Kpi icon={<KeyRound size={19} />} value={summary.occupiedUnits} label="Occupied" />
        <Kpi icon={<House size={19} />} value={summary.vacantUnits} label="Vacant" />
      </section>
      {requestCounts ? (
        <OpenRequestsCard requests={requests} total={requestCounts.open} requestsPath={`${base}/requests`} timezone={context.organization.timezone} />
      ) : null}
      <Card
        title="Properties"
        icon={<Building2 size={16} aria-hidden="true" />}
        padded={properties.length === 0}
        actions={
          <ButtonLink href={`${base}/properties`} variant="quiet" size="small">
            View All
          </ButtonLink>
        }
      >
        {properties.length === 0 ? (
          <EmptyState title="No Properties" />
        ) : (
          <PropertyTable properties={properties} basePath={`${base}/properties`} />
        )}
      </Card>
    </>
  );
}
