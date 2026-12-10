import Link from "next/link";
import { Star } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { CONVERSATION_KIND_LABELS } from "@/modules/messaging/labels";
import type { ConversationListItem } from "@/modules/messaging/service";

/** Conversations, newest first; unread ones are marked and bold. Staff also see who each one is with. */
export function ConversationList({ items, basePath, staff, timezone }: { items: ConversationListItem[]; basePath: string; staff: boolean; timezone: string }) {
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  return (
    <ul className="dw-notices">
      {items.map((item) => {
        const place = [item.propertyName, item.unitNumber, item.household].filter(Boolean).join(" · ");
        return (
          <li key={item.id}>
            <Link href={`${basePath}/${item.id}`} className={item.unread ? "dw-notice dw-notice--unread" : "dw-notice"}>
              <span className="dw-notice__title">
                {item.starred ? <Star size={13} className="dw-notice__star" aria-label="Starred" /> : null}
                {item.subject}
                {item.unread ? <span className="dw-visually-hidden"> (Unread)</span> : null}
                {staff ? (
                  <>
                    {" "}
                    <Badge tone={item.kind === "internal" ? "warning" : "outline"}>{CONVERSATION_KIND_LABELS[item.kind]}</Badge>
                  </>
                ) : null}
              </span>
              {staff ? <span className="dw-notice__detail">{place}</span> : null}
              {item.lastMessage ? (
                <span className="dw-notice__detail dw-truncate">
                  {item.lastSenderName ? `${item.lastSenderName}: ` : ""}
                  {item.lastMessage}
                </span>
              ) : null}
              <span className="dw-notice__time">{when.format(item.lastMessageAt)}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
