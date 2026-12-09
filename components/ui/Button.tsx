import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "quiet" | "danger";
type Size = "default" | "small";

function classes(variant: Variant, size: Size, iconOnly?: boolean) {
  return [
    "dw-button",
    variant === "primary" ? null : `dw-button--${variant}`,
    size === "small" ? "dw-button--small" : null,
    iconOnly ? "dw-button--icon" : null,
  ]
    .filter(Boolean)
    .join(" ");
}

interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "style"> {
  variant?: Variant;
  size?: Size;
  iconOnly?: boolean;
}

export function Button({ variant = "primary", size = "default", iconOnly, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={classes(variant, size, iconOnly)} {...props} />;
}

export function ButtonLink({
  href,
  variant = "primary",
  size = "default",
  children,
}: {
  href: string;
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={classes(variant, size)}>
      {children}
    </Link>
  );
}
