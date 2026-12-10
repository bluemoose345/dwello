import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Archive, ArchiveRestore, ClipboardList, Star, StarOff } from "lucide-react";
import { setConversationFlagAction } from "@/app/o/[orgSlug]/message-actions";
import { ReplyForm } from "@/components/messaging/MessageForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { CONVERSATION_KIND_LABELS } from "@/modules/messaging/labels";
import { getConversation } from "@/modules/messaging/service";

function FlagButton({ slug, portal, conversationId, flag, on, label, icon }: { slug: string; portal: Portal; conversationId: string; flag: "archived" | "starred"; on: boolean; label: string; icon: ReactNode }) {
  return (
    <form action={setConversationFlagAction}>
      <input type="hidden" name="orgSlug" value={slug} />
      <input type="hidden" name="portal" value={portal} />
      <input type="hidden" name="conversationId" value={conversationId} />
      <input type="hidden" name="flag" value={flag} />
      <input type="hidden" name="on" value={String(on)} />
      <button type="submit" className="dw-button dw-button--secondary dw-button--small">
        {icon}
        {label}
      </button>
    </form>
  );
}

/** One conversation: its messages oldest first, a reply box, and star and archive for the reader. */
export async function ConversationScreen({ slug, portal, conversationId }: { slug: string; portal: Portal; conversationId: string }) {
  const { context } = await requirePortal(slug, portal);
  const conversation = await inWorkspace(context, (tx) => getConversation(tx, context, portal, conversationId));
  if (!conversation) notFound();
  const base = portalBase(slug, portal);
  const staff = portal === "manager";
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  const flag = { slug, portal, conversationId: conversation.id };
  const place = conversation.unitNumber ? `${conversation.propertyName}, Unit ${conversation.unitNumber}` : conversation.propertyName;

  const thread = (
    <Card>
      <div className="dw-stack">
        <ol className="dw-messages" aria-label="Messages">
          {conversation.messages.map((message, index) => (
            <li key={message.id} className={message.mine ? "dw-message dw-message--mine" : "dw-message"}>
              <span className="dw-message__meta">
                {message.mine ? "You" : (message.senderName ?? "Former Member")} · {when.format(message.sentAt)}
              </span>
              <div className="dw-message__body">{message.body}</div>
              {conversation.seen && index === conversation.messages.length - 1 ? <span className="dw-message__seen">Seen</span> : null}
            </li>
          ))}
        </ol>
        {conversation.canSend ? (
          <>
            <hr className="dw-divider" />
            <ReplyForm orgSlug={slug} portal={portal} conversationId={conversation.id} />
          </>
        ) : null}
      </div>
    </Card>
  );

  return (
    <>
      <PageHeader
        title={conversation.subject}
        breadcrumbs={[{ label: portal === "tenant" ? "My Home" : "Dashboard", href: base }, { label: "Messages", href: `${base}/messages` }, { label: conversation.subject }]}
        actions={
          <span className="dw-inline">
            {staff ? <Badge tone={conversation.kind === "internal" ? "warning" : "outline"}>{CONVERSATION_KIND_LABELS[conversation.kind]}</Badge> : null}
            <FlagButton
              {...flag}
              flag="starred"
              on={!conversation.starred}
              label={conversation.starred ? "Unstar" : "Star"}
              icon={conversation.starred ? <StarOff size={14} aria-hidden="true" /> : <Star size={14} aria-hidden="true" />}
            />
            <FlagButton
              {...flag}
              flag="archived"
              on={!conversation.archived}
              label={conversation.archived ? "Restore" : "Archive"}
              icon={conversation.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
            />
          </span>
        }
      />
      {staff ? (
        <div className="dw-grid dw-grid--main-aside">
          {thread}
          <Card title="Details" icon={<ClipboardList size={16} aria-hidden="true" />}>
            <dl className="dw-details">
              <div>
                <dt>Location</dt>
                <dd>{place}</dd>
              </div>
              {conversation.household ? (
                <div>
                  <dt>Tenant</dt>
                  <dd>{conversation.household}</dd>
                </div>
              ) : null}
              {conversation.workOrder ? (
                <div>
                  <dt>Work Order</dt>
                  <dd>
                    <Link href={`${base}/work-orders/${conversation.workOrder.id}`}>
                      {conversation.workOrder.reference} {conversation.workOrder.title}
                    </Link>
                  </dd>
                </div>
              ) : null}
            </dl>
          </Card>
        </div>
      ) : (
        thread
      )}
    </>
  );
}
