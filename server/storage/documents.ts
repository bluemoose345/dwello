import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { MAX_DOCUMENT_BYTES } from "@/modules/documents/labels";

/**
 * Document intake (spec 11, 13.1). Only PDFs and images are accepted, checked
 * by their content rather than their name. Images are decoded and re-encoded
 * as WebP with no metadata, like photos. PDFs are kept byte for byte, but any
 * that carry scripts, launch actions, embedded files or interactive forms are
 * refused, since there is no malware scanner yet.
 */

const MAX_INPUT_PIXELS = 50_000_000;
const IMAGE_FORMATS = new Set(["jpeg", "png", "webp", "heif"]);
const RISKY_PDF_NAMES = /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|XFA|SubmitForm|ImportData|GoToE)(?=[\s/<>[\]()%{}]|$)/;

export class DocumentRejected extends Error {}

export interface ProcessedDocument {
  contentType: "application/pdf" | "image/webp";
  bytes: Buffer;
  thumb: Buffer | null;
  width: number | null;
  height: number | null;
  sha256: string;
  originalName: string | null;
}

function cleanName(name: string, extension: string): string | null {
  const trimmed = name.replace(/[\u0000-\u001f\u007f/\\"]/g, "").trim();
  if (!trimmed) return null;
  const base = trimmed.replace(/\.[^.]{1,8}$/, "").slice(0, 190) || "document";
  return `${base}.${extension}`;
}

/** True when a PDF names an action or feature that can run code or carry other files. */
export function pdfHasRiskyContent(bytes: Buffer): boolean {
  // PDF names may hex-escape characters (/J#61vaScript); decode them before matching.
  const text = bytes.toString("latin1").replace(/#([0-9a-fA-F]{2})/g, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return RISKY_PDF_NAMES.test(text);
}

export async function processDocument(input: Buffer, name = ""): Promise<ProcessedDocument> {
  if (input.byteLength === 0) throw new DocumentRejected("The file is empty.");
  if (input.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentRejected("Files must be under 4 MB.");

  if (input.subarray(0, 5).toString("latin1") === "%PDF-") {
    if (pdfHasRiskyContent(input)) throw new DocumentRejected("This PDF has scripts or attachments.");
    return {
      contentType: "application/pdf",
      bytes: input,
      thumb: null,
      width: null,
      height: null,
      sha256: createHash("sha256").update(input).digest("hex"),
      originalName: cleanName(name, "pdf"),
    };
  }

  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).format;
  } catch {
    throw new DocumentRejected("Only PDFs and images can be added.");
  }
  if (!format || !IMAGE_FORMATS.has(format)) throw new DocumentRejected("Only PDFs and images can be added.");
  try {
    const base = () => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" }).rotate().flatten({ background: "#ffffff" });
    const { data: bytes, info } = await base()
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82, effort: 5, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    const thumb = await base().resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true }).webp({ quality: 70, effort: 5 }).toBuffer();
    return {
      contentType: "image/webp",
      bytes,
      thumb,
      width: info.width,
      height: info.height,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      originalName: cleanName(name, "webp"),
    };
  } catch {
    throw new DocumentRejected("The image couldn't be read.");
  }
}

/** Reads the single file posted in a form field, or null when none was chosen. */
export async function documentFromForm(formData: FormData, field = "file"): Promise<ProcessedDocument | null> {
  const value = formData.get(field);
  if (typeof value !== "object" || value === null || !("arrayBuffer" in value) || value.size === 0) return null;
  if (value.size > MAX_DOCUMENT_BYTES) throw new DocumentRejected("Files must be under 4 MB.");
  return processDocument(Buffer.from(await value.arrayBuffer()), value.name);
}
