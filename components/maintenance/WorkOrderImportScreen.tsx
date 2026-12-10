import { notFound } from "next/navigation";
import { FileSpreadsheet } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { WorkOrderImport } from "@/components/maintenance/WorkOrderImport";
import { Card } from "@/components/ui/Card";
import { requirePortal } from "@/server/auth/workspace";
import { canImportWorkOrders } from "@/modules/maintenance/work-order-import";

/** Administrators only: work orders from an Excel or CSV work list. */
export async function WorkOrderImportScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canImportWorkOrders(context)) notFound();
  const base = portalBase(slug, "manager");
  return (
    <>
      <PageHeader
        title="Import Work Orders"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Work Orders", href: `${base}/work-orders` }, { label: "Import" }]}
      />
      <Card title="Work List" icon={<FileSpreadsheet size={16} aria-hidden="true" />}>
        <WorkOrderImport orgSlug={slug} currency={context.organization.currency} listPath={`${base}/work-orders`} />
      </Card>
    </>
  );
}
