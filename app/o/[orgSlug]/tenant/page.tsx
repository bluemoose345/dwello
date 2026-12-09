import type { Metadata } from "next";
import { House, MapPin, Phone, Wrench } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { formatAddress } from "@/components/portfolio/PropertyTable";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { getProperty, listUnits } from "@/modules/portfolio/service";

export const metadata: Metadata = { title: "My home" };

export default async function TenantHome({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context, displayName } = await requirePortal(orgSlug, "tenant");

  // Only the tenant's own current occupancy is ever loaded (relationship scope).
  const homes = await inWorkspace(context, async (tx) => {
    const propertyIds = [...new Set(context.occupiedUnits.values())];
    const result = [];
    for (const propertyId of propertyIds) {
      const property = await getProperty(tx, context, propertyId);
      const units = await listUnits(tx, context, propertyId);
      if (property && units) result.push({ property, units });
    }
    return result;
  });

  const first = homes[0];
  const subtitle = first ? `${first.property.name}, unit ${first.units.map((unit) => unit.unitNumber).join(", ")}` : undefined;

  return (
    <>
      <PageHeader title={`Welcome, ${displayName.split(" ")[0]}`} subtitle={subtitle} />
      <Alert tone="danger" title="Emergency?">
        For fire, gas leaks, flooding or anyone in danger, call 911 first. Dwello is not an emergency dispatch service.
      </Alert>
      <div className="dw-grid dw-grid--main-aside">
        <Card title="Report a problem" icon={<Wrench size={16} aria-hidden="true" />} highlight>
          <div className="dw-stack">
            <p className="dw-mt-0 dw-mb-0">
              Reporting maintenance problems with photos, tracking progress and confirming appointments arrives in Phase 2.
            </p>
            <div>
              <Button disabled aria-describedby="report-soon">
                <Wrench size={16} aria-hidden="true" />
                Report maintenance
              </Button>
              <p id="report-soon" className="dw-field__hint">
                Not available yet
              </p>
            </div>
          </div>
        </Card>
        <Card title="My home" icon={<House size={16} aria-hidden="true" />}>
          {homes.length === 0 ? (
            <EmptyState title="No current home on record">
              Your account is not linked to a current occupancy. Contact your property manager.
            </EmptyState>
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
                    <dt>
                      <MapPin size={12} aria-hidden="true" /> Address
                    </dt>
                    <dd>{formatAddress(property)}</dd>
                  </div>
                </dl>
              ))}
              <p className="dw-small dw-muted dw-mb-0">
                <Phone size={12} aria-hidden="true" /> Emergency contacts for your building will appear here.
              </p>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
