import { notFound } from "next/navigation";
import { DoorOpen, Building2, Files, KeyRound, Users } from "lucide-react";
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
import { propertyPeople, type TenantView } from "@/modules/portfolio/people";
import { AddTenantForm, ChangeOwnerForm, MoveOutButton } from "@/components/portfolio/PropertyPeopleForms";
import { Disclosure } from "@/components/ui/Disclosure";
import { formatPhone } from "@/server/format/phone";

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
    const people = property && portal === "manager" ? await propertyPeople(tx, context, propertyId) : null;
    return { property, units, limits, documents, people };
  });
  const { property, units, limits, documents, people } = data;
  if (!property || property.basis === "occupant" || !units) notFound();

  const base = portalBase(slug, portal);
  const occupied = units.filter((unit) => unit.occupied).length;
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  const formatDate = (iso: string | null) => (iso ? dateFormat.format(new Date(`${iso}T00:00:00Z`)) : "–");
  const contact = (person: { email: string | null; phone: string | null }) => [formatPhone(person.phone), person.email].filter(Boolean).join(" · ");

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
      {people ? (
        <div className="dw-grid dw-grid--2">
          <Card title={people.owners.length > 1 ? `Owners (${people.owners.length})` : "Owner"} icon={<KeyRound size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              {people.owners.length === 0 ? (
                <EmptyState title="No Owner" />
              ) : (
                <dl className="dw-details">
                  {people.owners.map((owner) => (
                    <div key={owner.ownershipId}>
                      <dt>Since {formatDate(owner.startsOn)}</dt>
                      <dd>
                        <span className="dw-table__primary">{owner.name}</span>
                        {contact(owner) ? <span className="dw-table__secondary">{contact(owner)}</span> : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {people.canChangeOwner && (people.parties.length > 0 || people.canAddParty) ? (
                <Disclosure label={people.owners.length === 0 ? "Add Owner" : "Change Owner"}>
                  <ChangeOwnerForm orgSlug={slug} propertyId={property.id} parties={people.parties} canAdd={people.canAddParty} today={people.today} />
                </Disclosure>
              ) : null}
            </div>
          </Card>
          <Card title={`Tenants (${people.tenants.length})`} icon={<Users size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              {people.tenants.length === 0 ? (
                <EmptyState title="No Tenants" />
              ) : (
                <DataTable<TenantView>
                  caption="Tenants"
                  rows={people.tenants}
                  rowKey={(tenant) => tenant.memberId}
                  columns={[
                    {
                      key: "name",
                      header: "Name",
                      render: (tenant) => (
                        <div>
                          <span className="dw-table__primary">{tenant.name}</span>
                          {contact(tenant) ? <span className="dw-table__secondary">{contact(tenant)}</span> : null}
                        </div>
                      ),
                    },
                    { key: "unit", header: "Unit", render: (tenant) => tenant.unitNumber },
                    {
                      key: "dates",
                      header: "Dates",
                      render: (tenant) => (tenant.movesOut ? `${formatDate(tenant.movedIn)} – ${formatDate(tenant.movesOut)}` : `${formatDate(tenant.movedIn)} –`),
                    },
                    ...(people.canManageTenants
                      ? [
                          {
                            key: "actions",
                            header: "Actions",
                            align: "right" as const,
                            render: (tenant: TenantView) => (
                              <MoveOutButton orgSlug={slug} propertyId={property.id} memberId={tenant.memberId} name={tenant.name} today={people.today} />
                            ),
                          },
                        ]
                      : []),
                  ]}
                />
              )}
              {people.canManageTenants && people.units.length > 0 && (people.parties.length > 0 || people.canAddParty) ? (
                <Disclosure label="Add Tenant">
                  <AddTenantForm orgSlug={slug} propertyId={property.id} units={people.units} parties={people.parties} canAdd={people.canAddParty} today={people.today} />
                </Disclosure>
              ) : null}
            </div>
          </Card>
        </div>
      ) : null}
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
