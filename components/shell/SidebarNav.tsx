"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AlarmClock, Archive, Banknote, BarChart3, Bell, Boxes, CalendarCheck, Building2, CalendarDays, ClipboardCheck, ClipboardList, Database, FileText, Files, HardHat, House, LayoutDashboard, MessageSquare, PiggyBank, Receipt, SearchCheck, Users, Wrench, type LucideIcon } from "lucide-react";

export type NavIcon = "dashboard" | "properties" | "home" | "people" | "requests" | "work-orders" | "schedule" | "approvals" | "invoices" | "budgets" | "documents" | "messages" | "contractors" | "reports" | "automation" | "assets" | "preventive" | "inspections" | "notifications" | "backup" | "data" | "quotes" | "rent";
type CountKey = "requests" | "schedule" | "approvals" | "invoices" | "messages" | "notifications";

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  properties: Building2,
  home: House,
  people: Users,
  requests: Wrench,
  "work-orders": ClipboardList,
  schedule: CalendarDays,
  approvals: ClipboardCheck,
  invoices: Receipt,
  budgets: PiggyBank,
  rent: Banknote,
  documents: Files,
  messages: MessageSquare,
  contractors: HardHat,
  reports: BarChart3,
  automation: AlarmClock,
  assets: Boxes,
  preventive: CalendarCheck,
  inspections: SearchCheck,
  notifications: Bell,
  backup: Archive,
  data: Database,
  quotes: FileText,
};

/** How often open tabs re-read the badges while visible. */
const POLL_MS = 120_000;

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** Match nested routes (e.g. a property detail page highlights Properties). */
  matchPrefix?: boolean;
  /** Also active under this path (e.g. a portal home whose detail pages live elsewhere). */
  alsoMatch?: string;
  /** Items waiting on this person (shown as a count badge when above zero). */
  count?: number;
  /** Which server count keeps the badge current after navigating. */
  countKey?: CountKey;
  /** Read out after the number, e.g. "Unread". */
  countUnit?: string;
}

/**
 * The portal navigation. The shared layout isn't re-rendered on every page
 * change, so badges are re-read from the server after navigating, when the
 * tab regains focus, and every couple of minutes while it is visible.
 */
export function SidebarNav({ items, label, countsUrl }: { items: NavItem[]; label: string; countsUrl?: string }) {
  const pathname = usePathname();
  const [fresh, setFresh] = useState<{ base: NavItem[]; counts: Partial<Record<CountKey, number>> } | null>(null);
  const lastPath = useRef(pathname);
  // Counts read after the server last rendered these items; a new render wins.
  const counts = fresh && fresh.base === items ? fresh.counts : {};

  useEffect(() => {
    if (!countsUrl) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(countsUrl, { cache: "no-store", headers: { accept: "application/json" } });
        if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return;
        const body = (await response.json()) as Partial<Record<CountKey, number>>;
        if (!cancelled) setFresh({ base: items, counts: body });
      } catch {
        // Offline or signed out: keep the badges as they are.
      }
    };
    if (pathname !== lastPath.current) {
      lastPath.current = pathname;
      void load();
    }
    const onFocus = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(onFocus, POLL_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [countsUrl, pathname, items]);

  return (
    <nav className="dw-nav" aria-label={label}>
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active =
          pathname === item.href || (item.matchPrefix && pathname.startsWith(`${item.href}/`)) || (item.alsoMatch !== undefined && pathname.startsWith(`${item.alsoMatch}/`));
        const count = (item.countKey ? counts[item.countKey] : undefined) ?? item.count ?? 0;
        return (
          <Link key={item.href} href={item.href} className="dw-nav__link" aria-current={active ? "page" : undefined}>
            <span className="dw-nav__icon" aria-hidden="true">
              <Icon size={18} />
            </span>
            <span className="dw-nav__label">{item.label}</span>
            {count > 0 ? (
              <span className="dw-nav__count" aria-label={item.countUnit ? `${count} ${item.countUnit}` : undefined}>
                {count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
