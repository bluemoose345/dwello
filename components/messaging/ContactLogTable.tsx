import Link from "next/link";
import { completeFollowUpAction } from "@/app/o/[orgSlug]/message-actions";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import { CONTACT_CHANNEL_LABELS, CONTACT_DIRECTION_LABELS } from "@/modules/messaging/labels";
import type { ContactLogEntry } from "@/modules/messaging/contact-log";

/** Contact log entries: when and how, who with, what was said and any follow-up. */
export function ContactLogTable({ orgSlug, entries, basePath, timezone }: { orgSlug: string; entries: ContactLogEntry[]; basePath: string; timezone: string }) {
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  return (
    <DataTable<ContactLogEntry>
      caption="Contact Log"
      rows={entries}
      rowKey={(entry) => entry.id}
      columns={[
        {
          key: "when",
          header: "When",
          render: (entry) => (
            <>
              <span className="dw-table__primary dw-nowrap">{when.format(entry.occurredAt)}</span>
              <span className="dw-table__secondary">
                {CONTACT_CHANNEL_LABELS[entry.channel]} · {CONTACT_DIRECTION_LABELS[entry.direction]}
              </span>
            </>
          ),
        },
        {
          key: "contact",
          header: "Contact",
          render: (entry) => (
            <>
              <span className="dw-table__primary">{entry.contactName}</span>
              <span className="dw-table__secondary">
                {[entry.propertyName, entry.unitNumber].filter(Boolean).join(" · ") || "Organization"}
                {entry.workOrder ? (
                  <>
                    {" · "}
                    <Link href={`${basePath}/work-orders/${entry.workOrder.id}`}>{entry.workOrder.reference}</Link>
                  </>
                ) : null}
                {entry.request ? (
                  <>
                    {" · "}
                    <Link href={`${basePath}/requests/${entry.request.id}`}>{entry.request.reference}</Link>
                  </>
                ) : null}
              </span>
            </>
          ),
        },
        {
          key: "summary",
          header: "Summary",
          render: (entry) => (
            <>
              <span className="dw-table__text">{entry.summary}</span>
              {entry.outcome ? <span className="dw-table__secondary">{entry.outcome}</span> : null}
            </>
          ),
        },
        {
          key: "followUp",
          header: "Follow Up",
          render: (entry) =>
            entry.followUpOn ? (
              <>
                <span className="dw-inline">
                  <span className="dw-nowrap">{formatDay(entry.followUpOn)}</span>
                  {entry.followUpDone ? <Badge tone="success">Done</Badge> : entry.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                </span>
                {entry.followUpUserName ? <span className="dw-table__secondary">{entry.followUpUserName}</span> : null}
                {entry.canComplete ? (
                  <form action={completeFollowUpAction} className="dw-mt-2">
                    <input type="hidden" name="orgSlug" value={orgSlug} />
                    <input type="hidden" name="entryId" value={entry.id} />
                    <button type="submit" className="dw-button dw-button--secondary dw-button--small">
                      Mark Done
                    </button>
                  </form>
                ) : null}
              </>
            ) : (
              "–"
            ),
        },
      ]}
    />
  );
}
