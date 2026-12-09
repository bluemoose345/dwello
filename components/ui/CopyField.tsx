"use client";

import { useId, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

/**
 * A read-only value with a copy button (.dw-copy), used for invitation links.
 * If the browser blocks clipboard access, the text is selected so the person
 * can copy it with the keyboard instead.
 */
export function CopyField({ label, value }: { label: string; value: string }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      input.current?.select();
      setStatus("manual");
    }
  }

  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <div className="dw-copy">
        <input
          ref={input}
          id={id}
          className="dw-input dw-copy__value"
          value={value}
          readOnly
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button type="button" className="dw-button dw-button--secondary" onClick={copy}>
          {status === "copied" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          {status === "copied" ? "Copied" : "Copy link"}
        </button>
      </div>
      <span className="dw-field__hint" role="status">
        {status === "manual" ? "Your browser blocked copying. The link is selected: press Ctrl+C (or ⌘C on a Mac)." : null}
      </span>
    </div>
  );
}
