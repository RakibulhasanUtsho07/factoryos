# External store inventory evidence manifest

## Purpose

The `UNCLASSIFIED_EXTERNAL_STORE` coverage sentinel can be marked `NOT_APPLICABLE` only when the evidence artifact is a validated `factoryos.external-store-inventory/v5` JSON manifest. A generic binary evidence pack, a signer statement alone, or a list of discovered resources is insufficient.

The API validates the exact read-only manifest bytes at submission and independent ACCEPT review, then re-reads all seven source result artifacts, all seven pagination-proof artifacts, and four provider-scope evidence artifacts for each provider from the same deployment-owned read-only evidence root at submission, review, propagation preflight, recovery and every provider checkpoint. It checks every artifact's reference, stable-file policy, exact byte count and computed SHA-256 against the relevant independent signature, then validates each proof and provider evidence document against the exact bytes. Artifact IDs share one uniqueness namespace and cannot alias the outer manifest or one another. The outer digest and Ed25519 owner attestation bind the manifest bytes to the tenant/category/store-kind/disposition claim; source-collector signatures bind the query/page-chain evidence, while a different provider-scope attester key binds provider identity, effective permissions, scope enumeration and audit evidence.

`result_artifact_reference` and `pagination_proof_reference` are separate opaque filename components, not paths or URLs. The API resolves both only inside `FACTORYOS_BACKUP_COPY_EVIDENCE_ROOT_DIR`. Each raw result, page-chain proof, provider identity observation, effective-permission evaluation, scope-enumeration document, provider-audit export and outer signed inventory manifest uses a distinct ID in one deployment-owned read-only root. Stage the exact raw provider responses and the proof artifact, set both read-only, then invoke the collector signer with `--result-artifact-file` and `--pagination-proof-file`; embed its signed receipt unchanged in the outer manifest. Any byte change or replacement makes subsequent API checks fail closed.

## Required manifest fields

The manifest must include:

- `schema`: `factoryos.external-store-inventory/v5`.
- `tenant_id` and `category_code`: exact values from the signed API claim.
- `generated_at`: a current timestamp no more than 30 days old and no more than five minutes in the future. Every source query's `started_at` must be within the 24 hours preceding manifest generation; `completed_at` must not be later than manifest generation plus five minutes.
- `scope`: four arrays of opaque, non-secret references: `provider_references`, `account_references`, `project_references`, and `region_references`. At least one provider, account or project reference is required.
- `scope_sha256`: SHA-256 of the canonical scope object. Each discovery-source result must carry this same digest.
- `inventory_complete: true`, `unclassified_store_count: 0`, and `discovered_store_kinds` containing only unique entries from the eight known store kinds.
- `manifest_id`: a UUID unique to this inventory run. Every signed source receipt binds to this ID to prevent replay into another manifest.
- `provider_scope_attestations`: exactly one independently signed attestation for every `scope.provider_references` entry. Each attestation binds the provider reference, caller principal/type/session, the exact account/project/region subset assigned to that provider, its canonical `provider_scope_sha256`, all seven `source_collection_run_references`, four unique provider evidence artifact references with exact SHA-256/byte lengths, timestamp and separate Ed25519 attester identity/signature.
- Each provider-scope attestation must be issued by a key independently allowlisted for that provider, and the key fingerprint must differ from all seven source collector keys. The union of provider attestations must cover every declared provider, account, project and region exactly once; no provider or scope element may be omitted or duplicated.
- `sources`: exactly one COMPLETE row for every required source kind below. Every row must say `pagination_exhausted: true`, report `pages_fetched` (1–10,000) and `item_count`, an opaque source reference, a unique `collection_run_reference`, a canonical query `query_sha256`, a SHA-256 `result_sha256`, unique opaque `result_artifact_reference` and `pagination_proof_reference` IDs, exact result/proof byte lengths and digests, the same `scope_sha256`, start/completion timestamps, `attestation_key_id`, `attestation_owner_reference`, and a canonical base64url Ed25519 `attestation_signature`.

Required source kinds:

1. `TENANT_SCOPE_CATALOG`
2. `RESOURCE_TYPE_CATALOG`
3. `IAM_WRITER_PRINCIPALS`
4. `REPLICATION_AND_DELIVERY`
5. `SCHEDULED_AND_DELAYED_WRITERS`
6. `RESTORE_AND_DR_PATHS`
7. `SECONDARY_EXTERNAL_STORES`

A source that cannot be queried, has an incomplete page cursor, reports a partial result, or cannot bind its response to the same scope must not be represented as COMPLETE. Resolve the source gap or submit `UNRESOLVED`; never use `NOT_APPLICABLE` to mean "not checked".

## Independently trusted source receipts

The manifest owner signature is not a substitute for the discovery collector's identity. Every source row must be signed by its own independently provisioned collector key. The API validates the canonical `factoryos.external-store-inventory-source-receipt/v3` payload, including tenant, category, manifest ID, source kind/reference, collection run reference, completion status, 10,000-page bounded count, query digest, result digest and artifact identity, pagination-proof digest/identity/byte count, scope digest and timestamps.

Configure `FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON` in the API runtime. The value must be a JSON array of public-key records with this shape (example values only):

```json
[
  {
    "keyId": "collector.iam-writers.v1",
    "ownerReference": "owner.collector.iam-writers",
    "sourceKinds": ["IAM_WRITER_PRINCIPALS"],
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\\nREPLACE_WITH_APPROVED_ED25519_PUBLIC_KEY\\n-----END PUBLIC KEY-----"
  }
]
```

The trust record's `sourceKinds` is an allowlist; a key trusted for one source cannot sign a different source. The `ownerReference` must match the receipt. Use separate collector identities/keys for the discovery source domains where practical. An empty, malformed, duplicate or missing trust store fails closed. The API receives public keys only. Never place collector private keys in the API environment, container image, repository or evidence artifact.

Sign each completed source receipt in the collector-controlled environment:

```powershell
node scripts/security/sign-external-store-inventory-source-receipt.mjs --receipt .\\unsigned-source-receipt.json --result-artifact-file .\\provider-query-result.json --pagination-proof-file .\\iam-pagination-proof.json --private-key-file C:\\secure\\keys\\iam-writer-collector-ed25519-private.pem > .\\signed-source-receipt.json
```

The receipt must be created after the collector has completed pagination and persisted the exact query result artifact under its own opaque evidence ID. The signer opens that exact file as a single-link, read-only regular file (no symlink), hashes the bytes itself, and rejects a mismatch between the computed SHA-256/byte length and `result_sha256`/`result_artifact_size_bytes`. The collector private key must be owner-only (no group/other access); the signer never accepts a caller-provided digest without comparing it to the actual file. Each raw result file is limited to 16 MiB. Its source query must have started within the 24 hours preceding manifest generation; stale receipts cannot be refreshed by creating a new outer owner signature. The signer rejects non-COMPLETE/incomplete-pagination claims, stale timestamps, invalid source kinds and non-Ed25519 keys. The resulting receipt is then embedded unchanged in the manifest before the outer owner signs the complete evidence file. A source receipt cannot be moved to another tenant, category, scope, collection run, manifest ID or result-artifact identity without invalidating its signature.

## Verifiable pagination page-chain proof

Every source also stages a `factoryos.external-store-inventory-pagination-proof/v1` JSON artifact under `pagination_proof_reference`. The collector signer reads that file as a single-link, read-only regular file with `O_NOFOLLOW`, verifies its SHA-256 and byte count, validates its full page chain against the exact result artifact, and includes the proof identity/digest/size in the v3 Ed25519 source-receipt claims. The API repeats the read-back and proof validation at submission, independent ACCEPT review, propagation preflight, recovery and every provider checkpoint.

The proof binds tenant, category, manifest, source kind/reference, collection run, scope digest, canonical query digest, result artifact reference/digest/size, page count and item count. Each page has a one-based contiguous page number, request-cursor SHA-256, optional next-cursor SHA-256, a contiguous byte offset/length into the result artifact, a digest of that exact response-byte range and its item count. The first request cursor is the documented domain-separated initial-cursor digest; the next page must consume the previous next-cursor digest; no cursor digest may repeat; and the last page must have `next_cursor_sha256: null`. All byte ranges must cover the complete result artifact exactly, and page item counts must sum to the source receipt's `item_count`. The hard proof limit is 10,000 pages and each result/proof artifact is limited to 16 MiB.

Continuation tokens themselves must never be persisted in the proof or source-result artifact: keep each opaque token only in collector memory, compute its SHA-256 digest, and discard the raw value after requesting the next page. The result artifact contains the exact serialized page data payload bytes in page order, excluding transport pagination metadata, continuation-token fields and credentials; proof byte ranges refer to those payload bytes. Record each page's exact byte offset and length and do not normalize, truncate or reorder the page data payload before hashing. Both the API validator and collector signer reject unknown proof/page fields, preventing a raw cursor field from being smuggled into the proof. If a provider API cannot expose a stable continuation chain, authoritative total count, or the exact raw page responses, report the source as `UNRESOLVED` rather than signing it COMPLETE.

The page proof is still a signed collector assertion, not a provider-issued cryptographic receipt. It proves the declared response bytes, cursor-chain continuity, terminal-page representation and count reconciliation have not drifted since signing. It does not independently prove the provider returned every resource, the collector identity was enforced read-only, or the provider's account/region catalog was authoritative. Provider-native audit logs, externally enforced read-only IAM, independent scope discovery and reviewer acceptance remain mandatory.
The trusted key registry authenticates the configured collector identity and its signed claims. It does **not** independently authenticate a provider API response, prove the collector had read-only provider permissions, or prove that the collector queried every authoritative account/control plane. Those requirements still need provider-native audit/query receipts, externally enforced read-only identities and independent infrastructure review.

## Independent provider identity, permission and scope evidence

Manifest v5 requires four separately persisted evidence files for each provider-scope attestation. The provider-scope attester signs their exact bytes and metadata; the API later reads all four files back and validates their content.

1. **Provider identity observation** — `factoryos.external-inventory-provider-identity-observation/v1`. It must bind the same provider, principal, principal type and session reference as the attestation, and assert `identity_verified: true`.
2. **Effective permission evaluation** — `factoryos.external-inventory-read-only-permission-evaluation/v1`. The independent evaluator must identify the same provider/principal and exact provider scope digest, assert `evaluation_complete: true` and `decision: "READ_ONLY"`, contain at least one effective read action, and report empty `effective_write_actions`, `wildcard_write_grants` and `unresolved_permission_edges`. Its policy snapshot digest and evaluation timestamp are mandatory.
3. **Provider scope enumeration** — `factoryos.external-inventory-provider-scope-enumeration/v1`. It must state `enumeration_complete: true`, `pagination_exhausted: true`, and provide the exact account/project/region arrays attributed to that provider. Its item count must reconcile to those references.
4. **Provider-native audit evidence** — `factoryos.external-inventory-provider-audit-evidence/v1`. It must identify the same provider and principal, cover the full time interval of all seven source collection runs, contain at least one read-only event for every `collection_run_reference`, have an exact `event_count`, and state `write_event_count: 0`. Write, unknown and unaccounted events fail closed.

All four documents have strict field allowlists. Unknown properties—including credentials, access tokens, raw session tokens and provider secret material—are rejected. Every artifact is one opaque filename component, no larger than 16 MiB, read from the deployment-owned read-only evidence root and hash/size checked against the signed attestation. The provider scope attester uses a distinct Ed25519 key from the source collectors and is allowlisted only for specific provider references.

Configure `FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON` in the API runtime as a JSON array of public-key records:

```json
[
  {
    "keyId": "scope-attester.aws-account-001.v1",
    "ownerReference": "owner.infrastructure.scope-attester.aws-account-001",
    "providerReferences": ["provider.aws-account-001"],
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\\nREPLACE_WITH_APPROVED_DISTINCT_ED25519_PUBLIC_KEY\\n-----END PUBLIC KEY-----"
  }
]
```

The scope-attester public key must be separately provisioned and fingerprint-distinct from every source collector key. Keep the private key outside FactoryOS and the API runtime. The environment example deliberately leaves this trust store empty so the `UNCLASSIFIED_EXTERNAL_STORE` `NOT_APPLICABLE` decision fails closed until the independent review and key provisioning are complete.

After a trusted independent reviewer has collected the four provider evidence documents and reconciled them with the unsigned v5 manifest, run the scope-attester signer in that controlled environment:

```powershell
node scripts/security/sign-external-inventory-provider-scope-attestation.mjs --attestation .\\unsigned-provider-scope-attestation.json --manifest-file .\\unsigned-inventory-manifest.json --identity-artifact-file .\\provider-identity.json --permission-artifact-file .\\effective-permissions.json --enumeration-artifact-file .\\scope-enumeration.json --audit-artifact-file .\\provider-audit-evidence.json --private-key-file C:\\secure\\keys\\independent-provider-scope-attester-ed25519.pem > .\\signed-provider-scope-attestation.json
```

The signer calculates each artifact's digest and exact byte length itself, requires read-only single-link files with no symlinks or replacement during read, validates permission/scope/audit semantics, and refuses a non-Ed25519 or group/world-readable private key. The signed attestation is then embedded into the v5 manifest before the outer evidence owner signs the exact manifest bytes.

**Trust boundary:** these checks authenticate the configured independent attester's signature and prove that the reviewed evidence bytes have not changed. They do not make a cloud API call from the FactoryOS API, independently prove that the evidence issuer is truthful, or establish that every provider account/resource exists outside the scope of the reviewed provider-native audit export. Provider-side account discovery, evidence provenance, read-only IAM enforcement, audit export authenticity and independent infrastructure review remain production acceptance requirements. A provider scope that cannot be independently enumerated or permission-evaluated must remain `UNRESOLVED`, never `NOT_APPLICABLE`.

## Provider-native scope capture and independent residual scan

The provider orchestration contract lives in `services/api/src/saas/external-store-inventory-provider-evidence.ts`. A deployment-specific gateway must implement `ExternalStoreInventoryProviderGateway` and call `captureExternalStoreInventoryProvider` with the tenant, category, manifest ID and collection-run reference. This is an orchestration interface, not an AWS/Azure/GCP SDK adapter. No real provider credentials, provider SDK integration or production gateway is supplied by this contract itself.

Before any source catalog is queried, `discoverScopes()` must return the complete authoritative provider/account/project/region tuple set, a distinct collector principal reference, provider policy and discovery audit references, a SHA-256 digest of the effective read-only policy, explicit `read_only_access_verified: true` and `write_permissions_absent: true`, and completed account/project/region discovery with exhausted scope pagination. Configured FactoryOS accounts alone are not an authoritative scope catalog. The helper canonicalizes both (a) the exact tuple-set digest and (b) the aggregate manifest `scope`/`scope_sha256`; residual verification must match both. This prevents an identical flattened account/region set from hiding a changed provider-to-account-to-region relationship.

For each of the seven required source kinds, the provider gateway exposes a stable, non-secret query definition and a single composite read-only page stream over the full discovered scope set. Every page is bound to the same principal, query digest and provider-scope digest. `scopes_covered` must declare the provider scopes represented by that page, including scopes with an empty catalog; every returned item must belong to a scope declared for that page. The terminal page is accepted only after every authoritative scope has been covered. The composite continuation cursor stays in gateway memory only; the capture output retains only the pagination proof's cursor SHA-256 chain.

The helper returns `ENUMERATION_COMPLETE_UNATTESTED`, not an accepted inventory. For each source it produces exact newline-delimited normalized result bytes, a `factoryos.external-store-inventory-pagination-proof/v1` artifact, and an `unsigned_source_receipt` object. The proof binds tenant, category, manifest, source and run references, the canonical manifest-scope digest, canonical source-query digest, result artifact digest/size, page count, item count, page byte ranges and cursor digests. The unsigned receipt is already populated with the source result/proof references, exact digests and byte lengths, query/scope digests, timestamps, `attestation_key_id` and `attestation_owner_reference`; it deliberately has no `attestation_signature`. Write that object to a receipt JSON file, stage the two byte buffers as separate single-link read-only files under the deployment-owned evidence root, and pass the receipt/result/proof/private-key paths to the collector signer command above. The receipt's proof digest is rebound after tenant/category are inserted into the final proof bytes; do not reconstruct or edit those claims manually. Only the existing collector signer uses the collector private key. The helper deliberately sets `provider_native_inventory_complete`, `source_receipts_signable`, and `manifest_eligible` to `false`; it does not sign, alter trusted-key configuration, persist evidence files, assemble the final owner manifest or approve `NOT_APPLICABLE`.

Provider records are canonicalized with sorted object keys, bounded to 64 KiB per normalized item, and rejected if they contain sensitive field names, embedded URL credentials, non-JSON values, duplicate resource identities or oversized pages. Each query/catalog capture is subject to page, item, scope and artifact-size bounds. A missing source, partial pagination, changed principal/query/scope, scope omission or write-capable permission set is a hard failure; do not downgrade it to COMPLETE.

After a deletion or retention operation, the independent residual gateway used by `scanExternalStoreInventoryResidualsIndependently()` re-discovers the same authoritative provider scope and re-enumerates all seven source catalogs through a dedicated independent residual gateway with its own read-only principal. Its principal must differ from the inventory collector, deletion executor and every archive writer. It compares the exact immutable identity tuple `(source_kind, provider/account/project/region, resource_reference, generation_reference)` against the candidate set. A zero-match result is only `ZERO_RESIDUALS_OBSERVED`; the output explicitly carries `destructive_action_permitted: false`, `deletion_authorized: false` and `requires_independent_review: true`. It is not proof that no unenumerated provider account exists, and it does not authorize or perform deletion.

Production acceptance still requires a concrete provider-specific implementation, effective IAM policy verification from provider-native evidence, authenticated scope and query audit records, separately provisioned collector/residual-reader identities, independent trust-key approval, evidence artifact staging/read-back, and a human reviewer. Until those exist, this helper is testable orchestration only and must not be represented as a live provider integration or accepted evidence.
## Preparing the independent provider-scope attestation package

After a complete capture, call \`buildExternalInventoryProviderAttestationPackage()\` with exactly one provider evidence bundle for each declared provider. Each bundle must contain the exact provider-side JSON evidence bytes for identity, effective permissions, scope enumeration and provider-native audit, along with unique opaque evidence references and a separate scope-attester key ID/owner reference. Do not synthesize these documents from the capture's boolean flags or from collector assertions.

The bridge re-checks every source result and pagination-proof digest and byte count, validates each pagination chain against its exact result bytes, reconciles all seven unique collection-run references, and checks that each provider's identity, READ_ONLY permission evidence, account/project/region enumeration and audit events match the captured principal and scope. Unknown JSON fields, write-capable grants/events, incomplete pagination, missing scope tuples, stale evidence, shared source/attester key IDs, aliased artifact references or a missing source-run audit event fail closed.

The returned \`ALL_PROVIDER_EVIDENCE_READY_UNSIGNED\` package contains one \`unsigned_attestation_json\` document and four content-addressed artifact buffers per provider. Stage those exact bytes as separate single-link read-only evidence files, then pass the unsigned attestation, current manifest containing the seven collector-signed source receipts, four evidence paths and owner-only Ed25519 private-key path to \`sign-external-inventory-provider-scope-attestation.mjs\`. The signer recomputes artifact hashes/sizes and independently checks the evidence semantics. The API subsequently verifies the separately trusted public key and re-reads all four artifacts. The package itself contains no signature and deliberately keeps \`manifest_eligible\`, \`erasure_accepted\` and \`deletion_authorized\` false.

The bridge's key-ID/owner checks are only an early separation-of-duties guard. Public-key fingerprint separation is still enforced by the signer trust configuration and API validator; never provision the same Ed25519 key for a source collector and provider-scope attester.
 
## Operational boundary

This manifest is a structured completeness contract for an owner-attested evidence artifact. The API verifies the manifest's exact bytes, digest, tenant/category binding, required source set, global and per-provider scope binding, independent collector and provider-scope attester signatures, exact source-result/pagination-proof/provider-evidence artifact read-back, page-chain continuity, complete provider enumeration, effective read-only permissions, provider audit coverage, terminal pages, byte-range coverage, reconciled counts, freshness and known store-kind catalog. It does **not** independently call cloud provider APIs, prove that an authenticated collector queried every authoritative account/region, or defeat a privileged cloud/storage administrator. Provider-native audit receipts, read-only cross-account discovery, source API identities, and independent infrastructure review remain separate production acceptance requirements.

Do not put customer payloads, access tokens, secrets, credentials, connection strings, or raw cloud URLs in the manifest. Use opaque stable references and store the original provider query/response material in the separately controlled evidence system. Sign the exact manifest bytes with the existing external-copy coverage signer and publish the same bytes under the opaque evidence reference in the deployment-owned read-only artifact root.
