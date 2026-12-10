import { notFound } from "next/navigation";
import { DoorOpen, Building2, Files } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { formatAddress } from "@/components/portfolio/PropertyTable";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { listDocuments, staffOn } from "@/modules/documents/service";
import type { Portal } from "@/server/authz/catalog";
import { getProperty, listUnits, type UnitView } from "@/modules/portfolio/service";
import { LimitsCard } from "@/components/finance/LimitsCard";
import { propertyLimits } from "@/modules/finance/approvals";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OPERATIONAL_LABELS: Record<string, string> = {
  operational: "Operational",
  under_maintenance: "Under Maintenance",
  offline: "Offline",
};

/** Property detail shared by the manager and landlord portals. */
export async function PropertyDetailScreen({ slug, portal, propertyId }: { slug: string; portal: Portal; propertyId: string }) {
  if (!UUID_PATTERN.test(propertyId)) notFound();
  const { context } = await requirePortal(slug, portal);
  const data = await inWorkspace(context, async (tx) => {
    const property = await getProperty(tx, context, propertyId);
    const units = property ? await listUnits(tx, context, propertyId) : null;
    const limits = property && property.basis !== "occupant" ? await propertyLimits(tx, context, propertyId) : null;
    const documents =
      property && property.basis !== "occupant" ? await listDocuments(tx, context, { viewer: portal === "manager" ? "staff" : "owners", propertyId }) : [];
    return { property, units, limits, documents };
  });
  const { property, units, limits, documents } = data;
  if (!property || property.basis === "occupant" || !units) notFound();

  const base = portalBase(slug, portal);
  const occupied = units.filter((unit) => unit.occupied).length;

  return (
    <>
      <PageHeader
        title={property.name}
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: portal === "landlord" ? "My Properties" : "Properties", href: `${base}/properties` },
          { label: property.reference },
        ]}
      />
      <Card title="Details" icon={<Building2 size={16} aria-hidden="true" />}>
        <dl className="dw-details">
          <div>
            <dt>Address</dt>
            <dd>{formatAddress(property)}</dd>
          </div>
          <div>
            <dt>Reference</dt>
            <dd>{property.reference}</dd>
          </div>
          <div>
            <dt>Type</dt>
            <dd>{property.propertyTypeLabel}</dd>
          </div>
          <div>
            <dt>Year Built</dt>
            <dd>{property.yearBuilt ?? "–"}</dd>
          </div>
          <div>
            <dt>Units</dt>
            <dd className="dw-number">{units.length}</dd>
          </div>
          <div>
            <dt>Occupied</dt>
            <dd className="dw-number">
              {occupied} of {units.length}
            </dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>
              <Badge tone={property.status === "active" ? "success" : "neutral"}>{property.status === "active" ? "Active" : "Inactive"}</Badge>
            </dd>
          </div>
        </dl>
      </Card>
      <Card title="Units" icon={<DoorOpen size={16} aria-hidden="true" />} padded={units.length === 0}>
        {units.length === 0 ? (
          <EmptyState title="No Units" />
        ) : (
          <DataTable<UnitView>
            caption="Units"
            rows={units}
            rowKey={(unit) => unit.id}
            columns={[
              { key: "unit", header: "Unit", render: (unit) => <span className="dw-table__primary">{unit.unitNumber}</span> },
              { key: "bedrooms", header: "Bedrooms", align: "right", render: (unit) => unit.bedrooms ?? "–" },
              { key: "bathrooms", header: "Bathrooms", align: "right", render: (unit) => unit.bathrooms ?? "–" },
              {
                key: "occupancy",
                header: "Occupancy",
                render: (unit) => <Badge tone={unit.occupied ? "info" : "outline"}>{unit.occupied ? "Occupied" : "Vacant"}</Badge>,
              },
              {
                key: "status",
                header: "Condition",
                render: (unit) => (
                  <Badge tone={unit.operationalStatus === "operational" ? "success" : "warning"}>
                    {OPERATIONAL_LABELS[unit.operationalStatus] ?? unit.operationalStatus}
                  </Badge>
                ),
              },
            ]}
          />
        )}
      </Card>
      {documents.length > 0 || (portal === "manager" && staffOn(context, "document.manage", property.id)) ? (
        <Card
          title={`Documents (${documents.length})`}
          icon={<Files size={16} aria-hidden="true" />}
          padded={documents.length === 0}
          actions={
            portal === "manager" && staffOn(context, "document.manage", property.id) ? (
              <ButtonLink href={`${base}/documents/new?location=p:${property.id}`} variant="secondary" size="small">
                Upload
              </ButtonLink>
            ) : undefined
          }
        >
          {documents.length === 0 ? (
            <EmptyState title="No Documents" />
          ) : (
            <DocumentTable
              orgSlug={slug}
              items={documents}
              detailPath={portal === "manager" ? `${base}/documents` : undefined}
              showProperty={false}
              timezone={context.organization.timezone}
            />
          )}
        </Card>
      ) : null}
      {limits ? <LimitsCard orgSlug={slug} portal={portal === "landlord" ? "landlord" : "manager"} propertyId={property.id} limits={limits} currency={context.organization.currency} /> : null}
    </>
  );
}
