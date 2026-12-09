import Link from "next/link";
import type { ReactNode } from "react";

export interface Crumb {
  label: string;
  href?: string;
}

/** Page title, breadcrumbs and actions. No subtitle: screens carry no explanatory text (docs/ui-copy.md). */
export function PageHeader({ title, breadcrumbs, actions }: { title: string; breadcrumbs?: Crumb[]; actions?: ReactNode }) {
  return (
    <header className="dw-page-header">
      <div className="dw-page-header__content">
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <nav aria-label="Breadcrumb" className="dw-breadcrumbs">
            {breadcrumbs.map((crumb, index) => (
              <span key={`${crumb.label}-${index}`} className="dw-inline">
                {crumb.href ? <Link href={crumb.href}>{crumb.label}</Link> : <span aria-current="page">{crumb.label}</span>}
                {index < breadcrumbs.length - 1 ? <span aria-hidden="true">/</span> : null}
              </span>
            ))}
          </nav>
        ) : null}
        <h1 className="dw-page-title">{title}</h1>
      </div>
      {actions ? <div className="dw-page-header__actions">{actions}</div> : null}
    </header>
  );
}
