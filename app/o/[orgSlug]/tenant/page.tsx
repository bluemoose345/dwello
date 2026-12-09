import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, House } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { formatAddress } from "@/components/portfolio/PropertyTable";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ButtonLink } from "@/components/ui/Button";
import { portalBase } from "@/components/shell/PortalLayout";
import { OpenRequestsCard } from "@/components/maintenance/OpenRequestsCard";
import { AppointmentResponseBadge } from "@/components/maintenance/RequestBadges";
import { formatWindow } from "@/components/maintenance/format";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere } from "@/server/authz/policy";
import { listRequests, requestSummary, requestTargets } from "@/modules/maintenance/requests";
import { myUpcomingVisits } from "@/modules/maintenance/appointments";
import { getProperty, listUnits } from "@/modules/portfolio/service";

export const metadata: Metadata = { title: "My Home" };

export default async function TenantHome({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context } = await requirePortal(orgSlug, "tenant");

  // Only the tenant's own current occupancy is ever loaded (relationship scope).
  const seesRequests = holdsAnywhere(context, "request.view");
  const { homes, requests, requestCounts, canReport, visits } = await inWorkspace(context, async (tx) => {
    const propertyIds = [...new Set(context.occupiedUnits.values())];
    const result = [];
    for (const propertyId of propertyIds) {
      const property = await getProperty(tx, context, propertyId);
      const units = await listUnits(tx, context, propertyId);
      if (property && units) result.push({ property, units });
    }
    return {
      homes: result,
      requests: seesRequests ? await listRequests(tx, context, { limit: 5 }) : [],
      requestCounts: seesRequests ? await requestSummary(tx, context) : null,
      canReport: (await requestTargets(tx, context, "occupant")).length > 0,
      visits: seesRequests ? await myUpcomingVisits(tx, context) : [],
    };
  });
  const base = portalBase(orgSlug, "tenant");

  return (
    <>
      <PageHeader title="My Home" actions={canReport ? <ButtonLink href={`${base}/requests/new`}>Report Problem</ButtonLink> : undefined} />
      <Card title="Home" icon={<House size={16} aria-hidden="true" />}>
        {homes.length === 0 ? (
          <EmptyState title="No Current Home" />
        ) : (
          <div className="dw-stack">
            {homes.map(({ property, units }) => (
              <dl key={property.id} className="dw-details">
                <div>
                  <dt>Property</dt>
                  <dd>{property.name}</dd>
                </div>
                <div>
                  <dt>Unit</dt>
                  <dd>{units.map((unit) => unit.unitNumber).join(", ")}</dd>
                </div>
                <div>
                  <dt>Address</dt>
                  <dd>{formatAddress(property)}</dd>
                </div>
              </dl>
            ))}
          </div>
        )}
      </Card>
      {visits.length > 0 ? (
        <Card title="Upcoming Visits" icon={<CalendarDays size={16} aria-hidden="true" />}>
          <ul className="dw-list">
            {visits.map((visit) => (
              <li key={visit.id} className="dw-between">
                <span className="dw-stack-sm">
                  <strong>{formatWindow(visit.startsAt, visit.endsAt, context.organization.timezone)}</strong>
                  <Link href={`${base}/requests/${visit.requestId}`}>{visit.requestTitle}</Link>
                </span>
                <AppointmentResponseBadge response={visit.tenantResponse} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {requestCounts ? (
        <OpenRequestsCard
          requests={requests}
          total={requestCounts.open}
          requestsPath={`${base}/requests`}
          timezone={context.organization.timezone}
          showProperty={homes.length > 1}
        />
      ) : null}
    </>
  );
}
