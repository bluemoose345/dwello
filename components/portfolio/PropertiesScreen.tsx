import { Building2 } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PropertyTable } from "@/components/portfolio/PropertyTable";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { listProperties, type PropertyView } from "@/modules/portfolio/service";

/** Property list shared by the manager and landlord portals. */
export async function PropertiesScreen({ slug, portal }: { slug: string; portal: Portal }) {
  const { context } = await requirePortal(slug, portal);
  const page = await inWorkspace(context, (tx) => listProperties(tx, context, { limit: 100 }));
  const items = page.items.filter((item): item is PropertyView => item.basis !== "occupant");
  const base = portalBase(slug, portal);

  return (
    <>
      <PageHeader
        title={portal === "landlord" ? "My properties" : "Properties"}
        subtitle={portal === "landlord" ? "Properties you own, with their units." : "Properties, buildings and units in your portfolio."}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Properties" }]}
      />
      <Card title={`${items.length} ${items.length === 1 ? "property" : "properties"}`} icon={<Building2 size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title="No properties to show">
            {portal === "landlord"
              ? "No properties are recorded as owned by you in this workspace."
              : "No properties are assigned to you yet."}
          </EmptyState>
        ) : (
          <PropertyTable properties={items} basePath={`${base}/properties`} />
        )}
      </Card>
    </>
  );
}
