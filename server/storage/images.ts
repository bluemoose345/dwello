import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";

/**
 * Photo intake (spec 16): every upload is decoded and re-encoded on the
 * server. Only real JPEG, PNG, WebP or HEIC images pass; the stored copy is a
 * fresh WebP with no metadata (no GPS location, camera serials or embedded
 * payloads), turned upright and capped at 1600 px, plus a small preview.
 * WebP keeps photos sharp at a fraction of a JPEG's size.
 */

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const MAX_PHOTOS_PER_UPLOAD = 6;
/** Longest side of a stored photo; plenty for any screen. */
export const PHOTO_EDGE = 1600;
const MAX_INPUT_PIXELS = 50_000_000;
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp", "heif"]);

export class PhotoRejected extends Error {}

export interface ProcessedPhoto {
  full: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  sha256: string;
  originalName: string | null;
}

function cleanName(name: string): string | null {
  const trimmed = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200);
  return trimmed || null;
}

export async function processPhoto(input: Buffer, name = ""): Promise<ProcessedPhoto> {
  if (input.byteLength === 0) throw new PhotoRejected("A photo is empty.");
  if (input.byteLength > MAX_PHOTO_BYTES) throw new PhotoRejected("Photos must be under 8 MB.");
  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).format;
  } catch {
    throw new PhotoRejected("Only photos can be added.");
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) throw new PhotoRejected("Only photos can be added.");

  try {
    const base = () => sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" }).rotate().flatten({ background: "#ffffff" });
    const { data: full, info } = await base()
      .resize({ width: PHOTO_EDGE, height: PHOTO_EDGE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80, effort: 5, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    const thumb = await base().resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true }).webp({ quality: 70, effort: 5 }).toBuffer();
    return {
      full,
      thumb,
      width: info.width,
      height: info.height,
      sha256: createHash("sha256").update(full).digest("hex"),
      originalName: cleanName(name),
    };
  } catch {
    throw new PhotoRejected("A photo couldn't be read.");
  }
}

/** Reads the photos posted in a form field and processes each one. */
export async function photosFromForm(formData: FormData, field = "photos"): Promise<ProcessedPhoto[]> {
  const uploads = formData.getAll(field).filter((value): value is File => typeof value === "object" && value !== null && "arrayBuffer" in value && value.size > 0);
  if (uploads.length > MAX_PHOTOS_PER_UPLOAD) throw new PhotoRejected(`Add up to ${MAX_PHOTOS_PER_UPLOAD} photos at a time.`);
  const processed: ProcessedPhoto[] = [];
  for (const upload of uploads) processed.push(await processPhoto(Buffer.from(await upload.arrayBuffer()), upload.name));
  return processed;
}

/** Profile photos: a 96 px WebP square (a few KB), enough for the avatar on any screen. */
export const PROFILE_PHOTO_SIZE = 96;

export async function processProfilePhoto(input: Buffer): Promise<Buffer> {
  if (input.byteLength === 0) throw new PhotoRejected("A photo is empty.");
  if (input.byteLength > MAX_PHOTO_BYTES) throw new PhotoRejected("Photos must be under 8 MB.");
  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()).format;
  } catch {
    throw new PhotoRejected("Only photos can be added.");
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) throw new PhotoRejected("Only photos can be added.");
  try {
    return await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize({ width: PROFILE_PHOTO_SIZE, height: PROFILE_PHOTO_SIZE, fit: "cover", position: sharp.strategy.attention })
      .webp({ quality: 70, effort: 6 })
      .toBuffer();
  } catch {
    throw new PhotoRejected("A photo couldn't be read.");
  }
}
