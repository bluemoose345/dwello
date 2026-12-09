import type { InputHTMLAttributes } from "react";

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style" | "id"> {
  id: string;
  /** Title Case, as few words as possible. Fields carry no hint text (docs/ui-copy.md). */
  label: string;
}

/** The single labelled text input (.dw-field + .dw-input) for every form. */
export function Field({ id, label, ...inputProps }: FieldProps) {
  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="dw-input" {...inputProps} />
    </div>
  );
}
