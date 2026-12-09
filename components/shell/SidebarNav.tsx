"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, House, LayoutDashboard, Users, type LucideIcon } from "lucide-react";

export type NavIcon = "dashboard" | "properties" | "home" | "people";

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  properties: Building2,
  home: House,
  people: Users,
};

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** Match nested routes (e.g. a property detail page highlights Properties). */
  matchPrefix?: boolean;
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
          </Link>
        );
      })}
    </nav>
  );
}
