import type { ReactNode, SelectHTMLAttributes } from "react";

interface SelectFieldProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "className" | "style" | "id"> {
  id: string;
  /** Title Case, as few words as possible. Fields carry no hint text (docs/ui-copy.md). */
  label: string;
  children: ReactNode;
}

/** The single labelled select (.dw-field + .dw-select) for every form. */
export function SelectField({ id, label, children, ...selectProps }: SelectFieldProps) {
  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="dw-select" {...selectProps}>
        {children}
      </select>
    </div>
  );
}
