import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeftRight, LogOut } from "lucide-react";
import { signOut } from "@/app/sign-in/actions";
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
  roleLabel: string;
  workspaceName: string;
  portalLabel: string;
  nav: NavItem[];
  /** Where the nav badges are re-read from after navigating. */
  countsUrl?: string;
  children: ReactNode;
}

/**
 * The one application shell for every portal: navy sidebar, sticky topbar and
 * page area, all from styles.css. Portals differ only in the nav items passed in.
 */
export function AppShell({ userName, roleLabel, workspaceName, portalLabel, nav, countsUrl, children }: AppShellProps) {
  return (
    <div className="dw-app">
      <a className="dw-skip-link" href="#main-content">
        Skip to Content
      </a>
      <div className="dw-shell">
        <aside className="dw-sidebar">
          <Brand />
          <div className="dw-user">
            <span className="dw-user__avatar" aria-hidden="true">
              {initials(userName)}
            </span>
            <span className="dw-user__meta">
              <span className="dw-user__name">{userName}</span>
              <span className="dw-user__role">{roleLabel}</span>
            </span>
          </div>
          <SidebarNav items={nav} label={`${portalLabel} Navigation`} countsUrl={countsUrl} />
          <div className="dw-sidebar__footer dw-nav">
            <Link href="/workspaces" className="dw-nav__link">
              <span className="dw-nav__icon" aria-hidden="true">
                <ArrowLeftRight size={18} />
              </span>
              <span className="dw-nav__label">Switch Workspace</span>
            </Link>
            <form action={signOut}>
              <button type="submit" className="dw-nav__link dw-nav__link--button">
                <span className="dw-nav__icon" aria-hidden="true">
                  <LogOut size={18} />
                </span>
                <span className="dw-nav__label">Sign Out</span>
              </button>
            </form>
          </div>
        </aside>
        <main className="dw-main" id="main-content" tabIndex={-1}>
          <div className="dw-topbar">
            <div className="dw-workspace-label">
              <span className="dw-workspace-label__name">{workspaceName}</span>
              <span className="dw-workspace-label__portal">{portalLabel} Portal</span>
            </div>
            <div className="dw-topbar__actions">
              <Link href="/workspaces" className="dw-button dw-button--secondary dw-button--small">
                <ArrowLeftRight size={14} aria-hidden="true" />
                Switch Workspace
              </Link>
            </div>
          </div>
          <div className="dw-page">{children}</div>
        </main>
      </div>
    </div>
  );
}
