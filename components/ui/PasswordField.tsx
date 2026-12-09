"use client";

import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style" | "id" | "type"> {
  id: string;
  label: string;
}

/** A password input (.dw-field + .dw-password) with an eye button that shows or hides what was typed. */
export function PasswordField({ id, label, ...inputProps }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <div className="dw-password">
        <input id={id} className="dw-input" type={visible ? "text" : "password"} spellCheck={false} autoCapitalize="none" {...inputProps} />
        <button
          type="button"
          className="dw-password__toggle"
          aria-label={visible ? "Hide Password" : "Show Password"}
          aria-pressed={visible}
          aria-controls={id}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
