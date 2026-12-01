import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";

// The listing states only what the surface-only bridge does: it moves datasets to and from an Azure Blob Storage container.
const REMOVED_CLAIMS = ["SAS", "Event Grid", "event-grid", "Managed Identity", "container/blob CRUD", "container CRUD", "blob CRUD", "chunked upload", "server-side copy", "Pathmaker", "immutable", "soft-delete", "versioning"];

function listingText(): string {
  const m = manifest as unknown as { description: string; listing: Record<string, unknown> };
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { description: string };
  return [m.description, pkg.description, ...Object.values(m.listing).flatMap((v) => (Array.isArray(v) ? v : [v])).map(String)].join("\n");
}

describe("listing text", () => {
  test("tagline is at most 64 characters", () => {
    expect((manifest.listing as unknown as { tagline: string }).tagline.length).toBeLessThanOrEqual(64);
  });
  for (const claim of REMOVED_CLAIMS) {
    test(`does not claim: ${claim}`, () => {
      expect(listingText().toLowerCase()).not.toContain(claim.toLowerCase());
    });
  }
});
