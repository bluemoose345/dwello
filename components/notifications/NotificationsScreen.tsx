import { Bell } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { listNotifications } from "@/modules/notifications/service";
import { markAllNotificationsReadAction, openNotificationAction } from "@/app/o/[orgSlug]/notification-actions";

const HOME_LABEL: Record<Portal, string> = { manager: "Dashboard", landlord: "Dashboard", tenant: "My Home", contractor: "Jobs" };

/** The signed-in person's notifications in this workspace, newest first. Opening one marks it read. */
export async function NotificationsScreen({ slug, portal }: { slug: string; portal: Portal }) {
  const { context } = await requirePortal(slug, portal);
  const items = await inWorkspace(context, (tx) => listNotifications(tx, context));
  const unread = items.filter((item) => !item.read).length;
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });

  return (
    <>
      <PageHeader
        title="Notifications"
        breadcrumbs={[{ label: HOME_LABEL[portal], href: portalBase(slug, portal) }, { label: "Notifications" }]}
        actions={
          unread > 0 ? (
            <form action={markAllNotificationsReadAction}>
              <input type="hidden" name="orgSlug" value={slug} />
              <button type="submit" className="dw-button dw-button--secondary dw-button--small">
                Mark All Read
              </button>
            </form>
          ) : null
        }
      />
      <Card title={unread > 0 ? `Unread (${unread})` : "All Read"} icon={<Bell size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title="No Notifications" />
        ) : (
          <ul className="dw-notices">
            {items.map((item) => (
              <li key={item.id}>
                <form action={openNotificationAction}>
                  <input type="hidden" name="orgSlug" value={slug} />
                  <input type="hidden" name="notificationId" value={item.id} />
                  <button type="submit" className={item.read ? "dw-notice" : "dw-notice dw-notice--unread"}>
                    <span className="dw-notice__title">
                      {item.title}
                      {item.read ? null : <span className="dw-visually-hidden"> (Unread)</span>}
                    </span>
                    {item.detail ? <span className="dw-notice__detail">{item.detail}</span> : null}
                    <span className="dw-notice__time">{when.format(item.createdAt)}</span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
