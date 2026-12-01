import { describe, expect, test, beforeEach } from "bun:test";
import { install, runBackupTick, resetAll } from "../src/main.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

describe("backup write-back outcome", () => {
  beforeEach(() => resetAll());

  test("a snapshot that is encoded but not uploaded is built, with no rowsAffected", () => {
    install({ bridgeId: "az-blob-bridge-1", storageAccount: "acmestore", container: "ingest", blobPrefix: "bridge/", authMode: "shared_key" as const, mode: "backup" as const });
    const header = {
      createdAtMs: 1_700_000_000_000, sourceVendor: "k9o", sourceFqn: "proj.orders",
      collectionSlug: "orders", rowCount: 2, schemaHash: "deadbeef",
    };
    const res = runBackupTick("az-blob-bridge-1", header, [{ id: 1 }, { id: 2 }], ACTOR);
    expect(res.outcome.kind).toBe("built");
    expect(res.outcome.statement).toContain("PUT");
    expect(res.outcome.rowsAffected).toBeUndefined();
    expect(res.auditRow.outcome_kind).toBe("built");
    expect(res.auditRow.rows_affected).toBe(0);
    expect(res.auditRow.notes).toContain("rows=2");
  });
});
