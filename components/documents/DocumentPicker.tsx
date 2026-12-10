"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { shrinkImage } from "@/components/ui/shrink-image";
import { MAX_DOCUMENT_BYTES, formatBytes } from "@/modules/documents/labels";

/**
 * Single-file chooser for documents: PDFs as they are, images shrunk in the
 * browser first. Posts the file in the form field `name`.
 */
export function DocumentPicker({
  id,
  name = "file",
  label = "File",
  onFileChange,
}: {
  id: string;
  name?: string;
  /** null hides the label when a card heading already names the field. */
  label?: string | null;
  onFileChange?: (file: File | null) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!field.current) return;
    const transfer = new DataTransfer();
    if (file) transfer.items.add(file);
    field.current.files = transfer.files;
    onFileChange?.(file);
  }, [file, onFileChange]);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (!chosen) return;
    setError(null);
    let next = chosen;
    if (chosen.type.startsWith("image/")) {
      setBusy(true);
      try {
        next = await shrinkImage(chosen, 2400, 0.85);
      } catch {
        setBusy(false);
        setError("The image couldn't be read.");
        return;
      }
      setBusy(false);
    }
    if (next.size > MAX_DOCUMENT_BYTES) {
      setError("Files must be under 4 MB.");
      return;
    }
    setFile(next);
  }

  return (
    <div className="dw-field">
      {label ? (
        <span className="dw-field__label" id={`${id}-label`}>
          {label}
        </span>
      ) : null}
      <input ref={field} type="file" name={name} hidden tabIndex={-1} aria-hidden="true" />
      {file ? (
        <div className="dw-document">
          <span className="dw-document__icon">
            <FileText size={16} aria-hidden="true" />
          </span>
          <span className="dw-document__name">
            {file.name} <span className="dw-muted">{formatBytes(file.size)}</span>
          </span>
          <button type="button" className="dw-button dw-button--quiet dw-button--small" aria-label="Remove File" onClick={() => setFile(null)}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <label className="dw-button dw-button--secondary dw-button--small dw-upload" htmlFor={id}>
          <Paperclip size={15} aria-hidden="true" />
          {busy ? "Adding…" : "Choose File"}
          <input id={id} className="dw-upload__input" type="file" accept="application/pdf,image/*" onChange={choose} disabled={busy} />
        </label>
      )}
      {error ? <Alert tone="danger">{error}</Alert> : null}
    </div>
  );
}
