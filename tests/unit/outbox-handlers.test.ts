/** Every event the app writes to the outbox has a worker handler, so none is dead-lettered for lack of one. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HANDLERS } from "@/worker/handlers";

const ROOT = join(__dirname, "..", "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

describe("outbox handlers", () => {
  it("cover every enqueued event type", () => {
    const types = new Set<string>();
    for (const file of [...sources(join(ROOT, "modules")), ...sources(join(ROOT, "server"))]) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/enqueueEvent\(tx,\s*\{[^}]*?eventType:\s*"([^"]+)"/g)) types.add(match[1]!);
      // Helpers that wrap enqueueEvent take the type as a literal argument or a named constant.
      for (const match of text.matchAll(/outbox\(tx,\s*context,\s*"([^"]+)"/g)) types.add(match[1]!);
      for (const match of text.matchAll(/"(maintenance\.appointment\.[a-z_]+)"/g)) types.add(match[1]!);
    }
    expect(types.size).toBeGreaterThan(0);
    const missing = [...types].filter((type) => !HANDLERS[type]);
    expect(missing).toEqual([]);
  });
});
