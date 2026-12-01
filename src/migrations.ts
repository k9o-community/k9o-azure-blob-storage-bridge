/**
 * azure-blob-storage-bridge — K9O-stack-side bridge-state migration helpers.
 *
 * Consumes the canonical 5-table bridge-state schema from the shared
 * migration module in src/shared (bridge_connections / bridge_sync_state / bridge_schema_mappings /
 * bridge_conflict_resolution_policies / bridge_audit_ledger). Operators run
 * `getCanonicalBridgeStateDdlUp()` against the K9O Postgres instance once per
 * install; reverse via `getCanonicalBridgeStateDdlDown()` on uninstall.
 *
 * The connection maps to bridge_connections, sync position to
 * bridge_sync_state, and audit to bridge_audit_ledger; events materialise into
 * project collections via bulk-load, so no Azure-specific tables are created.
 */

import {
  PostgresDdlEmitter,
  emitAllBridgeTablesUp,
  emitAllBridgeTablesDown,
  ALL_BRIDGE_TABLES,
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_AUDIT_LEDGER_SPEC,
  type DdlEmitter,
  type MigrationTableSpec,
} from "./shared/index.ts";

export {
  ALL_BRIDGE_TABLES,
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_AUDIT_LEDGER_SPEC,
  type DdlEmitter,
  type MigrationTableSpec,
};

/** Emit complete UP migration for K9O-stack-side bridge-state tables. */
export function getCanonicalBridgeStateDdlUp(
  emitter: DdlEmitter = new PostgresDdlEmitter(),
): string {
  return emitAllBridgeTablesUp(emitter);
}

/** Emit complete DOWN migration. */
export function getCanonicalBridgeStateDdlDown(
  emitter: DdlEmitter = new PostgresDdlEmitter(),
): string {
  return emitAllBridgeTablesDown(emitter);
}
