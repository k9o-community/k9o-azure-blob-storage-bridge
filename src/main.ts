/**
 * k9o-azure-blob-storage-bridge — Azure-native object-store connector (orchestration tier).
 *
 * This module is the orchestration
 * layer: it validates config, dispatches modes, tracks position, shapes
 * canonical request descriptors, materialises inbound Event Grid events, and
 * builds audit-ledger rows. Actual byte I/O against the Azure Storage REST API
 * (signed with the platform-held credential) is performed by the gateway
 * driver — this module never holds the secret nor performs network calls.
 *
 * Mode dispatcher:
 *   - bulk_load: parse blobs fetched from a container into Stack documents via
 *     the shared parsers in src/shared.
 *   - backup: encode K9O collections to Azure blobs in k9o-backup-v1 format.
 *
 * Azure-specific surfaces: Event Grid blob-lifecycle event materialisation
 * (validation-handshake echo + BlobCreated/Deleted/Renamed → trigger + audit),
 * SAS token request shaping (V-signing inputs; signing done gateway-side with
 * the account key), and server-side copy descriptor (x-ms-copy-source).
 */

import {
  type Position,
  parseByFormat, type FileFormat, type ParsedRow, type ParseResult, type ParseOptions,
  encodeBackupSnapshot, decodeBackupSnapshot, type BackupHeader, type BackupSnapshot,
  buildAuditLedgerRow, type AuditLedgerRow, type WriteOutcome,
} from "./shared/index.ts";
import {
  type AzureBlobConnectionConfig, type Mode,
  validateAzureBlobConfig, redactAzureCredential,
} from "./auth.ts";

export type InstalledBridge = {
  config: AzureBlobConnectionConfig;
  lastConfirmedPosition: Position;
};

const installed = new Map<string, InstalledBridge>();

export function install(config: Partial<AzureBlobConnectionConfig>): InstalledBridge {
  validateAzureBlobConfig(config);
  const bridge: InstalledBridge = {
    config,
    lastConfirmedPosition: { kind: "azure-blob-offset", raw: "", numeric: 0n },
  };
  installed.set(config.bridgeId, bridge);
  return bridge;
}

export function uninstall(bridgeId: string): boolean {
  return installed.delete(bridgeId);
}

export function resetAll(): void {
  installed.clear();
}

export function getMode(bridgeId: string): Mode {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  return bridge.config.mode;
}

/**
 * blobNameToPosition — pack (blob name + row offset) into a Position.
 * Composite ordering: hash the blob-name tail (entropy) in the high bits,
 * row offset in the low 32 bits. Caller persists (name, offset) for true resume.
 */
export function blobNameToPosition(blobName: string, rowOffset: number): Position {
  let h = 0n;
  const tail = blobName.slice(-16);
  for (let i = 0; i < tail.length; i++) {
    h = ((h << 5n) - h + BigInt(tail.charCodeAt(i))) & 0xFFFFFFFFn;
  }
  const numeric = (h << 32n) | BigInt(rowOffset);
  return { kind: "azure-blob-offset", raw: `${blobName}:${rowOffset}`, numeric };
}

// --- bulk_load + backup modes -----------------

export type BulkLoadTickResult = {
  rows: ParsedRow[];
  columns: string[];
  truncated: boolean;
  position: Position;
  format: FileFormat;
};

export function runBulkLoadTick(
  bridgeId: string, blobName: string, content: string | Uint8Array, format: FileFormat,
  opts: ParseOptions = {},
): BulkLoadTickResult {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  if (bridge.config.mode !== "bulk_load") {
    throw new Error(`bridge "${bridgeId}" is in mode "${bridge.config.mode}"; expected "bulk_load"`);
  }
  const result: ParseResult = parseByFormat(format, content, opts);
  const position = blobNameToPosition(blobName, result.rows.length);
  if (position.numeric > bridge.lastConfirmedPosition.numeric) {
    bridge.lastConfirmedPosition = position;
  }
  return { rows: result.rows, columns: result.columns, truncated: result.truncated, position, format };
}

export type BackupTickResult = {
  encoded: string;
  blobName: string;
  byteSize: number;
  position: Position;
  outcome: WriteOutcome;
  auditRow: AuditLedgerRow;
};

export function runBackupTick(
  bridgeId: string, header: Omit<BackupHeader, "format">, rows: readonly Record<string, unknown>[],
  actor: { role: string; endUserId: string },
): BackupTickResult {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  if (bridge.config.mode !== "backup") {
    throw new Error(`bridge "${bridgeId}" is in mode "${bridge.config.mode}"; expected "backup"`);
  }
  const encoded = encodeBackupSnapshot(header, rows);
  const blobName = `${bridge.config.blobPrefix.replace(/\/$/, "")}/${header.collectionSlug}/snapshot-${header.createdAtMs}.k9o-backup-v1`;
  const position = blobNameToPosition(blobName, rows.length);
  if (position.numeric > bridge.lastConfirmedPosition.numeric) {
    bridge.lastConfirmedPosition = position;
  }
  const outcome: WriteOutcome = { kind: "built", statement: `AZ PUT ${blobName}` };
  const auditRow = buildAuditLedgerRow(
    bridgeId, header.sourceFqn, "backup", outcome, "stack_won",
    actor, { vendorPosition: position.raw, notes: `bytes=${encoded.length} rows=${rows.length}` },
  );
  return { encoded, blobName, byteSize: encoded.length, position, outcome, auditRow };
}

export function verifyBackup(
  bridgeId: string, blobName: string, encodedContent: string,
  actor: { role: string; endUserId: string },
): { snapshot: BackupSnapshot; auditRow: AuditLedgerRow } {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);
  const snapshot = decodeBackupSnapshot(encodedContent);
  // Nothing is written: a match is "verified", a mismatch stays "conflict_unresolved".
  // Neither carries rows_affected; the rows read are in `notes`.
  const outcome: WriteOutcome = snapshot.integrityValid
    ? { kind: "verified", reason: "integrity hash matched" }
    : { kind: "conflict_unresolved", reason: "integrity hash MISMATCH" };
  const auditRow = buildAuditLedgerRow(
    bridgeId, snapshot.header.sourceFqn, "verify", outcome,
    snapshot.integrityValid ? "stack_won" : "no_conflict",
    actor, { vendorPosition: blobName, notes: `rows=${snapshot.rows.length}` },
  );
  return { snapshot, auditRow };
}

// --- Event Grid blob-lifecycle event materialisation -------------------------

export type BlobLifecycleEventType =
  | "Microsoft.Storage.BlobCreated"
  | "Microsoft.Storage.BlobDeleted"
  | "Microsoft.Storage.BlobRenamed";

export type EventGridValidationEvent = {
  eventType: "Microsoft.EventGrid.SubscriptionValidationEvent";
  id: string;
  data: { validationCode: string; validationUrl?: string };
};

export type EventGridBlobEvent = {
  eventType: BlobLifecycleEventType;
  id: string;
  /** `/blobServices/default/containers/<container>/blobs/<blobName>` */
  subject: string;
  data: Readonly<Record<string, unknown>>;
};

export type EventGridEnvelope = EventGridValidationEvent | EventGridBlobEvent;

export type EventGridValidationResult = {
  kind: "validation";
  validationResponse: string;
};

export type MaterialisedBlobEvent = {
  kind: "blob-event";
  eventType: BlobLifecycleEventType;
  container: string;
  blobName: string;
  position: Position;
  triggerPayload: { event: BlobLifecycleEventType; container: string; blob: string };
  auditRow: AuditLedgerRow;
};

export type EventGridResult = EventGridValidationResult | MaterialisedBlobEvent;

/**
 * parseBlobSubject — extract (container, blobName) from an Event Grid subject.
 */
export function parseBlobSubject(subject: string): { container: string; blobName: string } {
  const m = /\/containers\/([^/]+)\/blobs\/(.+)$/.exec(subject);
  const container = m?.[1];
  const blobName = m?.[2];
  if (container === undefined || blobName === undefined) {
    throw new Error(`unparseable Event Grid subject: "${subject}"`);
  }
  return { container, blobName };
}

function eventTypeToOp(t: BlobLifecycleEventType): string {
  switch (t) {
    case "Microsoft.Storage.BlobCreated": return "blob_created";
    case "Microsoft.Storage.BlobDeleted": return "blob_deleted";
    case "Microsoft.Storage.BlobRenamed": return "blob_renamed";
  }
}

/**
 * materialiseEventGridEvent — handle an inbound Event Grid envelope.
 *
 * Subscription-validation events echo the `validationCode` as
 * `validationResponse` (handshake, required before Event Grid
 * delivers lifecycle events). Blob-lifecycle events materialise into a trigger
 * payload + audit row and advance the bridge position.
 */
export function materialiseEventGridEvent(
  bridgeId: string,
  envelope: EventGridEnvelope,
  actor: { role: string; endUserId: string },
): EventGridResult {
  const bridge = installed.get(bridgeId);
  if (!bridge) throw new Error(`bridge "${bridgeId}" not installed`);

  if (envelope.eventType === "Microsoft.EventGrid.SubscriptionValidationEvent") {
    return { kind: "validation", validationResponse: envelope.data.validationCode };
  }

  const { container, blobName } = parseBlobSubject(envelope.subject);
  const position = blobNameToPosition(blobName, 0);
  if (position.numeric > bridge.lastConfirmedPosition.numeric) {
    bridge.lastConfirmedPosition = position;
  }
  const op = eventTypeToOp(envelope.eventType);
  // Consuming an event writes nothing: cdc_consumed, rows_affected 0; the event id is in `notes`.
  const outcome: WriteOutcome = {
    kind: "cdc_consumed",
    statement: `EVENTGRID ${envelope.eventType} ${container}/${blobName}`,
  };
  const auditRow = buildAuditLedgerRow(
    bridgeId, `${container}/${blobName}`, op, outcome, "no_conflict",
    actor, { vendorPosition: position.raw, notes: `eventId=${envelope.id}` },
  );
  return {
    kind: "blob-event",
    eventType: envelope.eventType,
    container, blobName, position,
    triggerPayload: { event: envelope.eventType, container, blob: blobName },
    auditRow,
  };
}

// --- SAS token request shaping (signing done gateway-side) -------------------

export type SasTokenRequest = {
  container: string;
  blob?: string;
  /** Subset of "rwdlc" (read/write/delete/list/create). */
  permissions: string;
  ttlMinutes: number;
};

export type SasTokenDescriptor = {
  /** `/<account>/<container>[/<blob>]` canonical resource for signing. */
  canonicalResource: string;
  signedPermissions: string;
  signedExpiry: string;
  /** "b" (blob) or "c" (container). */
  signedResource: "b" | "c";
};

const SAS_MAX_TTL_MINUTES = 7 * 24 * 60;

export function validateSasPermissions(p: string): void {
  if (!p) throw new Error("SAS permissions empty.");
  if (!/^[rwdlc]+$/.test(p)) {
    throw new Error(`SAS permissions must be a subset of "rwdlc": got "${p}".`);
  }
}

/**
 * buildSasTokenRequest — produce the canonical SAS signing descriptor. The
 * actual HMAC-SHA256 signature over this descriptor uses the platform-held
 * account key and is computed gateway-side; this module never sees the key.
 */
export function buildSasTokenRequest(
  config: AzureBlobConnectionConfig,
  req: SasTokenRequest,
  nowMs: number = Date.now(),
): SasTokenDescriptor {
  validateSasPermissions(req.permissions);
  if (req.ttlMinutes <= 0 || req.ttlMinutes > SAS_MAX_TTL_MINUTES) {
    throw new Error(`ttlMinutes must be 1..${SAS_MAX_TTL_MINUTES}: got ${req.ttlMinutes}.`);
  }
  const signedExpiry = new Date(nowMs + req.ttlMinutes * 60_000)
    .toISOString().replace(/\.\d{3}Z$/, "Z");
  const canonicalResource = req.blob !== undefined
    ? `/${config.storageAccount}/${req.container}/${req.blob}`
    : `/${config.storageAccount}/${req.container}`;
  return {
    canonicalResource,
    signedPermissions: req.permissions,
    signedExpiry,
    signedResource: req.blob !== undefined ? "b" : "c",
  };
}

// --- Server-side copy descriptor (x-ms-copy-source) --------------------------

export type CopyDescriptor = {
  /** Value for the `x-ms-copy-source` request header. */
  copySource: string;
  /** `<account>/<container>/<blob>` destination. */
  destination: string;
};

export function buildServerSideCopy(
  config: AzureBlobConnectionConfig,
  sourceUrl: string,
  destinationContainer: string,
  destinationBlob: string,
): CopyDescriptor {
  try {
    new URL(sourceUrl);
  } catch {
    throw new Error(`copy sourceUrl is not a valid URL: "${sourceUrl}".`);
  }
  validateBlobName(destinationBlob);
  return {
    copySource: sourceUrl,
    destination: `${config.storageAccount}/${destinationContainer}/${destinationBlob}`,
  };
}

function validateBlobName(s: string): void {
  if (!s) throw new Error("blob name is empty.");
  if (s.length > 1024) throw new Error("blob name exceeds 1024-char limit.");
}

export { redactAzureCredential };
