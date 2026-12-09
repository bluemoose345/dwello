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
  const title = portal === "landlord" ? "My Properties" : "Properties";

  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: title }]}
      />
      <Card title={`${title} (${items.length})`} icon={<Building2 size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title="No Properties" />
        ) : (
          <PropertyTable properties={items} basePath={`${base}/properties`} />
        )}
      </Card>
    </>
  );
}
