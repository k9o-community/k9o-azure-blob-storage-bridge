/**
 * k9o-azure-blob-storage-bridge — Azure auth + storage-account config.
 *
 * Auth modes:
 *   - service_principal: client_id + client_secret + tenant_id (Azure AD bearer)
 *   - shared_key: account name + account key (Shared Key v2 signature)
 *   - managed_identity: Azure-hosted deployments only; no stored secret
 *
 * Mode dispatcher:
 *   - bulk_load: ingest blobs from a container + parse via the shared
 *     file-format-parsers (CSV/JSON/NDJSON/Parquet/Avro)
 *   - backup: dump K9O collections to Azure blobs in k9o-backup-v1 format
 *
 * Credentials are held by the platform; this module never persists the
 * secret material — it validates shape + redacts for logging. Managed Identity
 * stores no secret (selecting it outside Azure fails at install).
 */

import { validateBridgeIdentifier } from "./shared/index.ts";

export type AuthMode = "service_principal" | "shared_key" | "managed_identity";
export type Mode = "bulk_load" | "backup";

export type AzureBlobConnectionConfig = {
  /** Storage account name (3-24 lowercase alphanumeric per Azure rules). */
  storageAccount: string;
  /** Target container name. */
  container: string;
  /** Blob name prefix for bridge-controlled objects. */
  blobPrefix: string;
  /** Active authentication mode. */
  authMode: AuthMode;
  /** Mode dispatcher. */
  mode: Mode;
  /** Endpoint suffix (default "core.windows.net"; sovereign clouds differ). */
  endpointSuffix?: string;
  /** Bridge identifier. */
  bridgeId: string;
};

/**
 * Azure storage-account naming rules: 3-24 chars, lowercase letters + digits
 * only (no hyphens/dots), globally unique.
 */
export function validateStorageAccount(s: string): void {
  if (!s) throw new Error("storageAccount is empty.");
  if (s.length < 3 || s.length > 24) {
    throw new Error(`storageAccount must be 3-24 chars: got ${s.length}.`);
  }
  if (!/^[a-z0-9]+$/.test(s)) {
    throw new Error(`storageAccount must be lowercase letters/digits only: got "${s}".`);
  }
}

/**
 * Azure container naming rules: 3-63 chars; lowercase letters / digits /
 * hyphen; start + end alphanumeric; no consecutive hyphens.
 */
export function validateContainerName(s: string): void {
  if (!s) throw new Error("container is empty.");
  if (s.length < 3 || s.length > 63) {
    throw new Error(`container must be 3-63 chars: got ${s.length}.`);
  }
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(s)) {
    throw new Error(`container must be lowercase letters/digits/hyphen, start+end alphanumeric: got "${s}".`);
  }
  if (s.includes("--")) {
    throw new Error(`container cannot contain consecutive hyphens: got "${s}".`);
  }
}

export function validateBlobPrefix(s: string): void {
  if (s.length > 1024) throw new Error("blobPrefix exceeds 1024-char limit.");
  // Azure blob names are permissive; bridge enforces a conservative subset.
  if (s && !/^[a-zA-Z0-9_/.-][a-zA-Z0-9_/.\-]*$/.test(s)) {
    throw new Error(`blobPrefix must be letters/digits/underscore/slash/dot/hyphen: got "${s}".`);
  }
}

export function validateAzureBlobConfig(
  c: Partial<AzureBlobConnectionConfig>,
): asserts c is AzureBlobConnectionConfig {
  if (!c.bridgeId) throw new Error("bridgeId is required.");
  validateBridgeIdentifier(c.bridgeId, "bridgeId");
  validateStorageAccount(c.storageAccount ?? "");
  validateContainerName(c.container ?? "");
  validateBlobPrefix(c.blobPrefix ?? "");
  c.authMode = c.authMode ?? "shared_key";
  c.mode = c.mode ?? "bulk_load";
}

/**
 * Blob endpoint host for the active account, e.g.
 * `acct.blob.core.windows.net` (the account declared at install).
 */
export function blobEndpointHost(c: AzureBlobConnectionConfig): string {
  return `${c.storageAccount}.blob.${c.endpointSuffix ?? "core.windows.net"}`;
}

/**
 * redactAzureCredential — never log Service Principal secret / Shared Key /
 * SAS material.
 */
export function redactAzureCredential(
  blob: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...blob };
  for (const k of [
    "client_secret", "clientSecret",
    "account_key", "accountKey",
    "sas_token", "sasToken",
    "sasSignature", "signature",
  ]) {
    if (typeof out[k] === "string" && (out[k] as string).length > 0) out[k] = "****";
  }
  return out;
}
