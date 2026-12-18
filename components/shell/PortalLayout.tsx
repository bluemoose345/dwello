import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";
import type { NavItem } from "@/components/shell/SidebarNav";
import { navCounts } from "@/components/shell/nav-counts";
import { canSwitchWorkspace, requirePortal } from "@/server/auth/workspace";
import { PORTALS, type Portal } from "@/server/authz/catalog";
import { can, holdsAnywhere, holdsAsStaff, type AccessContext } from "@/server/authz/policy";
import { canUseMessages } from "@/modules/messaging/service";
import { canViewAutomation } from "@/modules/automation/service";
import { canViewReports } from "@/modules/reports/service";
import { canViewAssets } from "@/modules/assets/service";
import { canViewPreventive } from "@/modules/preventive/service";
import { canViewInspections } from "@/modules/inspections/service";
import { canExportWorkspace } from "@/server/backup/export";
import { canViewQuoteRequests } from "@/modules/finance/contractor-work";
import { canViewRent } from "@/modules/rent/service";

export function portalBase(slug: string, portal: Portal): string {
  return `/o/${slug}/${PORTALS[portal].path}`;
}

/**
 * Navigation per portal. Items appear here only once their screens exist, and
 * only for people who may open them (the screens check again).
 */
async function navFor(slug: string, portal: Portal, context: AccessContext): Promise<NavItem[]> {
  const base = portalBase(slug, portal);
  const counts = await navCounts(context, portal);
  const requests: NavItem[] = holdsAnywhere(context, "request.view")
    ? [{ href: `${base}/requests`, label: "Requests", icon: "requests", matchPrefix: true, count: counts.requests, countKey: "requests", countUnit: "New" }]
    : [];
  const notifications: NavItem = {
    href: `${base}/notifications`,
    label: "Notifications",
    icon: "notifications",
    count: counts.notifications,
    countKey: "notifications",
    countUnit: "Unread",
  };
  const approvals: NavItem[] = holdsAnywhere(context, "approval.view")
    ? [{ href: `${base}/approvals`, label: "Approvals", icon: "approvals", matchPrefix: true, count: counts.approvals, countKey: "approvals", countUnit: "Pending" }]
    : [];
  const invoices: NavItem[] = holdsAnywhere(context, "invoice.view")
    ? [{ href: `${base}/invoices`, label: "Invoices", icon: "invoices", matchPrefix: true, count: counts.invoices, countKey: "invoices", countUnit: "To Verify" }]
    : [];
  const budgets: NavItem[] = holdsAnywhere(context, "budget.view") ? [{ href: `${base}/budgets`, label: "Budgets", icon: "budgets", matchPrefix: true }] : [];
  const reports: NavItem[] = (portal === "manager" || portal === "landlord") && canViewReports(context, portal) ? [{ href: `${base}/reports`, label: "Reports", icon: "reports" }] : [];
  const assets: NavItem[] = (portal === "manager" || portal === "landlord") && canViewAssets(context, portal) ? [{ href: `${base}/assets`, label: "Assets", icon: "assets", matchPrefix: true }] : [];
  if ((portal === "manager" || portal === "landlord") && canViewPreventive(context, portal)) {
    assets.push({ href: `${base}/preventive`, label: "Maintenance", icon: "preventive", matchPrefix: true });
  }
  const inspections: NavItem[] = canViewInspections(context, portal) ? [{ href: `${base}/inspections`, label: "Inspections", icon: "inspections", matchPrefix: true }] : [];
  if (portal !== "tenant") assets.push(...inspections);
  const documents: NavItem[] = (portal === "manager" ? holdsAsStaff(context, "document.view") : holdsAnywhere(context, "document.view"))
    ? [{ href: `${base}/documents`, label: "Documents", icon: "documents", matchPrefix: true }]
    : [];
  const messages: NavItem[] = canUseMessages(context, portal)
    ? [{ href: `${base}/messages`, label: "Messages", icon: "messages", matchPrefix: true, count: counts.messages, countKey: "messages", countUnit: "Unread" }]
    : [];
  switch (portal) {
    case "manager":
      return [
        { href: base, label: "Dashboard", icon: "dashboard" },
        ...requests,
        ...(holdsAsStaff(context, "work_order.view")
          ? [
              { href: `${base}/work-orders`, label: "Work Orders", icon: "work-orders" as const, matchPrefix: true },
              { href: `${base}/schedule`, label: "Schedule", icon: "schedule" as const, count: counts.schedule, countKey: "schedule" as const, countUnit: "New Time Requested" },
            ]
          : []),
        ...messages,
        ...approvals,
        ...invoices,
        ...budgets,
        ...(canViewRent(context) ? [{ href: `${base}/rent`, label: "Rent", icon: "rent" as const }] : []),
        ...documents,
        ...(holdsAsStaff(context, "contractor.view")
          ? [{ href: `${base}/contractors`, label: "Contractors", icon: "contractors" as const, matchPrefix: true }]
          : []),
        { href: `${base}/properties`, label: "Properties", icon: "properties", matchPrefix: true },
        ...assets,
        ...(can(context, "membership.view") ? [{ href: `${base}/people`, label: "People", icon: "people" as const }] : []),
        ...reports,
        ...(canViewAutomation(context) ? [{ href: `${base}/automation`, label: "Automation", icon: "automation" as const }] : []),
        ...(canExportWorkspace(context)
          ? [
              { href: `${base}/backup`, label: "Backup", icon: "backup" as const },
              { href: `${base}/data`, label: "Data", icon: "data" as const, matchPrefix: true },
            ]
          : []),
        notifications,
      ];
    case "landlord":
      return [
        { href: base, label: "Dashboard", icon: "dashboard" },
        ...requests,
        ...(holdsAnywhere(context, "work_order.view") ? [{ href: `${base}/work-orders`, label: "Work Orders", icon: "work-orders" as const, matchPrefix: true }] : []),
        ...messages,
        ...approvals,
        ...invoices,
        ...budgets,
        ...reports,
        ...documents,
        { href: `${base}/properties`, label: "My Properties", icon: "properties", matchPrefix: true },
        ...assets,
        notifications,
      ];
    case "tenant":
      return [{ href: base, label: "My Home", icon: "home" }, ...requests, ...inspections, ...messages, ...documents, notifications];
    case "contractor":
      return [
        { href: base, label: "Jobs", icon: "work-orders", alsoMatch: `${base}/jobs` },
        ...(canViewQuoteRequests(context) ? [{ href: `${base}/quotes`, label: "Quotes", icon: "quotes" as const, matchPrefix: true }] : []),
        notifications,
      ];
  }
}

/** Shared layout for every portal: checks access (default deny) and renders the one app shell. */
export async function PortalLayout({ slug, portal, children }: { slug: string; portal: Portal; children: ReactNode }) {
  const access = await requirePortal(slug, portal);
  return (
    <AppShell
      userName={access.displayName}
      photoUrl={access.photoUrl}
      roleLabel={access.roleLabel}
      workspaceName={access.context.organization.name}
      portalLabel={PORTALS[portal].label}
      nav={await navFor(slug, portal, access.context)}
      countsUrl={`/o/${slug}/nav-counts?portal=${portal}`}
      canSwitch={await canSwitchWorkspace(access.context)}
      accountHref={`${portalBase(slug, portal)}/account`}
    >
      {children}
    </AppShell>
  );
}
