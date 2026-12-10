import { PhoneCall } from "lucide-react";
import { ContactLogTable } from "@/components/messaging/ContactLogTable";
import { portalBase } from "@/components/shell/PortalLayout";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { ContactLogEntry, ContactLogTargetKind } from "@/modules/messaging/contact-log";

const PARAM: Record<ContactLogTargetKind, string> = { work_order: "workOrder", request: "request" };

/** Contact log entries about one work order or request (manager portal), with a link to add one. */
export function ContactLogCard({
  orgSlug,
  target,
  entries,
  canLog,
  timezone,
}: {
  orgSlug: string;
  target: { kind: ContactLogTargetKind; id: string };
  entries: ContactLogEntry[];
  canLog: boolean;
  timezone: string;
}) {
  if (entries.length === 0 && !canLog) return null;
  const base = portalBase(orgSlug, "manager");
  return (
    <Card
      title={`Contact Log (${entries.length})`}
      icon={<PhoneCall size={16} aria-hidden="true" />}
      actions={
        canLog ? (
          <ButtonLink href={`${base}/messages/contacts/new?${PARAM[target.kind]}=${target.id}`} variant="secondary" size="small">
            Log Contact
          </ButtonLink>
        ) : undefined
      }
      padded={false}
    >
      {entries.length > 0 ? <ContactLogTable orgSlug={orgSlug} entries={entries} basePath={base} timezone={timezone} /> : null}
    </Card>
  );
}
