import { notFound } from "next/navigation";
import { ClipboardList } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { WorkOrderForm, type WorkOrderPrefill } from "@/components/maintenance/WorkOrderForm";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAsStaff } from "@/server/authz/policy";
import { getRequest } from "@/modules/maintenance/requests";
import { workOrderOptions } from "@/modules/maintenance/work-orders";

/** New work order, optionally started from a request (?request=ID), which fills in the form and links it. */
export async function NewWorkOrderScreen({ slug, requestId }: { slug: string; requestId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!holdsAsStaff(context, "work_order.manage")) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const options = await workOrderOptions(tx, context);
    const request = requestId ? await getRequest(tx, context, requestId) : null;
    return { options, request };
  });
  const { options, request } = data;
  if (options.properties.length === 0) notFound();

  const prefill: WorkOrderPrefill =
    request && request.basis === "staff" && options.properties.some((property) => property.id === request.propertyId)
      ? {
          requestId: request.id,
          propertyId: request.propertyId,
          unitId: request.unitId ?? undefined,
          category: request.category,
          priority: request.priority,
          title: request.title,
          description: request.description,
        }
      : {};
  const base = portalBase(slug, "manager");

  return (
    <>
      <PageHeader
        title="New Work Order"
        breadcrumbs={[
          { label: "Dashboard", href: base },
          ...(prefill.requestId && request
            ? [
                { label: "Requests", href: `${base}/requests` },
                { label: request.reference, href: `${base}/requests/${request.id}` },
              ]
            : [{ label: "Work Orders", href: `${base}/work-orders` }]),
          { label: "New Work Order" },
        ]}
      />
      <Card title="Work Order" icon={<ClipboardList size={16} aria-hidden="true" />}>
        <WorkOrderForm orgSlug={slug} options={options} prefill={prefill} />
      </Card>
    </>
  );
}
