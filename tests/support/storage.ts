import type { ObjectStore } from "@/server/storage";
import { processDocument, type ProcessedDocument } from "@/server/storage/documents";

/** In-memory private storage for tests. */
export class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Buffer>();
  async put(key: string, bytes: Buffer) {
    if (this.objects.has(key)) throw new Error("exists");
    this.objects.set(key, bytes);
  }
  async get(key: string) {
    return this.objects.get(key) ?? null;
  }
}

let copies = 0;

/** A small, distinct PDF standing in for a scanned invoice or report. */
export function testPdf(name = "Invoice.pdf"): Promise<ProcessedDocument> {
  return processDocument(Buffer.from(`%PDF-1.4\n% copy ${++copies}\n%%EOF\n`, "latin1"), name);
}
