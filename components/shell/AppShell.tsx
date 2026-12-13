import type { ReactNode } from "react";
import { AccountMenu } from "@/components/shell/AccountMenu";
import { Brand } from "@/components/shell/Brand";
import { SidebarNav, type NavItem } from "@/components/shell/SidebarNav";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export interface AppShellProps {
  userName: string;
  photoUrl?: string | null;
  roleLabel: string;
  workspaceName: string;
  portalLabel: string;
  nav: NavItem[];
  /** Where the nav badges are re-read from after navigating. */
  countsUrl?: string;
  /** Another portal or workspace exists; otherwise Switch Workspace is hidden. */
  canSwitch?: boolean;
  /** The person's Account page in this portal. */
  accountHref?: string | null;
  children: ReactNode;
}

/**
 * The one application shell for every portal: navy sidebar and page area, all
 * from styles.css. Portals differ only in the nav items passed in. There is no
 * top bar: the signed-in photo, name and role sit at the foot of the sidebar
 * and open the account menu; on phones the photo sits beside the brand. The
 * workspace and portal show in that menu only to people who can switch.
 */
export function AppShell({ userName, photoUrl = null, roleLabel, workspaceName, portalLabel, nav, countsUrl, canSwitch = false, accountHref = null, children }: AppShellProps) {
  return (
    <div className="dw-app">
      <a className="dw-skip-link" href="#main-content">
        Skip to Content
      </a>
      <div className="dw-shell">
        <aside className="dw-sidebar">
          <Brand />
          <SidebarNav items={nav} label={`${portalLabel} Navigation`} countsUrl={countsUrl} />
          <AccountMenu
            name={userName}
            role={roleLabel}
            initials={initials(userName)}
            photoUrl={photoUrl}
            canSwitch={canSwitch}
            workspaceName={workspaceName}
            portalLabel={portalLabel}
            accountHref={accountHref}
          />
        </aside>
        <div className="dw-main">
          <main className="dw-page" id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
