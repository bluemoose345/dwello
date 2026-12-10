import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { DocumentRejected, pdfHasRiskyContent, processDocument } from "@/server/storage/documents";
import { MAX_DOCUMENT_BYTES } from "@/modules/documents/labels";

const pdf = (body: string) => Buffer.from(`%PDF-1.7\n${body}\n%%EOF\n`, "latin1");

describe("document intake", () => {
  it("keeps a plain PDF byte for byte", async () => {
    const input = pdf("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj");
    const result = await processDocument(input, "Lease.PDF");
    expect(result.contentType).toBe("application/pdf");
    expect(result.bytes.equals(input)).toBe(true);
    expect(result.thumb).toBeNull();
    expect(result.originalName).toBe("Lease.pdf");
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses PDFs that carry scripts, launch actions or attached files, even hex-escaped", async () => {
    for (const body of ["<< /S /JavaScript /JS (app.alert(1)) >>", "<< /OpenAction << /S /Launch /F (calc.exe) >> >>", "<< /Names << /EmbeddedFiles 3 0 R >> >>", "<< /S /J#61vaScript >>"]) {
      await expect(processDocument(pdf(body))).rejects.toBeInstanceOf(DocumentRejected);
    }
    expect(pdfHasRiskyContent(pdf("<< /JSON (not a script) >>"))).toBe(false);
  });

  it("re-encodes images as WebP without metadata", async () => {
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#cc3300" } })
      .withMetadata({ exif: { IFD0: { Copyright: "secret" } } })
      .png()
      .toBuffer();
    const result = await processDocument(png, "receipt.png");
    expect(result.contentType).toBe("image/webp");
    expect(result.originalName).toBe("receipt.webp");
    expect(result.thumb).not.toBeNull();
    const metadata = await sharp(result.bytes).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.exif).toBeUndefined();
  });

  it("refuses other files, empty files and files over the limit", async () => {
    await expect(processDocument(Buffer.from("<html><script>alert(1)</script></html>"), "page.pdf")).rejects.toThrow("Only PDFs and images can be added.");
    await expect(processDocument(Buffer.alloc(0))).rejects.toThrow("The file is empty.");
    await expect(processDocument(Buffer.concat([pdf(""), Buffer.alloc(MAX_DOCUMENT_BYTES)]))).rejects.toThrow("Files must be under 4 MB.");
  });
});
