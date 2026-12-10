"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Camera, X } from "lucide-react";
import { Alert } from "@/components/ui/Alert";

const MAX_EDGE = 1600;
const QUALITY = 0.8;

/** Shrinks a photo in the browser so uploads stay small; the server re-checks and re-encodes it. */
async function shrink(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
  if (!blob) throw new Error("no blob");
  const base = file.name.replace(/\.[^.]+$/, "") || "photo";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
}

/**
 * Photo chooser for a form: opens the camera or photo library on phones,
 * shows previews and posts the shrunk copies in the form field `name`.
 */
export function PhotoPicker({
  id,
  name = "photos",
  label = "Photos",
  max = 6,
  onCountChange,
}: {
  id: string;
  name?: string;
  /** null hides the label when a card heading already names the field. */
  label?: string | null;
  max?: number;
  onCountChange?: (count: number) => void;
}) {
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  // Keep the hidden form field in step with the chosen photos.
  useEffect(() => {
    if (!field.current) return;
    const transfer = new DataTransfer();
    for (const photo of photos) transfer.items.add(photo.file);
    field.current.files = transfer.files;
    onCountChange?.(photos.length);
  }, [photos, onCountChange]);

  useEffect(() => () => photos.forEach((photo) => URL.revokeObjectURL(photo.url)), [photos]);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = [...(event.target.files ?? [])];
    event.target.value = "";
    if (chosen.length === 0) return;
    setError(null);
    setBusy(true);
    const added: { file: File; url: string }[] = [];
    for (const file of chosen.slice(0, Math.max(0, max - photos.length))) {
      try {
        const small = await shrink(file);
        added.push({ file: small, url: URL.createObjectURL(small) });
      } catch {
        setError("A photo couldn't be read.");
      }
    }
    if (chosen.length > max - photos.length) setError(`Up to ${max} photos.`);
    setPhotos((current) => [...current, ...added]);
    setBusy(false);
  }

  return (
    <div className="dw-field">
      {label ? (
        <span className="dw-field__label" id={`${id}-label`}>
          {label}
        </span>
      ) : null}
      <input ref={field} type="file" name={name} multiple hidden tabIndex={-1} aria-hidden="true" />
      {photos.length > 0 ? (
        <div className="dw-photo-grid" aria-label={label ?? "Chosen Photos"}>
          {photos.map((photo, index) => (
            <div key={photo.url} className="dw-photo dw-photo--removable">
              {/* eslint-disable-next-line @next/next/no-img-element -- local preview of a chosen file */}
              <img src={photo.url} alt={`Photo ${index + 1}`} />
              <button
                type="button"
                className="dw-photo__remove"
                aria-label={`Remove Photo ${index + 1}`}
                onClick={() => setPhotos((current) => current.filter((entry) => entry.url !== photo.url))}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {photos.length < max ? (
        <label className="dw-button dw-button--secondary dw-button--small dw-upload" htmlFor={id}>
          <Camera size={15} aria-hidden="true" />
          {busy ? "Adding…" : "Add Photos"}
          <input id={id} className="dw-upload__input" type="file" accept="image/*" multiple onChange={choose} disabled={busy} />
        </label>
      ) : null}
      {error ? <Alert tone="danger">{error}</Alert> : null}
    </div>
  );
}
