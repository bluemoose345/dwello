import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";
import type { NavItem } from "@/components/shell/SidebarNav";
import { requirePortal } from "@/server/auth/workspace";
import { PORTALS, type Portal } from "@/server/authz/catalog";
import { can, type AccessContext } from "@/server/authz/policy";

export function portalBase(slug: string, portal: Portal): string {
  return `/o/${slug}/${PORTALS[portal].path}`;
}

/**
 * Navigation per portal. Items appear here only once their screens exist, and
 * only for people who may open them (the screens check again).
 */
function navFor(slug: string, portal: Portal, context: AccessContext): NavItem[] {
  const base = portalBase(slug, portal);
  switch (portal) {
    case "manager":
      return [
        { href: base, label: "Dashboard", icon: "dashboard" },
        { href: `${base}/properties`, label: "Properties", icon: "properties", matchPrefix: true },
        ...(can(context, "membership.view") ? [{ href: `${base}/people`, label: "People", icon: "people" as const }] : []),
      ];
    case "landlord":
      return [
        { href: base, label: "Dashboard", icon: "dashboard" },
        { href: `${base}/properties`, label: "My Properties", icon: "properties", matchPrefix: true },
      ];
    case "tenant":
      return [{ href: base, label: "My Home", icon: "home" }];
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
      nav={navFor(slug, portal, access.context)}
    >
      {children}
    </AppShell>
  );
}
