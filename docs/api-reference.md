# Azure Blob Storage Bridge API reference

For operators. The extension is a manifest only. It exposes two analytics surfaces and the grants for them. It has no function, route, table, schedule, event or error of its own.

## Contents

1. [Surfaces](#surfaces)
2. [Grants](#grants)
3. [Settings](#settings)
4. [Other surfaces](#other-surfaces)

## Surfaces

| Surface | Target | Vendor field | Meaning |
|---|---|---|---|
| `analytics_read` | `install-bound` | sink vendor `azure-blob` | Read from blobs in an Azure Blob Storage container into a dataset. |
| `analytics_write` | `install-bound` | source vendor `azure-blob` | Write a dataset out to blobs in an Azure Blob Storage container. |

`install-bound` means the operator binding supplies the target.

## Grants

| Domain | Action | Qualifier | Meaning |
|---|---|---|---|
| `databridge` | `read_analytics` | `*` | Declares the `analytics_read` surface: read from blobs in an Azure Blob Storage container into a dataset. |
| `databridge` | `write_analytics` | `*` | Declares the `analytics_write` surface: write a dataset out to blobs in an Azure Blob Storage container. |
| `egress` | `fetch` | `@binding` | Outbound requests go to the host that the operator binding supplies. |

## Settings

The extension declares no install settings. It declares four feature flags, all with scope `project`:

| Flag | Type | Default | Scope | What changes when it is on |
|---|---|---|---|---|
| `audit_events_enabled` | boolean | `false` | project | Opt-in per-event audit-ledger emit for blob-lifecycle events. |
| `audit_api_calls_enabled` | boolean | `false` | project | Opt-in per-outbound-call audit-ledger emit. |
| `enable_blob_versioning` | boolean | `false` | project | Enable blob versioning on watched containers. |
| `enable_soft_delete` | boolean | `false` | project | Enable soft-delete retention on watched containers. |

## Other surfaces

`console` is `null`. The extension declares no storage surface, no webhook permission and no webhook route.
