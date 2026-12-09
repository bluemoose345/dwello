import type { ReactNode, SelectHTMLAttributes } from "react";

interface SelectFieldProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "className" | "style" | "id"> {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}

/** The single labelled select (.dw-field + .dw-select) for every form. */
export function SelectField({ id, label, hint, children, ...selectProps }: SelectFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="dw-select" aria-describedby={hintId} {...selectProps}>
        {children}
      </select>
      {hint ? (
        <span className="dw-field__hint" id={hintId}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}
