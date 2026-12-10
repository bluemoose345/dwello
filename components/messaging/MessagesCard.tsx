import { MessageSquare } from "lucide-react";
import { ConversationList } from "@/components/messaging/ConversationList";
import { portalBase } from "@/components/shell/PortalLayout";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { ConversationListItem } from "@/modules/messaging/service";

/** Conversations about one work order (manager portal), with a link to start another. */
export function MessagesCard({ orgSlug, workOrderId, items, canStart, timezone }: { orgSlug: string; workOrderId: string; items: ConversationListItem[]; canStart: boolean; timezone: string }) {
  if (items.length === 0 && !canStart) return null;
  const base = `${portalBase(orgSlug, "manager")}/messages`;
  return (
    <Card
      title={`Messages (${items.length})`}
      icon={<MessageSquare size={16} aria-hidden="true" />}
      actions={
        canStart ? (
          <ButtonLink href={`${base}/new?workOrder=${workOrderId}`} variant="secondary" size="small">
            New Message
          </ButtonLink>
        ) : undefined
      }
      padded={false}
    >
      {items.length > 0 ? <ConversationList items={items} basePath={base} staff timezone={timezone} /> : null}
    </Card>
  );
}
