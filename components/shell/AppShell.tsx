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
 * The one application shell for every portal: navy sidebar, sticky topbar and
 * page area, all from styles.css. Portals differ only in the nav items passed in.
 * The account menu sits top right with the signed-in name and role beside the
 * photo: in the topbar on wide screens, in the navy header on phones. The
 * workspace and portal show only to people who can switch between them.
 */
export function AppShell({ userName, photoUrl = null, roleLabel, workspaceName, portalLabel, nav, countsUrl, canSwitch = false, accountHref = null, children }: AppShellProps) {
  const account = { name: userName, role: roleLabel, initials: initials(userName), photoUrl, canSwitch, accountHref };
  return (
    <div className="dw-app">
      <a className="dw-skip-link" href="#main-content">
        Skip to Content
      </a>
      <div className="dw-shell">
        <aside className="dw-sidebar">
          <div className="dw-sidebar__top">
            <Brand />
            <AccountMenu {...account} className="dw-account dw-account--sidebar" />
          </div>
          <SidebarNav items={nav} label={`${portalLabel} Navigation`} countsUrl={countsUrl} />
        </aside>
        <div className="dw-main">
          <header className="dw-topbar">
            {canSwitch ? (
              <div className="dw-workspace-label">
                <span className="dw-workspace-label__name">{workspaceName}</span>
                <span className="dw-workspace-label__portal">{portalLabel} Portal</span>
              </div>
            ) : null}
            <AccountMenu {...account} className="dw-account dw-account--topbar" />
          </header>
          <main className="dw-page" id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
