import type { InputHTMLAttributes } from "react";

interface CheckFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style" | "id" | "type"> {
  id: string;
  /** Title Case, as few words as possible. */
  label: string;
}

/** The single labelled checkbox (.dw-check-row) for every form. */
export function CheckField({ id, label, ...props }: CheckFieldProps) {
  return (
    <label className="dw-check-row" htmlFor={id}>
      <input id={id} type="checkbox" {...props} />
      <span>{label}</span>
    </label>
  );
}
