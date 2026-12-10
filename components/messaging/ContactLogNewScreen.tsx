import { notFound } from "next/navigation";
import { PhoneCall } from "lucide-react";
import { ContactLogForm } from "@/components/messaging/ContactLogForm";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { accessBasis } from "@/server/authz/policy";
import { getRequest } from "@/modules/maintenance/requests";
import { getWorkOrder } from "@/modules/maintenance/work-orders";
import { canUseContactLog, contactLogOptions, staffOnLog } from "@/modules/messaging/contact-log";
import { messageLocations } from "@/modules/messaging/service";

function localNow(timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Adds to the contact log; from a work order or request (?workOrder= / ?request=), the place comes from it. */
export async function ContactLogNewScreen({ slug, workOrderId, requestId }: { slug: string; workOrderId?: string; requestId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canUseContactLog(context, "message.send")) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const workOrder = workOrderId ? await getWorkOrder(tx, context, workOrderId) : null;
    const found = !workOrderId && requestId ? await getRequest(tx, context, requestId) : null;
    const request = found?.basis === "staff" ? found : null;
    const record = workOrder ?? request;
    return {
      record: record ? { reference: workOrder ? workOrder.reference : null, title: record.title, propertyId: record.propertyId } : null,
      locations: record ? [] : await messageLocations(tx, context, "manager"),
      options: await contactLogOptions(tx, context),
    };
  });
  const { record, locations, options } = data;
  if ((workOrderId || requestId) && !record) notFound();
  if (record && accessBasis(context, "message.send", { kind: "property", propertyId: record.propertyId }) !== "staff") notFound();
  const organizationWide = staffOnLog(context, "message.send", null);
  const base = portalBase(slug, "manager");
  const target = workOrderId && record ? { kind: "work_order" as const, id: workOrderId } : requestId && record ? { kind: "request" as const, id: requestId } : undefined;
  const breadcrumbs = target
    ? [
        { label: "Dashboard", href: base },
        target.kind === "work_order" ? { label: "Work Orders", href: `${base}/work-orders` } : { label: "Requests", href: `${base}/requests` },
        { label: record!.reference ?? record!.title, href: `${base}/${target.kind === "work_order" ? "work-orders" : "requests"}/${target.id}` },
        { label: "Log Contact" },
      ]
    : [{ label: "Dashboard", href: base }, { label: "Contact Log", href: `${base}/messages/contacts` }, { label: "Log Contact" }];

  return (
    <>
      <PageHeader title="Log Contact" breadcrumbs={breadcrumbs} />
      <Card title={record ? [record.reference, record.title].filter(Boolean).join(" ") : "Contact"} icon={<PhoneCall size={16} aria-hidden="true" />}>
        <ContactLogForm
          orgSlug={slug}
          target={target}
          locations={locations}
          organizationWide={organizationWide}
          assignees={options.assignees}
          contacts={options.contacts}
          now={localNow(context.organization.timezone)}
        />
      </Card>
    </>
  );
}
