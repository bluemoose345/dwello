import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { PhotoRejected, processPhoto } from "@/server/storage/images";

async function jpegWithMetadata(width: number, height: number, orientation?: number) {
  let image = sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } }).jpeg();
  image = image.withExif({ IFD0: { Make: "SecretCam", Model: "Serial 12345" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "41/1 29/1 0/1" } });
  if (orientation) image = image.withMetadata({ orientation });
  return image.toBuffer();
}

describe("photo intake", () => {
  it("re-encodes as WebP with no metadata", async () => {
    const result = await processPhoto(await jpegWithMetadata(800, 600), "kitchen.jpeg");
    const meta = await sharp(result.full).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(result.full.toString("latin1")).not.toContain("SecretCam");
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.originalName).toBe("kitchen.jpeg");
    const thumb = await sharp(result.thumb).metadata();
    expect(thumb.format).toBe("webp");
    expect(thumb.width).toBeLessThanOrEqual(480);
  });

  it("turns photos upright and caps their size", async () => {
    const rotated = await processPhoto(await jpegWithMetadata(600, 400, 6));
    expect([rotated.width, rotated.height]).toEqual([400, 600]);
    const big = await processPhoto(await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#888" } }).png().toBuffer());
    expect(Math.max(big.width, big.height)).toBe(1600);
  });

  it("accepts PNG and WebP, refuses anything else", async () => {
    const png = await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    expect((await processPhoto(png)).full.subarray(8, 12).toString("latin1")).toBe("WEBP");
    const webp = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#123456" } }).webp().toBuffer();
    await expect(processPhoto(webp)).resolves.toBeTruthy();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
    await expect(processPhoto(svg)).rejects.toBeInstanceOf(PhotoRejected);
    await expect(processPhoto(Buffer.from("%PDF-1.7 not a photo"))).rejects.toBeInstanceOf(PhotoRejected);
    await expect(processPhoto(Buffer.alloc(0))).rejects.toThrow("A photo is empty.");
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).gif().toBuffer();
    await expect(processPhoto(gif)).rejects.toBeInstanceOf(PhotoRejected);
  });

  it("strips control characters and paths from names", async () => {
    const result = await processPhoto(await jpegWithMetadata(20, 20), "../../etc/\u0000passwd.jpg");
    expect(result.originalName).toBe("....etcpasswd.jpg");
  });
});
