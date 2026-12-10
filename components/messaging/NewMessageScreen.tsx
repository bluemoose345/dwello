import { notFound } from "next/navigation";
import { MessageSquare } from "lucide-react";
import { NewMessageForm } from "@/components/messaging/MessageForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { accessBasis } from "@/server/authz/policy";
import { getWorkOrder } from "@/modules/maintenance/work-orders";
import { CONVERSATION_KINDS, type ConversationKind } from "@/modules/messaging/schema";
import { canUseMessages, messageLocations } from "@/modules/messaging/service";

/** Starts a conversation. Staff may come from a work order (?workOrder=), which fixes the place. */
export async function NewMessageScreen({ slug, portal, workOrderId, kind }: { slug: string; portal: Portal; workOrderId?: string; kind?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canUseMessages(context, portal, "message.send")) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const workOrder = portal === "manager" && workOrderId ? await getWorkOrder(tx, context, workOrderId) : null;
    return { workOrder, locations: workOrder ? [] : await messageLocations(tx, context, portal) };
  });
  const { workOrder, locations } = data;
  if (workOrderId && portal === "manager" && !workOrder) notFound();
  if (workOrder && accessBasis(context, "message.send", { kind: "property", propertyId: workOrder.propertyId }) !== "staff") notFound();
  if (!workOrder && locations.length === 0) notFound();
  const base = portalBase(slug, portal);
  const defaultKind = (CONVERSATION_KINDS as readonly string[]).includes(kind ?? "") ? (kind as ConversationKind) : undefined;

  return (
    <>
      <PageHeader
        title="New Message"
        breadcrumbs={
          workOrder
            ? [{ label: "Dashboard", href: base }, { label: "Work Orders", href: `${base}/work-orders` }, { label: workOrder.reference, href: `${base}/work-orders/${workOrder.id}` }, { label: "New Message" }]
            : [{ label: portal === "tenant" ? "My Home" : "Dashboard", href: base }, { label: "Messages", href: `${base}/messages` }, { label: "New Message" }]
        }
      />
      <Card title={workOrder ? `${workOrder.reference} ${workOrder.title}` : "Message"} icon={<MessageSquare size={16} aria-hidden="true" />}>
        <NewMessageForm orgSlug={slug} portal={portal} locations={locations} workOrderId={workOrder?.id} defaultKind={defaultKind} />
      </Card>
    </>
  );
}
