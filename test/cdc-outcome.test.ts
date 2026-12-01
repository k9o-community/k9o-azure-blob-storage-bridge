import { describe, expect, test, beforeEach } from "bun:test";
import { install, materialiseEventGridEvent, resetAll } from "../src/main.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

describe("Event Grid materialisation outcome", () => {
  beforeEach(() => resetAll());

  test("a consumed blob event is cdc_consumed with rows_affected 0 and the event id in notes only", () => {
    install({ bridgeId: "az-blob-bridge-1", storageAccount: "acmestore", container: "ingest", blobPrefix: "bridge/", authMode: "shared_key" as const, mode: "bulk_load" as const });
    const r = materialiseEventGridEvent("az-blob-bridge-1", {
      eventType: "Microsoft.Storage.BlobCreated",
      id: "evt-123",
      subject: "/blobServices/default/containers/ingest/blobs/in/file.csv",
      data: { url: "https://acmestore.blob.core.windows.net/ingest/in/file.csv" },
    }, ACTOR);
    expect(r.kind).toBe("blob-event");
    if (r.kind !== "blob-event") return;
    expect(r.auditRow.outcome_kind).toBe("cdc_consumed");
    expect(r.auditRow.rows_affected).toBe(0);
    expect(r.auditRow.notes).toContain("evt-123");
    expect(JSON.stringify(r.triggerPayload)).not.toContain("evt-123");
  });
});
