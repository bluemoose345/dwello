import type { TextareaHTMLAttributes } from "react";

interface TextAreaFieldProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className" | "style" | "id"> {
  id: string;
  /** Title Case, as few words as possible. Fields carry no hint text (docs/ui-copy.md). */
  label: string;
}

/** The single labelled multi-line input (.dw-field + .dw-textarea) for every form. */
export function TextAreaField({ id, label, ...props }: TextAreaFieldProps) {
  return (
    <div className="dw-field">
      <label className="dw-field__label" htmlFor={id}>
        {label}
      </label>
      <textarea id={id} className="dw-textarea" {...props} />
    </div>
  );
}
