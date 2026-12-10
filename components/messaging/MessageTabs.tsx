import { TabLinks } from "@/components/ui/TabLinks";

export type MessageTab = "inbox" | "starred" | "archived" | "contacts" | "follow-ups";

/** Views of the messages screen; staff also get the contact log and its follow-ups. */
export function MessageTabs({ base, active, contactLog }: { base: string; active: MessageTab; contactLog: boolean }) {
  const listPath = `${base}/messages`;
  const tabs = [
    { href: listPath, label: "Inbox", active: active === "inbox" },
    { href: `${listPath}?view=starred`, label: "Starred", active: active === "starred" },
    { href: `${listPath}?view=archived`, label: "Archived", active: active === "archived" },
  ];
  if (contactLog) {
    tabs.push(
      { href: `${listPath}/contacts`, label: "Contact Log", active: active === "contacts" },
      { href: `${listPath}/contacts?view=follow-ups`, label: "Follow Ups", active: active === "follow-ups" },
    );
  }
  return <TabLinks label="Message Views" tabs={tabs} />;
}
