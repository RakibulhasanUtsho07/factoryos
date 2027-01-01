# External store inventory evidence manifest

## Purpose

The `UNCLASSIFIED_EXTERNAL_STORE` coverage sentinel can be marked `NOT_APPLICABLE` only when the evidence artifact is a validated `factoryos.external-store-inventory/v3` JSON manifest. A generic binary evidence pack, a signer statement alone, or a list of discovered resources is insufficient.

The API validates the exact read-only manifest bytes at submission and independent ACCEPT review, then re-reads all seven source result artifacts from the same deployment-owned read-only evidence root at submission, review, propagation preflight, recovery and every provider checkpoint. It checks every artifact's reference, stable-file policy, exact byte count and computed SHA-256 against the collector-signed source receipt. Artifact IDs must be unique and cannot alias the outer manifest. The outer digest and Ed25519 owner attestation bind the manifest bytes to the tenant/category/store-kind/disposition claim; each collector signature binds the raw source-result artifact identity and digest.

`result_artifact_reference` is one opaque filename component, not a path or URL. The API resolves it only inside `FACTORYOS_BACKUP_COPY_EVIDENCE_ROOT_DIR`; the expected file is `<evidence-root>/<result_artifact_reference>`. The same ID must be passed to the collector signer as `--result-artifact-file` by selecting that exact staged file. Each raw source result and the outer signed inventory manifest use distinct IDs in that same deployment-owned read-only root. Stage the raw source file, set it read-only, sign it, then publish the signed source receipt inside the outer manifest; changing or replacing the file afterwards makes subsequent API checks fail closed.

## Required manifest fields

The manifest must include:

- `schema`: `factoryos.external-store-inventory/v3`.
- `tenant_id` and `category_code`: exact values from the signed API claim.
- `generated_at`: a current timestamp no more than 30 days old and no more than five minutes in the future. Every source query's `started_at` must be within the 24 hours preceding manifest generation; `completed_at` must not be later than manifest generation plus five minutes.
- `scope`: four arrays of opaque, non-secret references: `provider_references`, `account_references`, `project_references`, and `region_references`. At least one provider, account or project reference is required.
- `scope_sha256`: SHA-256 of the canonical scope object. Each discovery-source result must carry this same digest.
- `inventory_complete: true`, `unclassified_store_count: 0`, and `discovered_store_kinds` containing only unique entries from the eight known store kinds.
- `manifest_id`: a UUID unique to this inventory run. Every signed source receipt binds to this ID to prevent replay into another manifest.
- `sources`: exactly one COMPLETE row for every required source kind below. Every row must say `pagination_exhausted: true`, report a positive `pages_fetched`, a non-negative `item_count`, an opaque source reference, a unique `collection_run_reference`, a SHA-256 `result_sha256`, a unique opaque `result_artifact_reference`, its exact `result_artifact_size_bytes` (1–16 MiB), the same `scope_sha256`, start/completion timestamps, `attestation_key_id`, `attestation_owner_reference`, and a canonical base64url Ed25519 `attestation_signature`.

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

The manifest owner signature is not a substitute for the discovery collector's identity. Every source row must be signed by its own independently provisioned collector key. The API validates the canonical `factoryos.external-store-inventory-source-receipt/v2` payload, including tenant, category, manifest ID, source kind/reference, collection run reference, completion and pagination status, page/item counts, result digest, opaque result-artifact reference, exact result-artifact byte length, scope digest and timestamps.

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
node scripts/security/sign-external-store-inventory-source-receipt.mjs --receipt .\\unsigned-source-receipt.json --result-artifact-file .\\provider-query-result.json --private-key-file C:\\secure\\keys\\iam-writer-collector-ed25519-private.pem > .\\signed-source-receipt.json
```

The receipt must be created after the collector has completed pagination and persisted the exact query result artifact under its own opaque evidence ID. The signer opens that exact file as a single-link, read-only regular file (no symlink), hashes the bytes itself, and rejects a mismatch between the computed SHA-256/byte length and `result_sha256`/`result_artifact_size_bytes`. The collector private key must be owner-only (no group/other access); the signer never accepts a caller-provided digest without comparing it to the actual file. Each raw result file is limited to 16 MiB. Its source query must have started within the 24 hours preceding manifest generation; stale receipts cannot be refreshed by creating a new outer owner signature. The signer rejects non-COMPLETE/incomplete-pagination claims, stale timestamps, invalid source kinds and non-Ed25519 keys. The resulting receipt is then embedded unchanged in the manifest before the outer owner signs the complete evidence file. A source receipt cannot be moved to another tenant, category, scope, collection run, manifest ID or result-artifact identity without invalidating its signature.

The trusted key registry authenticates the configured collector identity and its signed claims. It does **not** independently authenticate a provider API response, prove the collector had read-only provider permissions, or prove that the collector queried every authoritative account/control plane. Those requirements still need provider-native audit/query receipts, externally enforced read-only identities and independent infrastructure review.

## Operational boundary

This manifest is a structured completeness contract for an owner-attested evidence artifact. The API verifies the manifest's exact bytes, digest, tenant/category binding, required source set, scope binding, collector receipt signatures, raw source-result artifact read-back (digest and byte count), pagination completion, freshness and known store-kind catalog. It does **not** independently call cloud provider APIs, prove that an authenticated collector queried every authoritative account/region, or defeat a privileged cloud/storage administrator. Provider-native audit receipts, read-only cross-account discovery, source API identities, and independent infrastructure review remain separate production acceptance requirements.

Do not put customer payloads, access tokens, secrets, credentials, connection strings, or raw cloud URLs in the manifest. Use opaque stable references and store the original provider query/response material in the separately controlled evidence system. Sign the exact manifest bytes with the existing external-copy coverage signer and publish the same bytes under the opaque evidence reference in the deployment-owned read-only artifact root.
