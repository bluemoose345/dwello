import { notFound } from "next/navigation";
import { MessageSquare, Search } from "lucide-react";
import { ConversationList } from "@/components/messaging/ConversationList";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { INBOX_VIEWS, canUseMessages, listConversations, type InboxView } from "@/modules/messaging/service";

const VIEW_LABELS: Record<InboxView, string> = { inbox: "Inbox", starred: "Starred", archived: "Archived" };

/** The caller's conversations in this portal: inbox, starred or archived, with search. */
export async function MessagesScreen({ slug, portal, view, search }: { slug: string; portal: Portal; view?: string; search?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canUseMessages(context, portal)) notFound();
  const current: InboxView = (INBOX_VIEWS as readonly string[]).includes(view ?? "") ? (view as InboxView) : "inbox";
  const query = search?.trim().slice(0, 100) ?? "";
  const items = await inWorkspace(context, (tx) => listConversations(tx, context, { portal, view: current, search: query }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/messages`;
  const viewPath = (target: InboxView) => (target === "inbox" ? listPath : `${listPath}?view=${target}`);

  return (
    <>
      <PageHeader
        title="Messages"
        breadcrumbs={[{ label: portal === "tenant" ? "My Home" : "Dashboard", href: base }, { label: "Messages" }]}
        actions={canUseMessages(context, portal, "message.send") ? <ButtonLink href={`${listPath}/new`}>New Message</ButtonLink> : undefined}
      />
      <div className="dw-toolbar">
        <TabLinks label="Message Views" tabs={INBOX_VIEWS.map((target) => ({ href: viewPath(target), label: VIEW_LABELS[target], active: target === current }))} />
        <form method="get" action={listPath} className="dw-search" role="search">
          {current === "inbox" ? null : <input type="hidden" name="view" value={current} />}
          <Search size={16} className="dw-search__icon" aria-hidden="true" />
          <input type="search" name="q" defaultValue={query} className="dw-input dw-input--search" aria-label="Search Messages" placeholder="Search" maxLength={100} />
        </form>
      </div>
      <Card title={`${VIEW_LABELS[current]} (${items.length})`} icon={<MessageSquare size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={query ? "No Matches" : "No Messages"} />
        ) : (
          <ConversationList items={items} basePath={listPath} staff={portal === "manager"} timezone={context.organization.timezone} />
        )}
      </Card>
    </>
  );
}
