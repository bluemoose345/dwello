import type { Metadata } from "next";
import { House } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { formatAddress } from "@/components/portfolio/PropertyTable";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { getProperty, listUnits } from "@/modules/portfolio/service";

export const metadata: Metadata = { title: "My Home" };

export default async function TenantHome({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context } = await requirePortal(orgSlug, "tenant");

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

  return (
    <>
      <PageHeader title="My Home" />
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
    </>
  );
}
