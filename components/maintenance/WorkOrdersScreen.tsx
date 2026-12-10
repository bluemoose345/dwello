import { notFound } from "next/navigation";
import { ClipboardList } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { WorkOrderTable } from "@/components/maintenance/WorkOrderTable";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere, holdsAsStaff } from "@/server/authz/policy";
import { listWorkOrders } from "@/modules/maintenance/work-orders";
import { canImportWorkOrders } from "@/modules/maintenance/work-order-import";

/** Work orders: staff in the manager portal, owners (their properties, read-only) in the landlord portal. */
export async function WorkOrdersScreen({ slug, view, portal = "manager" }: { slug: string; view?: string; portal?: "manager" | "landlord" }) {
  const { context } = await requirePortal(slug, portal);
  const owners = portal === "landlord";
  if (owners ? !holdsAnywhere(context, "work_order.view") : !holdsAsStaff(context, "work_order.view")) notFound();
  const showAll = view === "all";
  const items = await inWorkspace(context, (tx) => listWorkOrders(tx, context, { view: showAll ? "all" : "open", owners }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/work-orders`;
  return (
    <>
      <PageHeader
        title="Work Orders"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Work Orders" }]}
        actions={
          !owners && holdsAsStaff(context, "work_order.manage") ? (
            <span className="dw-inline">
              {canImportWorkOrders(context) ? (
                <ButtonLink href={`${listPath}/import`} variant="secondary">
                  Import
                </ButtonLink>
              ) : null}
              <ButtonLink href={`${listPath}/new`}>New Work Order</ButtonLink>
            </span>
          ) : undefined
        }
      />
      <TabLinks
        label="Work Order Views"
        tabs={[
          { href: listPath, label: "Open", active: !showAll },
          { href: `${listPath}?view=all`, label: "All", active: showAll },
        ]}
      />
      <Card title={`${showAll ? "All Work Orders" : "Open Work Orders"} (${items.length})`} icon={<ClipboardList size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? <EmptyState title={showAll ? "No Work Orders" : "No Open Work Orders"} /> : <WorkOrderTable workOrders={items} basePath={listPath} />}
      </Card>
    </>
  );
}
