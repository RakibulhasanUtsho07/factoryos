# External tenant erasure: sealed resource ledger

## Purpose

Migration 219 introduces the durable resource-level evidence required below the existing target-level propagation receipt. The saga now persists an adapter's exact resource identity set, seals that set, and records append-only intent/outcome events before it can report whole-tenant erasure as verified.

This is an orchestration and contract change. It is **not** proof that all external providers have production adapters or that a customer tenant has been erased.

## Adapter contract

Every `SaasTenantExternalDataPropagationAdapter.prepare()` result must include:

- A complete `resources` identity list with resource kind, opaque resource reference, optional immutable version/generation reference, and optional SHA-256 content digest captured from persisted provider bytes.
- `manifestDigest`, computed as SHA-256 of the JSON form of `canonicalizeSaasExternalPropagationResources(resources)`. The canonical form normalizes missing version/content digests to `null` and bytewise sorts by resource kind, reference, version reference and content digest.
- A `plannedCopies` value exactly equal to the number of identities, a semantic `adapterVersion`, a `resourceClass`, bounded enumeration/batch limits, a non-secret `policyVersions` object and an opaque `planReference`.

The service independently checks the count, digest, duplicates, reference formats, adapter metadata and policy limits. The adapter implementation exposes its own semantic `adapterVersion`; the plan version must match it on the first attempt and every retry, so a deployment cannot silently run a different adapter build against an already sealed identity set. A plan with a digest that does not match its identity array is rejected before mutation. Resources are capped at 100,000 per target and 32 MiB of serialized identity metadata in this execution path. Database item inserts are chunked at the adapter-declared maximum batch size (never above 1,000).

Resource references must be stable opaque identifiers. Credentials, tokens, URLs, payloads and connection strings must not be placed in the manifest or event ledger.

## Durable sequence

For a newly prepared target, one PostgreSQL transaction:

1. Inserts a `STAGING` manifest bound to tenant, erasure request/version, run, reviewed target, adapter version, source-export digest, canonical manifest digest and policy versions.
2. Inserts all identities in ordinal order with per-identity SHA-256 and a stable operation key.
3. Transitions the manifest to `SEALED` only after the database trigger confirms the exact declared count and contiguous ordinals.
4. Appends the first `PREPARED` event for every identity.
5. Attaches the manifest ID to the run plan in the same transaction.

Only after that transaction commits does the saga append `DELETE_REQUESTED` for every resource and call the provider adapter's idempotent erase operation. It appends `DELETED` only when the provider receipt matches the exact digest and the deleted count equals the sealed plan. It appends `VERIFIED` only when independent verification returns the same digest, all planned copies are accounted for, and residual count and residual identity list are both zero/empty.

An incomplete or uncertain attempt is recorded as `FAILED_RETRYABLE`; a retry must start a new numbered `PREPARED` attempt for the same sealed identities. A retry does not enumerate a wider scope under the same run. A process restart after `DELETE_REQUESTED` or `DELETED` loads the stored manifest and calls adapter recovery before retrying or verifying.

## Database safeguards

Migration `219_saas_external_erasure_resource_manifest_receipts.sql` defines:

- `saas_tenant_external_propagation_manifests`: source/target binding, bounded limits, digest, resource count, policy versions and seal state.
- `saas_tenant_external_propagation_manifest_items`: immutable ordered opaque identities, optional verified content digests, unique identity digests/references and per-resource operation keys.
- `saas_tenant_external_propagation_resource_events`: append-only per-resource attempts with legal state transitions and receipt/digest binding.

All three relations use forced row-level security and tenant policies and are classified as protected governance evidence in `factoryos_governance.tenant_relation_inventory`. Generic data export excludes this control evidence, and generic erasure must not delete it.

## Legal-hold and propagation race fence

Migration `220_saas_legal_hold_propagation_fence.sql` closes the window where a new active legal hold could be created after an external propagation run had started but before provider deletion finished. Legal-hold creation takes the same tenant-row lock used at propagation start, then rejects only categories overlapping a `RUNNING` external erasure run. The API checks this first to return a clear conflict; a PostgreSQL trigger enforces the same condition for direct SQL writes.

Migration `221_saas_external_propagation_legal_hold_fence.sql` adds the reciprocal database trigger: direct SQL inserts and retry transitions cannot start or restart a `RUNNING` propagation when an overlapping active hold exists. The normal service path also checks active holds while holding the tenant row lock.

This is deliberately fail-closed while a run remains `RUNNING`, including after a process interruption. An operator must use the supported run-recovery workflow to reconcile and move the run out of `RUNNING`; manually changing database status is not a safe recovery process. Non-overlapping categories remain eligible for independent legal holds, and a `PARTIAL` or `FAILED` run does not permanently block future holds.


## Read-only forensic evidence and privacy boundary

The propagation run register is a summary, not a reason to return the complete internal execution manifest. The API read model now removes the source export manifest body, provider configuration references, provider plan cursors, residual object locators and other execution-only values from the ordinary run response. It retains only governance identifiers, approved adapter metadata, immutable digests, counts, and normalized outcome summaries.

Operators with `saas.data_retention.read` can inspect a specific run using:

- `GET /v2/saas/data-retention/erasure-requests/:requestId/propagation-runs/:runId/evidence?limit=100&offset=0`
- `GET /v2/saas/data-retention/erasure-requests/:requestId/propagation-runs/:runId/evidence/resources/:resourceId/events?limit=100&offset=0`

The run evidence response contains append-only target receipt attempts, sealed-manifest metadata, aggregate latest resource states, and a bounded page of resource identity digests. Resource references, version locators, object keys, source export payload/manifests and deployment configuration references are deliberately excluded. Resource-event history is addressable only when the resource belongs to the exact tenant, erasure request and run in the route; it returns ordered attempt/event numbers, outcome codes, provider/verification correlation references, digests, residual counts and normalized failure codes, never provider resource locators, raw residual reasons or resource content.

Resource pages default to 100 and accept 1–500 items with an offset up to 1,000,000. Per-resource event pages default to 100 and accept 1–200 events with an offset up to 100,000. Invalid bounds are rejected. Every query includes tenant, request and run scope and executes with the authenticated tenant RLS context. A resource UUID from another request or run is returned as not found rather than revealing whether it exists elsewhere. The run and resource-event evidence are read from a single tenant-scoped `REPEATABLE READ READ ONLY` transaction so that request, receipt, manifest and event comparisons share one database snapshot. Request lookup is bound to the run's exact request version.

A zero-residual whole-tenant read-back is true only when the exact request version is `VERIFIED` and bound to the same run and final manifest digest, the request export-bundle digest matches the run's source-export digest, the run's verified-target count matches the required target inventory, every required target has its own latest `VERIFIED / COMPLETED` receipt with matching manifest digests, each sealed resource identity has a latest `VERIFIED` event whose digest matches its sealed manifest and whose residual count is zero, aggregate run totals match the latest target receipts, deleted copies equal planned copies, and the aggregate residual count is zero. `PARTIAL`, `FAILED`, missing events, retryable outcomes, blocked/retained outcomes or missing target receipts remain incomplete and must not be described as whole-tenant erasure. These endpoints only read previously recorded evidence; they do not call adapters, retry deletion, change run/request state or synthesize provider receipts.

## Acceptance status and remaining limits

The saga contract tests assert that all eight required store classes produce sealed identity manifests and per-resource `PREPARED → DELETE_REQUESTED → DELETED → VERIFIED` evidence, and that the first destructive adapter call occurs after the delete-intent write.

The WMS POD S3 adapter is now registered under `OBJECT_STORAGE / wms.pod.s3.v1`, but its capability is deliberately narrow: required targets must cover `EVIDENCE` only, and `config_reference` must exactly match the deployment's `WMS_POD_STORAGE_CONFIG_REFERENCE`. It uses the configured POD bucket credentials and requires an independently readable, disabled bucket-versioning state. It enumerates all ListObjectsV2 pages under `pod/{tenant UUID}/`, rejects unknown key shapes and incomplete/repeated pagination, limits plans to 100,000 objects, reads and SHA-256 hashes each persisted object before sealing, then checks the digest again before deletion. A fresh tenant-prefix listing after deletion is the independent residual check.

The content digest is persisted in `resource_content_digest` and is included in the canonical resource-manifest digest and each resource identity digest. When a retry finds an object already absent after durable deletion intent, that identity is idempotently accounted for; a present object whose bytes changed from the sealed digest is not deleted. The deterministic `wms-pod-s3-delete.*` receipt is an adapter-generated correlation reference for S3's successful DELETE plus read-back flow, **not a provider-issued deletion receipt**.

This implementation now registers two concrete but deliberately scoped adapters:

- `OBJECT_STORAGE / wms.pod.s3.v1`: only WMS POD evidence objects in the configured unversioned S3-compatible bucket.
- `CACHE / cache.redis.v1`: UTF-8 string values in the new application-owned tenant/category Redis namespace. Physical keys contain a SHA-256 digest of the caller's logical key; each value is content-digested into the sealed manifest. The adapter supports only a standalone primary with no replicas, Redis Cluster disabled and `maxmemory-policy=noeviction`; it refuses unsupported value types and malformed namespace entries. A non-expiring per-tenant/category fence is atomically checked with every supported cache read/write. The adapter performs bounded SCAN inventory, atomic value compare-and-delete and an independent post-delete scan. The deterministic `redis-cache-delete.*` reference is an adapter correlation reference, not a provider-issued receipt.

The new Redis runtime is not yet a migration of any previously existing external cache deployment: no cache client or cache namespace existed in this repository beforehand. All tenant cache access introduced here must use `TenantCacheService`; out-of-band writes are a contract violation and are detected by final inventory only if present during that scan. The adapter deliberately rejects unenumerated replicas/failover/cluster topologies rather than claiming their copies were removed. See `docs/tenant-cache-erasure-adapter.md` for the operational contract.

This still does **not** prove whole-tenant provider closure. Search indexes, vector stores, learning artifacts, external providers, replicas and backups lack complete reviewed adapters. Production configuration, secret-manager integration, controlled staging acceptance, backup expiry/immutability and provider-specific retention behavior require evidence.

AS-137/NFR-PROD-14 remain **Partial** until all required store/category targets have approved configured adapters and controlled staging evidence passes. CI uses isolated RustFS and Redis services with synthetic tenant keys, not production credentials or customer objects; no production/customer deletion is claimed.


## Finance retention inventory adapter (2026-11-03)

The module now registers a read-only PostgreSQL finance inventory adapter for
usage, budget, provider-cost and commercial-billing ledgers. Its 17-relation
allowlist, cutoff anchors, bounded row budget, forced-RLS and immutable DELETE
guard checks are documented in
`docs/tenant-wide-export-erasure-gap-closure-20261103.md`. It can preview and
re-read a deterministic manifest. EXECUTE cannot delete finance rows: aged
immutable records produce a durable BLOCKED receipt with retained residuals.
A separate legal/archive owner approval and archive-purge adapter remain
required for automatic finance retention.

The required external store-kind contract includes OBJECT_STORAGE, CACHE,
SEARCH_INDEX, VECTOR_STORE, LEARNING_ARTIFACT, EXTERNAL_PROVIDER, REPLICA and
BACKUP. Only WMS POD S3 and the new tenant Redis namespace currently have
narrow application adapters; S3 BACKUP is registered but activation remains
disabled until independent writer/provider acceptance. Search/vector/learning/
external-provider/replica types are unselected and unconfigured and cannot be
approved. Their signed coverage disposition must remain UNRESOLVED/BLOCKED
rather than NOT_APPLICABLE without complete trusted provider inventory.

AS-137 / NFR-PROD-14 remain PARTIAL. Passing CI proves repository contracts
and synthetic fixtures, not a live production deletion.
