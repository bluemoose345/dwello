import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";
import type { NavItem } from "@/components/shell/SidebarNav";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { PORTALS, type Portal } from "@/server/authz/catalog";
import { can, holdsAnywhere, holdsAsStaff, type AccessContext } from "@/server/authz/policy";
import { requestSummary } from "@/modules/maintenance/requests";
import { rescheduleRequestCount } from "@/modules/maintenance/appointments";

export function portalBase(slug: string, portal: Portal): string {
  return `/o/${slug}/${PORTALS[portal].path}`;
}

/**
 * Navigation per portal. Items appear here only once their screens exist, and
 * only for people who may open them (the screens check again).
 */
async function navFor(slug: string, portal: Portal, context: AccessContext): Promise<NavItem[]> {
  const base = portalBase(slug, portal);
  const seesRequests = holdsAnywhere(context, "request.view");
  // Staff see how many requests nobody has reviewed yet.
  const waiting =
    seesRequests && portal === "manager" && holdsAnywhere(context, "request.triage")
      ? (await inWorkspace(context, (tx) => requestSummary(tx, context))).unreviewed
      : 0;
  const requests: NavItem[] = seesRequests
    ? [{ href: `${base}/requests`, label: "Requests", icon: "requests", matchPrefix: true, count: waiting, countLabel: `${waiting} New` }]
    : [];
  const moveRequests =
    portal === "manager" && holdsAsStaff(context, "work_order.view") ? await inWorkspace(context, (tx) => rescheduleRequestCount(tx, context)) : 0;
  switch (portal) {
    case "manager":
      return [
        { href: base, label: "Dashboard", icon: "dashboard" },
        ...requests,
        ...(holdsAsStaff(context, "work_order.view")
          ? [
              { href: `${base}/work-orders`, label: "Work Orders", icon: "work-orders" as const, matchPrefix: true },
              { href: `${base}/schedule`, label: "Schedule", icon: "schedule" as const, count: moveRequests, countLabel: `${moveRequests} New Time Requested` },
            ]
          : []),
        ...(holdsAsStaff(context, "contractor.view")
          ? [{ href: `${base}/contractors`, label: "Contractors", icon: "contractors" as const, matchPrefix: true }]
          : []),
        { href: `${base}/properties`, label: "Properties", icon: "properties", matchPrefix: true },
        ...(can(context, "membership.view") ? [{ href: `${base}/people`, label: "People", icon: "people" as const }] : []),
      ];
    case "landlord":
      return [
        { href: base, label: "Dashboard", icon: "dashboard" },
        ...requests,
        { href: `${base}/properties`, label: "My Properties", icon: "properties", matchPrefix: true },
      ];
    case "tenant":
      return [{ href: base, label: "My Home", icon: "home" }, ...requests];
  }
}

/** Shared layout for every portal: checks access (default deny) and renders the one app shell. */
export async function PortalLayout({ slug, portal, children }: { slug: string; portal: Portal; children: ReactNode }) {
  const access = await requirePortal(slug, portal);
  return (
    <AppShell
      userName={access.displayName}
      roleLabel={access.roleLabel}
      workspaceName={access.context.organization.name}
      portalLabel={PORTALS[portal].label}
      nav={await navFor(slug, portal, access.context)}
    >
      {children}
    </AppShell>
  );
}
