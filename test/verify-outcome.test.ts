import { describe, expect, test, beforeEach } from "bun:test";
import { install, runBackupTick, verifyBackup, resetAll } from "../src/main.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

describe("verifyBackup outcome", () => {
  beforeEach(() => resetAll());
  const snapshot = () => {
    install({ bridgeId: "az-blob-bridge-1", storageAccount: "acmestore", container: "ingest", blobPrefix: "bridge/", authMode: "shared_key" as const, mode: "backup" as const });
    const header = {
      createdAtMs: 1_700_000_000_000, sourceVendor: "k9o", sourceFqn: "proj.orders",
      collectionSlug: "orders", rowCount: 2, schemaHash: "deadbeef",
    };
    return runBackupTick("az-blob-bridge-1", header, [{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }], ACTOR);
  };

  test("a matching integrity check is verified: rows_affected 0, rows read in notes, nothing written", () => {
    const tick = snapshot();
    const v = verifyBackup("az-blob-bridge-1", tick.blobName, tick.encoded, ACTOR);
    expect(v.snapshot.integrityValid).toBe(true);
    expect(v.auditRow.outcome_kind).toBe("verified");
    expect(v.auditRow.rows_affected).toBe(0);
    expect(v.auditRow.notes).toContain("rows=2");
    expect(v.auditRow.statement_hash).toBe("");
  });

  test("a mismatch is conflict_unresolved, never applied, with rows_affected 0", () => {
    const tick = snapshot();
    const v = verifyBackup("az-blob-bridge-1", tick.blobName, tick.encoded.replace("Alice", "Mallory"), ACTOR);
    expect(v.snapshot.integrityValid).toBe(false);
    expect(v.auditRow.outcome_kind).toBe("conflict_unresolved");
    expect(v.auditRow.outcome_kind).not.toBe("applied");
    expect(v.auditRow.rows_affected).toBe(0);
  });
});
