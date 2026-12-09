"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, CalendarDays, ClipboardList, HardHat, House, LayoutDashboard, Users, Wrench, type LucideIcon } from "lucide-react";

export type NavIcon = "dashboard" | "properties" | "home" | "people" | "requests" | "work-orders" | "schedule" | "contractors";

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  properties: Building2,
  home: House,
  people: Users,
  requests: Wrench,
  "work-orders": ClipboardList,
  schedule: CalendarDays,
  contractors: HardHat,
};

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** Match nested routes (e.g. a property detail page highlights Properties). */
  matchPrefix?: boolean;
  /** Items waiting on this person (shown as a count badge when above zero). */
  count?: number;
  countLabel?: string;
}

export function SidebarNav({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  return (
    <nav className="dw-nav" aria-label={label}>
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active = item.matchPrefix ? pathname === item.href || pathname.startsWith(`${item.href}/`) : pathname === item.href;
        return (
          <Link key={item.href} href={item.href} className="dw-nav__link" aria-current={active ? "page" : undefined}>
            <span className="dw-nav__icon" aria-hidden="true">
              <Icon size={18} />
            </span>
            <span className="dw-nav__label">{item.label}</span>
            {item.count ? (
              <span className="dw-nav__count" aria-label={item.countLabel}>
                {item.count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
