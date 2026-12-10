"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { ArrowLeftRight, LogOut } from "lucide-react";
import { signOut } from "@/app/sign-in/actions";

export interface AccountMenuProps {
  name: string;
  role: string;
  initials: string;
  canSwitch: boolean;
  /** "dw-account dw-account--topbar" (wide screens) or "dw-account dw-account--sidebar" (phones). */
  className: string;
}

/** The signed-in person's avatar, top right; opens Switch Workspace (when there is another) and Sign Out. */
export function AccountMenu({ name, role, initials, canSwitch, className }: AccountMenuProps) {
  const ref = useRef<HTMLDetailsElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const menu = ref.current;
      if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
    };
    const onKey = (event: KeyboardEvent) => {
      const menu = ref.current;
      if (event.key !== "Escape" || !menu?.open) return;
      menu.open = false;
      menu.querySelector("summary")?.focus();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <details ref={ref} className={className}>
      <summary className="dw-account__button" aria-label="Account">
        <span className="dw-avatar" aria-hidden="true">
          {initials}
        </span>
      </summary>
      <div className="dw-account__menu">
        <div className="dw-account__who">
          <span className="dw-account__name">{name}</span>
          <span className="dw-account__role">{role}</span>
        </div>
        {canSwitch ? (
          <Link href="/workspaces" className="dw-account__item">
            <ArrowLeftRight size={16} aria-hidden="true" />
            Switch Workspace
          </Link>
        ) : null}
        <form action={signOut}>
          <button type="submit" className="dw-account__item">
            <LogOut size={16} aria-hidden="true" />
            Sign Out
          </button>
        </form>
      </div>
    </details>
  );
}
