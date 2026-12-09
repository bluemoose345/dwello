import type { ReactNode } from "react";

interface CardProps {
  title?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  highlight?: boolean;
  /** Set false when the body is a full-bleed table. */
  padded?: boolean;
  children?: ReactNode;
  as?: "section" | "article" | "div";
  labelledBy?: string;
}

/** The single card component (.dw-card) used by every portal. */
export function Card({ title, icon, actions, footer, highlight, padded = true, children, as = "section", labelledBy }: CardProps) {
  const Tag = as;
  const className = highlight ? "dw-card dw-card--highlight" : "dw-card";
  return (
    <Tag className={className} aria-labelledby={labelledBy}>
      {title || actions ? (
        <header className="dw-card__header">
          {title ? (
            <h2 className="dw-card__title" id={labelledBy}>
              {icon}
              {title}
            </h2>
          ) : null}
          {actions}
        </header>
      ) : null}
      {children == null ? null : padded ? <div className="dw-card__body">{children}</div> : children}
      {footer ? <footer className="dw-card__footer">{footer}</footer> : null}
    </Tag>
  );
}
