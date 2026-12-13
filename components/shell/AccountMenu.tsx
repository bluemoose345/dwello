"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { startTransition, useActionState, useEffect, useRef, useState, type ChangeEvent } from "react";
import { ArrowLeftRight, Camera, ChevronsUpDown, LogOut, Trash2, UserCog } from "lucide-react";
import { removeProfilePhotoAction, saveProfilePhotoAction, type ProfilePhotoState } from "@/app/account/actions";
import { signOut } from "@/app/sign-in/actions";
import { shrinkImage } from "@/components/ui/shrink-image";

/** Requests over Vercel's 4.5 MB body limit fail, so large originals are shrunk in the browser first. */
const MAX_ORIGINAL_BYTES = 4 * 1024 * 1024;

export interface AccountMenuProps {
  name: string;
  role: string;
  initials: string;
  photoUrl: string | null;
  canSwitch: boolean;
  workspaceName: string;
  portalLabel: string;
  accountHref?: string | null;
}

/**
 * The signed-in person's photo, name and role at the foot of the sidebar (just the
 * photo beside the brand on phones); opens photo changes, Account, Switch Workspace
 * (when there is another) and Sign Out. People who can switch also see the
 * workspace and portal at the top of the menu.
 */
export function AccountMenu({ name, role, initials, photoUrl, canSwitch, workspaceName, portalLabel, accountHref = null }: AccountMenuProps) {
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
    <details ref={ref} className="dw-account">
      <summary className="dw-account__button" aria-label="Account">
        <span className="dw-avatar" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- a few-KB WebP served from our own authenticated route */}
          {photoUrl ? <img className="dw-avatar__img" src={photoUrl} alt="" width={38} height={38} /> : initials}
        </span>
        <span className="dw-account__label" aria-hidden="true">
          <span className="dw-account__name">{name}</span>
          <span className="dw-account__role">{role}</span>
        </span>
        <ChevronsUpDown className="dw-account__chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="dw-account__menu">
        <div className={canSwitch ? "dw-account__who dw-account__who--switch" : "dw-account__who"}>
          <span className="dw-account__me">
            <span className="dw-account__name">{name}</span>
            <span className="dw-account__role">{role}</span>
          </span>
          {canSwitch ? (
            <span className="dw-account__where">
              <span className="dw-account__workspace">{workspaceName}</span>
              <span className="dw-account__portal">{portalLabel} Portal</span>
            </span>
          ) : null}
        </div>
        <ProfilePhotoItems hasPhoto={photoUrl !== null} />
        {accountHref ? (
          <Link href={accountHref} className="dw-account__item">
            <UserCog size={16} aria-hidden="true" />
            Account
          </Link>
        ) : null}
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

/** Add, change or remove the profile photo; choosing a file saves it at once (the server makes the small WebP). */
function ProfilePhotoItems({ hasPhoto }: { hasPhoto: boolean }) {
  const [state, action, pending] = useActionState<ProfilePhotoState, FormData>(saveProfilePhotoAction, {});
  const [busy, setBusy] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const working = busy || pending;
  const error = pickError ?? state.error;

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPickError(null);
    setBusy(true);
    let upload: File = file;
    try {
      upload = await shrinkImage(file, 512, 0.85);
    } catch {
      // Not readable here (or not a photo): the server decides.
    }
    setBusy(false);
    if (upload.size > MAX_ORIGINAL_BYTES) {
      setPickError("Photos must be under 4 MB.");
      return;
    }
    const data = new FormData();
    data.set("photo", upload);
    startTransition(() => action(data));
  }

  return (
    <>
      <div>
        <label className="dw-account__item" aria-disabled={working}>
          <Camera size={16} aria-hidden="true" />
          {working ? "Saving…" : hasPhoto ? "Change Photo" : "Add Photo"}
          <input type="file" name="photo" accept="image/*" className="dw-visually-hidden" disabled={working} onChange={choose} />
        </label>
        {error ? (
          <span className="dw-account__error" role="alert">
            {error}
          </span>
        ) : null}
      </div>
      {hasPhoto ? (
        <form action={removeProfilePhotoAction}>
          <button type="submit" className="dw-account__item">
            <Trash2 size={16} aria-hidden="true" />
            Remove Photo
          </button>
        </form>
      ) : null}
    </>
  );
}
