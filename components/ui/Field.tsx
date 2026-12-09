import type { InputHTMLAttributes, ReactNode } from "react";

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "style" | "id"> {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
}

/** The single labelled text input (.dw-field + .dw-input) for every form. */
export function Field({ id, label, hint, ...inputProps }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="dw-input" aria-describedby={hintId} {...inputProps} />
      {hint ? (
        <span className="dw-field__hint" id={hintId}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}
