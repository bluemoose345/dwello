/** Shrinks an image in the browser to WebP (JPEG where the browser can't write WebP) with at most `maxEdge` pixels on its longer side; the server re-checks and re-encodes it as WebP. */
export async function shrinkImage(file: File, maxEdge: number, quality: number): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  let blob = await encode("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await encode("image/jpeg");
  if (!blob) throw new Error("no blob");
  const base = file.name.replace(/\.[^.]+$/, "") || "image";
  const webp = blob.type === "image/webp";
  return new File([blob], `${base}.${webp ? "webp" : "jpg"}`, { type: webp ? "image/webp" : "image/jpeg" });
}
