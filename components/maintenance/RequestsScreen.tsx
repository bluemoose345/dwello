import { Wrench } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { RequestTable } from "@/components/maintenance/RequestTable";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { listRequests, requestTargets } from "@/modules/maintenance/requests";

/** Request list shared by every portal: open requests by default, or all of them. */
export async function RequestsScreen({ slug, portal, view }: { slug: string; portal: Portal; view?: string }) {
  const { context } = await requirePortal(slug, portal);
  const showAll = view === "all";
  const { items, canCreate } = await inWorkspace(context, async (tx) => ({
    items: await listRequests(tx, context, { view: showAll ? "all" : "open" }),
    canCreate: portal !== "landlord" && (await requestTargets(tx, context, portal === "manager" ? "staff" : "occupant")).length > 0,
  }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/requests`;

  return (
    <>
      <PageHeader
        title="Requests"
        breadcrumbs={[{ label: portal === "tenant" ? "My Home" : "Dashboard", href: base }, { label: "Requests" }]}
        actions={canCreate ? <ButtonLink href={`${listPath}/new`}>{portal === "tenant" ? "Report Problem" : "New Request"}</ButtonLink> : undefined}
      />
      <TabLinks
        label="Request Views"
        tabs={[
          { href: listPath, label: "Open", active: !showAll },
          { href: `${listPath}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card title={`${showAll ? "All Requests" : "Open Requests"} (${items.length})`} icon={<Wrench size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={showAll ? "No Requests" : "No Open Requests"} />
        ) : (
          <RequestTable requests={items} basePath={listPath} timezone={context.organization.timezone} showProperty={portal !== "tenant" || new Set(items.map((item) => item.propertyId)).size > 1} />
        )}
      </Card>
    </>
  );
}
