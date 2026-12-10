import { notFound } from "next/navigation";
import { PhoneCall } from "lucide-react";
import { ContactLogTable } from "@/components/messaging/ContactLogTable";
import { MessageTabs } from "@/components/messaging/MessageTabs";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canUseContactLog, listContactLog } from "@/modules/messaging/contact-log";

/** The contact log (manager portal): every entry, or open follow-ups by date. */
export async function ContactLogScreen({ slug, view }: { slug: string; view?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canUseContactLog(context)) notFound();
  const followUps = view === "follow-ups";
  const entries = await inWorkspace(context, (tx) => listContactLog(tx, context, { view: followUps ? "follow_ups" : "all" }));
  const base = portalBase(slug, "manager");
  return (
    <>
      <PageHeader
        title="Contact Log"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Messages", href: `${base}/messages` }, { label: "Contact Log" }]}
        actions={canUseContactLog(context, "message.send") ? <ButtonLink href={`${base}/messages/contacts/new`}>Log Contact</ButtonLink> : undefined}
      />
      <MessageTabs base={base} active={followUps ? "follow-ups" : "contacts"} contactLog />
      <Card title={`${followUps ? "Follow Ups" : "Contact Log"} (${entries.length})`} icon={<PhoneCall size={16} aria-hidden="true" />} padded={entries.length === 0}>
        {entries.length === 0 ? (
          <EmptyState title={followUps ? "No Follow Ups" : "No Entries"} />
        ) : (
          <ContactLogTable orgSlug={slug} entries={entries} basePath={base} timezone={context.organization.timezone} />
        )}
      </Card>
    </>
  );
}
