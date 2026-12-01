/**
 * k9o-azure-blob-storage-bridge — Azure Blob Storage connector.
 *
 * Surface-only: a platform driver runs this bridge, so the manifest declares
 * the two analytics surfaces (read into a dataset, write out of a dataset)
 * with the databridge grants and egress from the operator binding. The
 * manifest uses the `defineManifest` builder.
 *
 *  - pricing is omitted: the connector carries no platform charge.
 *  - There is no `surfaces.storage` and no storage delegation: the bridge acts
 *    on the customer's own account and makes no `k9o.storage.*` calls. It
 *    declares `egress:fetch["@binding"]`, the customer-chosen account host
 *    supplied by the operator binding.
 *  - There is no `webhook_ingress`: Azure Event Grid's validation handshake is
 *    not one of the signature-verification schemes the manifest supports. The
 *    helper library in src/ shows how an Event Grid envelope is materialised
 *    (src/main.ts, materialiseEventGridEvent).
 *  - `console` is null.
 *  - There is no schema block: the canonical five-table bridge-state schema is
 *    emitted by src/migrations.ts, not bundled as SQL.
 */

import { defineManifest } from "@k9o/extension-manifest";

export const manifest = defineManifest({
  slug: "azure-blob-storage-bridge",
  name: "Azure Blob Storage",
  version: "1.0.3",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev",
  },
  description:
    "Connects Azure Blob Storage to K9O datasets: reads blobs from an Azure container into a dataset, and writes a dataset out to one. The storage account and container come from the install's binding.",
  permissions: [
    // No documents, collections, attributes or webhooks grants. The extension ships no function, so nothing calls them; a webhook subscription needs a declared verification scheme and a handler.
    // The databridge grants name the two surfaces; there is no extension code, no state table (a surface-only release ships the canonical empty bundle), and egress hosts come from the operator binding.
    { domain: "databridge", action: "write_analytics", qualifier: "*" },
    { domain: "databridge", action: "read_analytics", qualifier: "*" },
    { domain: "egress", action: "fetch", qualifier: "@binding" },
  ],
  surfaces: {
    // No extension code: a platform driver runs this bridge. Direction is the surface; the kind is the vendor field.
    console: null,
    analytics_write: { target: "install-bound", source_vendor: "azure-blob" },
    analytics_read: { target: "install-bound", sink_vendor: "azure-blob" },
  },
  attribution: {
    built_by: "kilimanjaro",
    function_category: "data-bridge",
  },
  featureFlags: [
    { key: "audit_events_enabled", default: false, description: "Opt-in per-event audit-ledger emit for blob-lifecycle events.", scope: "project" },
    { key: "audit_api_calls_enabled", default: false, description: "Opt-in per-outbound-call audit-ledger emit.", scope: "project" },
    { key: "enable_blob_versioning", default: false, description: "Enable blob versioning on watched containers.", scope: "project" },
    { key: "enable_soft_delete", default: false, description: "Enable soft-delete retention on watched containers.", scope: "project" },
  ],
  listing: {
    tagline: "Connect K9O to Azure Blob Storage",
    description:
      "**Azure Blob Storage connector for K9O.** Reads blobs from an Azure Blob Storage container into a K9O dataset, and writes a K9O dataset out to a container. The storage account and container are set when the connector is bound to a project, and outbound requests go only to that bound account host.",
    categories_secondary: ["storage", "object-store", "azure"],
    keywords: ["azure", "blob", "storage", "object-store"],
  },
});
