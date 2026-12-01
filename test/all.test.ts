import { describe, test, expect, beforeEach } from "bun:test";
import {
  validateStorageAccount, validateContainerName, validateBlobPrefix,
  validateAzureBlobConfig, blobEndpointHost, redactAzureCredential,
  type AzureBlobConnectionConfig,
} from "../src/auth.ts";
import {
  install, uninstall, resetAll, getMode,
  blobNameToPosition, runBulkLoadTick, runBackupTick, verifyBackup,
  parseBlobSubject, materialiseEventGridEvent,
  buildSasTokenRequest, validateSasPermissions, buildServerSideCopy,
  type EventGridEnvelope,
} from "../src/main.ts";
import { getCanonicalBridgeStateDdlUp, getCanonicalBridgeStateDdlDown, ALL_BRIDGE_TABLES } from "../src/migrations.ts";
import { manifest } from "../manifest.ts";

const ACTOR = { role: "PROJECT_ADMIN", endUserId: "u-1" };

function baseConfig(over: Partial<AzureBlobConnectionConfig> = {}): Partial<AzureBlobConnectionConfig> {
  return {
    bridgeId: "az-blob-bridge-1",
    storageAccount: "acmestore",
    container: "ingest",
    blobPrefix: "bridge/",
    authMode: "shared_key",
    mode: "bulk_load",
    ...over,
  };
}

beforeEach(() => resetAll());

describe("auth validators", () => {
  test("valid storage account", () => {
    expect(() => validateStorageAccount("acmestore01")).not.toThrow();
  });
  test("rejects too short / uppercase / hyphen", () => {
    expect(() => validateStorageAccount("ab")).toThrow();
    expect(() => validateStorageAccount("AcmeStore")).toThrow();
    expect(() => validateStorageAccount("acme-store")).toThrow();
  });
  test("valid container; rejects consecutive hyphens + short", () => {
    expect(() => validateContainerName("my-ingest-1")).not.toThrow();
    expect(() => validateContainerName("a--b")).toThrow();
    expect(() => validateContainerName("ab")).toThrow();
  });
  test("blob prefix accepts empty + conservative subset", () => {
    expect(() => validateBlobPrefix("")).not.toThrow();
    expect(() => validateBlobPrefix("bridge/sub_dir/")).not.toThrow();
    expect(() => validateBlobPrefix("bad space")).toThrow();
  });
  test("config validation fills defaults + requires bridgeId", () => {
    const c: Partial<AzureBlobConnectionConfig> = {
      bridgeId: "az-blob-bridge-1",
      storageAccount: "acmestore",
      container: "ingest",
      blobPrefix: "bridge/",
    };
    validateAzureBlobConfig(c);
    expect(c.authMode).toBe("shared_key");
    expect(c.mode).toBe("bulk_load");
    expect(() => validateAzureBlobConfig(baseConfig({ bridgeId: "" }))).toThrow();
  });
  test("blobEndpointHost composes account + suffix", () => {
    const c = baseConfig() as AzureBlobConnectionConfig;
    validateAzureBlobConfig(c);
    expect(blobEndpointHost(c)).toBe("acmestore.blob.core.windows.net");
    const sov = baseConfig({ endpointSuffix: "core.chinacloudapi.cn" }) as AzureBlobConnectionConfig;
    validateAzureBlobConfig(sov);
    expect(blobEndpointHost(sov)).toBe("acmestore.blob.core.chinacloudapi.cn");
  });
  test("credential redaction masks secrets", () => {
    const r = redactAzureCredential({ client_secret: "topsecret", account_key: "abc==", tenant_id: "t1" });
    expect(r["client_secret"]).toBe("****");
    expect(r["account_key"]).toBe("****");
    expect(r["tenant_id"]).toBe("t1");
  });
});

describe("install + mode dispatch", () => {
  test("install / getMode / uninstall", () => {
    const b = install(baseConfig());
    expect(b.config.mode).toBe("bulk_load");
    expect(getMode("az-blob-bridge-1")).toBe("bulk_load");
    expect(uninstall("az-blob-bridge-1")).toBe(true);
    expect(() => getMode("az-blob-bridge-1")).toThrow();
  });
  test("position monotonic on offset", () => {
    const p0 = blobNameToPosition("reports/a.csv", 0);
    const p1 = blobNameToPosition("reports/a.csv", 5);
    expect(p1.numeric > p0.numeric).toBe(true);
    expect(p1.raw).toBe("reports/a.csv:5");
  });
});

describe("bulk_load mode", () => {
  test("parses CSV into rows", () => {
    install(baseConfig({ mode: "bulk_load" }));
    const r = runBulkLoadTick("az-blob-bridge-1", "data/in.csv", "a,b\n1,2\n3,4", "csv");
    expect(r.rows.length).toBe(2);
    expect(r.columns).toEqual(["a", "b"]);
    expect(r.format).toBe("csv");
  });
  test("mode mismatch throws", () => {
    install(baseConfig({ mode: "backup" }));
    expect(() => runBulkLoadTick("az-blob-bridge-1", "x.csv", "a\n1", "csv")).toThrow();
  });
});

describe("backup mode", () => {
  test("encodes snapshot + emits audit row + verify round-trips", () => {
    install(baseConfig({ mode: "backup" }));
    const header = {
      createdAtMs: 1_700_000_000_000,
      sourceVendor: "k9o",
      sourceFqn: "proj.orders",
      collectionSlug: "orders",
      rowCount: 2,
      schemaHash: "deadbeef",
    };
    const rows = [{ id: 1, total: 9.99 }, { id: 2, total: 4.5 }];
    const res = runBackupTick("az-blob-bridge-1", header, rows, ACTOR);
    expect(res.byteSize).toBeGreaterThan(0);
    expect(res.blobName).toContain("orders");
    expect(res.auditRow.op).toBe("backup");
    expect(res.outcome.kind).toBe("built");

    const v = verifyBackup("az-blob-bridge-1", res.blobName, res.encoded, ACTOR);
    expect(v.snapshot.integrityValid).toBe(true);
    expect(v.snapshot.rows.length).toBe(2);
    expect(v.auditRow.op).toBe("verify");
  });
});

describe("Event Grid materialisation", () => {
  test("parseBlobSubject extracts container + blob", () => {
    const s = "/blobServices/default/containers/ingest/blobs/reports/2026-05.csv";
    expect(parseBlobSubject(s)).toEqual({ container: "ingest", blobName: "reports/2026-05.csv" });
    expect(() => parseBlobSubject("/garbage")).toThrow();
  });
  test("validation event echoes validationResponse", () => {
    install(baseConfig());
    const env: EventGridEnvelope = {
      eventType: "Microsoft.EventGrid.SubscriptionValidationEvent",
      id: "v1",
      data: { validationCode: "ABC-123" },
    };
    const r = materialiseEventGridEvent("az-blob-bridge-1", env, ACTOR);
    expect(r.kind).toBe("validation");
    if (r.kind === "validation") expect(r.validationResponse).toBe("ABC-123");
  });
  test("blob-created event materialises trigger + audit", () => {
    install(baseConfig());
    const env: EventGridEnvelope = {
      eventType: "Microsoft.Storage.BlobCreated",
      id: "e1",
      subject: "/blobServices/default/containers/ingest/blobs/in/file.csv",
      data: { url: "https://acmestore.blob.core.windows.net/ingest/in/file.csv" },
    };
    const r = materialiseEventGridEvent("az-blob-bridge-1", env, ACTOR);
    expect(r.kind).toBe("blob-event");
    if (r.kind === "blob-event") {
      expect(r.container).toBe("ingest");
      expect(r.blobName).toBe("in/file.csv");
      expect(r.triggerPayload.event).toBe("Microsoft.Storage.BlobCreated");
      expect(r.auditRow.op).toBe("blob_created");
    }
  });
});

describe("SAS + copy descriptors", () => {
  test("SAS descriptor for a blob", () => {
    const c = baseConfig() as AzureBlobConnectionConfig;
    validateAzureBlobConfig(c);
    const d = buildSasTokenRequest(c, { container: "ingest", blob: "x.csv", permissions: "r", ttlMinutes: 30 }, 1_700_000_000_000);
    expect(d.canonicalResource).toBe("/acmestore/ingest/x.csv");
    expect(d.signedResource).toBe("b");
    expect(d.signedPermissions).toBe("r");
    expect(d.signedExpiry).toMatch(/Z$/);
  });
  test("SAS descriptor for a container (no blob)", () => {
    const c = baseConfig() as AzureBlobConnectionConfig;
    validateAzureBlobConfig(c);
    const d = buildSasTokenRequest(c, { container: "ingest", permissions: "rl", ttlMinutes: 60 });
    expect(d.signedResource).toBe("c");
    expect(d.canonicalResource).toBe("/acmestore/ingest");
  });
  test("SAS rejects bad permissions + ttl", () => {
    const c = baseConfig() as AzureBlobConnectionConfig;
    validateAzureBlobConfig(c);
    expect(() => validateSasPermissions("zz")).toThrow();
    expect(() => buildSasTokenRequest(c, { container: "ingest", permissions: "r", ttlMinutes: 0 })).toThrow();
    expect(() => buildSasTokenRequest(c, { container: "ingest", permissions: "r", ttlMinutes: 999999 })).toThrow();
  });
  test("server-side copy descriptor", () => {
    const c = baseConfig() as AzureBlobConnectionConfig;
    validateAzureBlobConfig(c);
    const cp = buildServerSideCopy(c, "https://acmestore.blob.core.windows.net/staging/in.csv", "archive", "in.csv");
    expect(cp.copySource).toContain("staging/in.csv");
    expect(cp.destination).toBe("acmestore/archive/in.csv");
    expect(() => buildServerSideCopy(c, "not a url", "archive", "x")).toThrow();
  });
});

describe("manifest contract", () => {
  test("identity + canonical fields", () => {
    expect(manifest.slug).toBe("azure-blob-storage-bridge");
    expect(manifest.version).toBe("1.0.3");
    expect(manifest.manifest_version).toBe(1);
    expect((manifest.publisher as Record<string, unknown>)["verified"]).toBeUndefined();
    expect(manifest.static_files).toBeUndefined(); // surface-only: ships the canonical empty bundle, so no static_files
  });
  test("free → no pricing; no storage surface/delegate (customer's own bucket); egress via @binding", () => {
    expect(manifest.pricing).toBeUndefined();
    expect((manifest.surfaces as Record<string, unknown>)["storage"]).toBeUndefined();
    expect(manifest.permissions.find((p) => (p.domain as string) === "storage")).toBeUndefined();
    const egress = manifest.permissions.find((p) => p.domain === "egress");
    expect(egress?.action).toBe("fetch");
    expect(egress?.qualifier).toBe("@binding");
  });
  test("no webhooks grant and no webhookIngress (surface-only release: no extension code, no handler)", () => {
    expect(manifest.permissions.find((p) => p.domain === "webhooks")).toBeUndefined();
    expect(manifest.webhookIngress).toBeUndefined();
  });
  test("attribution + feature flags; no runtime_api (a platform driver runs the bridge)", () => {
    expect(manifest.attribution?.function_category).toBe("data-bridge");
    expect(manifest.feature_flags?.length).toBe(4);
    expect(manifest.surfaces.runtime_api).toBeNull();
    expect(manifest.surfaces.console).toBeNull();
  });
});

describe("migrations", () => {
  test("emits canonical bridge-state DDL up + down", () => {
    const up = getCanonicalBridgeStateDdlUp();
    const down = getCanonicalBridgeStateDdlDown();
    expect(up.length).toBeGreaterThan(0);
    expect(down.length).toBeGreaterThan(0);
    expect(ALL_BRIDGE_TABLES.length).toBe(5);
  });
});
