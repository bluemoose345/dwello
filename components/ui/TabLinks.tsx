import Link from "next/link";

export interface TabLink {
  href: string;
  label: string;
  active: boolean;
}

/** Tabs that are links (.dw-tabs), so each view has its own URL. */
export function TabLinks({ label, tabs }: { label: string; tabs: TabLink[] }) {
  return (
    <nav className="dw-tabs" aria-label={label}>
      {tabs.map((tab) => (
        <Link key={tab.href} href={tab.href} className="dw-tabs__item" aria-current={tab.active ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
