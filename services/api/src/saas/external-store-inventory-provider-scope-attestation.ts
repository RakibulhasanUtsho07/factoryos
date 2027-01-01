import { createHash, createPublicKey, verify } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

export const EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA =
  'factoryos.external-store-inventory-provider-scope-attestation/v1';
export const EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA =
  'factoryos.external-inventory-provider-identity-observation/v1';
export const EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA =
  'factoryos.external-inventory-read-only-permission-evaluation/v1';
export const EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA =
  'factoryos.external-inventory-provider-scope-enumeration/v1';
export const EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA =
  'factoryos.external-inventory-provider-audit-evidence/v1';

const SHA256 = /^[a-f0-9]{64}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const ARTIFACT_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_TRUSTED_KEYS = 100;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_PAGES = 10_000;
const READ_ONLY_AUDIT_OPERATIONS = new Set([
  'GET', 'HEAD', 'LIST', 'DESCRIBE', 'READ', 'ENUMERATE', 'SIMULATE',
]);
const PRINCIPAL_TYPES = new Set([
  'FEDERATED_ROLE', 'IAM_ROLE', 'SERVICE_PRINCIPAL', 'WORKLOAD_IDENTITY', 'MANAGED_IDENTITY',
]);

export interface ExternalInventoryProviderScopeAttestation {
  schema: typeof EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA;
  provider_reference: string;
  principal_reference: string;
  principal_type: string;
  session_reference: string;
  account_references: string[];
  project_references: string[];
  region_references: string[];
  provider_scope_sha256: string;
  identity_artifact_reference: string;
  identity_artifact_sha256: string;
  identity_artifact_size_bytes: number;
  permission_artifact_reference: string;
  permission_artifact_sha256: string;
  permission_artifact_size_bytes: number;
  enumeration_artifact_reference: string;
  enumeration_artifact_sha256: string;
  enumeration_artifact_size_bytes: number;
  audit_artifact_reference: string;
  audit_artifact_sha256: string;
  audit_artifact_size_bytes: number;
  source_collection_run_references: string[];
  attested_at: string;
  attestation_key_id: string;
  attestation_owner_reference: string;
  attestation_signature: string;
}

interface ManifestLike {
  tenant_id: string;
  category_code: string;
  manifest_id: string;
  generated_at: string;
  scope: {
    provider_references: string[];
    account_references: string[];
    project_references: string[];
    region_references: string[];
  };
  scope_sha256: string;
  sources: Array<{
    collection_run_reference: string;
    started_at: string;
    completed_at: string;
    result_artifact_reference: string;
    pagination_proof_reference: string;
  }>;
  provider_scope_attestations: ExternalInventoryProviderScopeAttestation[];
}

interface TrustedScopeKey {
  keyId: string;
  ownerReference: string;
  providerReferences: string[];
  publicKeyPem: string;
}

export interface ProviderScopeArtifactReader {
  readVerifiedArtifact(reference: string, expectedDigest: string): Promise<{
    reference: string;
    sha256: string;
    sizeBytes: number;
    bytes: Buffer;
  }>;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function safeReference(value: unknown, field: string): string {
  if (typeof value !== 'string' || !REFERENCE.test(value) || value.includes('://')
    || /(secret|password|credential|access[-_]?key|token)/i.test(value)) {
    throw new Error(field + ' must be a non-secret opaque reference');
  }
  return value;
}

function safeArtifactReference(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ARTIFACT_REFERENCE.test(value)
    || /(secret|password|credential|access[-_]?key|token)/i.test(value)) {
    throw new Error(field + ' must be a non-secret opaque single-component artifact ID');
  }
  return value;
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(field + ' must be an array');
  const values = value.map((item, index) => safeReference(item, field + '[' + index + ']')).sort();
  if (new Set(values).size !== values.length) throw new Error(field + ' must not contain duplicates');
  return values;
}

function timestamp(value: unknown, field: string, now: number): number {
  if (typeof value !== 'string' || !value.trim()) throw new Error(field + ' must be an ISO timestamp');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > now + MAX_CLOCK_SKEW_MS || parsed < now - MAX_AGE_MS) {
    throw new Error(field + ' must be current and no more than 30 days old');
  }
  return parsed;
}

function digest(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SHA256.test(value)) throw new Error(field + ' must be a lowercase SHA-256 digest');
  return value;
}

function size(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > MAX_ARTIFACT_BYTES) {
    throw new Error(field + ' must be a positive byte count no greater than 16 MiB');
  }
  return value as number;
}

function canonicalProviderScope(value: {
  provider_reference: string;
  account_references: string[];
  project_references: string[];
  region_references: string[];
}): string {
  return JSON.stringify({
    provider_reference: value.provider_reference,
    account_references: [...value.account_references].sort(),
    project_references: [...value.project_references].sort(),
    region_references: [...value.region_references].sort(),
  });
}

export function digestExternalInventoryProviderScope(value: {
  provider_reference: string;
  account_references: string[];
  project_references: string[];
  region_references: string[];
}): string {
  return createHash('sha256').update(canonicalProviderScope(value), 'utf8').digest('hex');
}

/**
 * Stable Ed25519 wire claims. The manifest, tenant and global/provider-specific scope
 * digests prevent replay across inventories; distinct scope-attester trust keys prevent
 * a collector from self-asserting its own read-only authority.
 */
export function canonicalizeExternalInventoryProviderScopeAttestation(
  attestation: ExternalInventoryProviderScopeAttestation,
  context: { tenantId: string; categoryCode: string; manifestId: string; scopeSha256: string },
): string {
  return JSON.stringify({
    schema: EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA,
    attestationKeyId: attestation.attestation_key_id,
    attestationOwnerReference: attestation.attestation_owner_reference,
    tenantId: context.tenantId.toLowerCase(),
    categoryCode: context.categoryCode,
    manifestId: context.manifestId.toLowerCase(),
    scopeSha256: context.scopeSha256,
    providerReference: attestation.provider_reference,
    principalReference: attestation.principal_reference,
    principalType: attestation.principal_type,
    sessionReference: attestation.session_reference,
    accountReferences: [...attestation.account_references].sort(),
    projectReferences: [...attestation.project_references].sort(),
    regionReferences: [...attestation.region_references].sort(),
    providerScopeSha256: attestation.provider_scope_sha256,
    identityArtifactReference: attestation.identity_artifact_reference,
    identityArtifactSha256: attestation.identity_artifact_sha256,
    identityArtifactSizeBytes: attestation.identity_artifact_size_bytes,
    permissionArtifactReference: attestation.permission_artifact_reference,
    permissionArtifactSha256: attestation.permission_artifact_sha256,
    permissionArtifactSizeBytes: attestation.permission_artifact_size_bytes,
    enumerationArtifactReference: attestation.enumeration_artifact_reference,
    enumerationArtifactSha256: attestation.enumeration_artifact_sha256,
    enumerationArtifactSizeBytes: attestation.enumeration_artifact_size_bytes,
    auditArtifactReference: attestation.audit_artifact_reference,
    auditArtifactSha256: attestation.audit_artifact_sha256,
    auditArtifactSizeBytes: attestation.audit_artifact_size_bytes,
    sourceCollectionRunReferences: [...attestation.source_collection_run_references].sort(),
    attestedAt: attestation.attested_at,
  });
}

function loadTrustedScopeKeys(
  raw: string | undefined,
  collectorTrustRaw: string | undefined,
): Map<string, TrustedScopeKey> {
  if (!raw?.trim()) {
    throw new ServiceUnavailableException('external inventory provider-scope attestation trust is not configured');
  }
  if (raw.length > 128 * 1024) {
    throw new ServiceUnavailableException('external inventory provider-scope trusted-key configuration exceeds the size limit');
  }
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch {
    throw new ServiceUnavailableException('external inventory provider-scope trusted-key configuration is invalid');
  }
  if (!Array.isArray(decoded) || decoded.length < 1 || decoded.length > MAX_TRUSTED_KEYS) {
    throw new ServiceUnavailableException('external inventory provider-scope trusted-key configuration is invalid');
  }

  const collectorFingerprints = new Set<string>();
  if (collectorTrustRaw?.trim()) {
    try {
      const collectorKeys = JSON.parse(collectorTrustRaw) as unknown;
      if (Array.isArray(collectorKeys)) for (const entry of collectorKeys) {
        const item = object(entry);
        if (typeof item?.publicKeyPem === 'string') {
          const key = createPublicKey(item.publicKeyPem);
          collectorFingerprints.add(createHash('sha256')
            .update(key.export({ type: 'spki', format: 'der' })).digest('hex'));
        }
      }
    } catch {
      throw new ServiceUnavailableException('external inventory source trusted-key configuration is invalid');
    }
  }

  const keys = new Map<string, TrustedScopeKey>();
  const fingerprints = new Set<string>();
  for (const candidate of decoded) {
    const entry = object(candidate);
    if (!entry || typeof entry.keyId !== 'string' || !KEY_ID.test(entry.keyId)
      || typeof entry.ownerReference !== 'string' || !REFERENCE.test(entry.ownerReference)
      || entry.ownerReference.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(entry.ownerReference)
      || !Array.isArray(entry.providerReferences) || entry.providerReferences.length < 1
      || entry.providerReferences.some((provider) => typeof provider !== 'string' || !REFERENCE.test(provider)
        || provider.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(provider))
      || new Set(entry.providerReferences).size !== entry.providerReferences.length
      || typeof entry.publicKeyPem !== 'string' || entry.publicKeyPem.length > 4096
      || !entry.publicKeyPem.includes('-----BEGIN PUBLIC KEY-----') || entry.publicKeyPem.includes('PRIVATE KEY')
      || keys.has(entry.keyId)) {
      throw new ServiceUnavailableException('external inventory provider-scope trusted-key configuration is invalid');
    }
    let publicKey: ReturnType<typeof createPublicKey>;
    try {
      publicKey = createPublicKey(entry.publicKeyPem);
      if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 is required');
    } catch {
      throw new ServiceUnavailableException('external inventory provider-scope trusted-key configuration is invalid');
    }
    const fingerprint = createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    if (fingerprints.has(fingerprint) || collectorFingerprints.has(fingerprint)) {
      throw new ServiceUnavailableException('provider-scope attesters must use keys distinct from source collectors');
    }
    fingerprints.add(fingerprint);
    keys.set(entry.keyId, {
      keyId: entry.keyId,
      ownerReference: entry.ownerReference,
      providerReferences: entry.providerReferences as string[],
      publicKeyPem: entry.publicKeyPem,
    });
  }
  return keys;
}

function verifyScopeAttestationSignature(
  attestation: ExternalInventoryProviderScopeAttestation,
  context: { tenantId: string; categoryCode: string; manifestId: string; scopeSha256: string },
  trustedKeys: Map<string, TrustedScopeKey>,
): void {
  if (typeof attestation.attestation_key_id !== 'string' || !KEY_ID.test(attestation.attestation_key_id)
    || typeof attestation.attestation_owner_reference !== 'string' || !REFERENCE.test(attestation.attestation_owner_reference)
      || attestation.attestation_owner_reference.includes('://')
      || /(secret|password|credential|access[-_]?key|token)/i.test(attestation.attestation_owner_reference)
    || typeof attestation.attestation_signature !== 'string' || !SIGNATURE.test(attestation.attestation_signature)) {
    throw new Error('provider-scope attestation signing metadata is invalid');
  }
  const key = trustedKeys.get(attestation.attestation_key_id);
  if (!key || key.ownerReference !== attestation.attestation_owner_reference
    || !key.providerReferences.includes(attestation.provider_reference)) {
    throw new Error('provider-scope attestation signer is not independently trusted for ' + attestation.provider_reference);
  }
  const signature = Buffer.from(attestation.attestation_signature, 'base64url');
  if (signature.length !== 64 || signature.toString('base64url') !== attestation.attestation_signature) {
    throw new Error('provider-scope attestation signature is not canonical');
  }
  const claims = Buffer.from(canonicalizeExternalInventoryProviderScopeAttestation(attestation, context), 'utf8');
  if (!verify(null, claims, createPublicKey(key.publicKeyPem), signature)) {
    throw new Error('provider-scope attestation signature does not match its claims');
  }
}


export function validateExternalInventoryProviderScopeAttestations(
  manifestValue: unknown,
  nowValue: number = Date.now(),
  trustedScopeKeysJson: string | undefined = process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON,
  collectorTrustJson: string | undefined = process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON,
): ExternalInventoryProviderScopeAttestation[] {
  const manifest = object(manifestValue) as unknown as ManifestLike | null;
  if (!manifest || !Array.isArray(manifest.sources) || !Array.isArray(manifest.provider_scope_attestations)) {
    throw new Error('provider_scope_attestations must be an array in the external inventory manifest');
  }
  const trustedKeys = loadTrustedScopeKeys(trustedScopeKeysJson, collectorTrustJson);
  const providerReferences = stringArray(manifest.scope?.provider_references, 'scope.provider_references');
  const globalAccounts = stringArray(manifest.scope?.account_references, 'scope.account_references');
  const globalProjects = stringArray(manifest.scope?.project_references, 'scope.project_references');
  const globalRegions = stringArray(manifest.scope?.region_references, 'scope.region_references');
  const sourceRuns = stringArray(manifest.sources.map((source) => source.collection_run_reference), 'source_collection_run_references');
  const generatedAt = timestamp(manifest.generated_at, 'generated_at', nowValue);
  if (manifest.provider_scope_attestations.length !== providerReferences.length) {
    throw new Error('each declared provider reference must have exactly one independent provider-scope attestation');
  }

  const seenProviders = new Set<string>();
  const seenArtifacts = new Set<string>();
  const coveredAccounts = new Set<string>();
  const coveredProjects = new Set<string>();
  const coveredRegions = new Set<string>();
  for (const source of manifest.sources) {
    for (const reference of [source.result_artifact_reference, source.pagination_proof_reference]) {
      safeArtifactReference(reference, 'source artifact reference');
      seenArtifacts.add(reference);
    }
  }
  for (const candidate of manifest.provider_scope_attestations) {
    const attestation = object(candidate) as (Record<string, unknown> & Partial<ExternalInventoryProviderScopeAttestation>) | null;
    if (!attestation) throw new Error('provider-scope attestation must be an object');
    assertAllowedFields(attestation, [
      'schema', 'provider_reference', 'principal_reference', 'principal_type', 'session_reference',
      'account_references', 'project_references', 'region_references', 'provider_scope_sha256',
      'identity_artifact_reference', 'identity_artifact_sha256', 'identity_artifact_size_bytes',
      'permission_artifact_reference', 'permission_artifact_sha256', 'permission_artifact_size_bytes',
      'enumeration_artifact_reference', 'enumeration_artifact_sha256', 'enumeration_artifact_size_bytes',
      'audit_artifact_reference', 'audit_artifact_sha256', 'audit_artifact_size_bytes',
      'source_collection_run_references', 'attested_at', 'attestation_key_id',
      'attestation_owner_reference', 'attestation_signature',
    ], 'provider-scope attestation');
    if (attestation.schema !== EXTERNAL_INVENTORY_PROVIDER_SCOPE_ATTESTATION_SCHEMA) {
      throw new Error('provider-scope attestation schema is unsupported');
    }
    const providerReference = safeReference(attestation.provider_reference, 'provider_reference');
    if (!providerReferences.includes(providerReference) || seenProviders.has(providerReference)) {
      throw new Error('provider-scope attestations must uniquely cover every declared provider reference');
    }
    seenProviders.add(providerReference);
    const principalReference = safeReference(attestation.principal_reference, 'principal_reference');
    if (typeof attestation.principal_type !== 'string' || !PRINCIPAL_TYPES.has(attestation.principal_type)) {
      throw new Error('provider-scope principal_type is unsupported');
    }
    safeReference(attestation.session_reference, 'session_reference');

    const accounts = stringArray(attestation.account_references, 'provider_scope.account_references');
    const projects = stringArray(attestation.project_references, 'provider_scope.project_references');
    const regions = stringArray(attestation.region_references, 'provider_scope.region_references');
    for (const item of accounts) {
      if (!globalAccounts.includes(item) || coveredAccounts.has(item)) throw new Error('provider-scope account coverage is missing, duplicated or outside the declared scope');
      coveredAccounts.add(item);
    }
    for (const item of projects) {
      if (!globalProjects.includes(item) || coveredProjects.has(item)) throw new Error('provider-scope project coverage is missing, duplicated or outside the declared scope');
      coveredProjects.add(item);
    }
    for (const item of regions) {
      if (!globalRegions.includes(item) || coveredRegions.has(item)) throw new Error('provider-scope region coverage is missing, duplicated or outside the declared scope');
      coveredRegions.add(item);
    }
    const providerScope = {
      provider_reference: providerReference,
      account_references: accounts,
      project_references: projects,
      region_references: regions,
    };
    const providerScopeDigest = digestExternalInventoryProviderScope(providerScope);
    if (attestation.provider_scope_sha256 !== providerScopeDigest) {
      throw new Error('provider-scope attestation provider_scope_sha256 does not match its canonical provider scope');
    }
    if (attestation.source_collection_run_references === undefined) {
      throw new Error('provider-scope attestation must bind every source collection run');
    }
    const collectionRuns = stringArray(attestation.source_collection_run_references, 'source_collection_run_references');
    if (JSON.stringify(collectionRuns) !== JSON.stringify(sourceRuns)) {
      throw new Error('provider-scope audit evidence must bind exactly every signed source collection run');
    }

    const artifacts = [
      ['identity', attestation.identity_artifact_reference, attestation.identity_artifact_sha256, attestation.identity_artifact_size_bytes],
      ['permission', attestation.permission_artifact_reference, attestation.permission_artifact_sha256, attestation.permission_artifact_size_bytes],
      ['enumeration', attestation.enumeration_artifact_reference, attestation.enumeration_artifact_sha256, attestation.enumeration_artifact_size_bytes],
      ['audit', attestation.audit_artifact_reference, attestation.audit_artifact_sha256, attestation.audit_artifact_size_bytes],
    ] as const;
    for (const [label, referenceValue, digestValue, sizeValue] of artifacts) {
      const reference = safeArtifactReference(referenceValue, label + '_artifact_reference');
      if (seenArtifacts.has(reference)) throw new Error('provider-scope evidence artifact references must be unique');
      seenArtifacts.add(reference);
      digest(digestValue, label + '_artifact_sha256');
      size(sizeValue, label + '_artifact_size_bytes');
    }

    const attestedAt = timestamp(attestation.attested_at, 'provider_scope.attested_at', nowValue);
    if (attestedAt < generatedAt - 24 * 60 * 60 * 1000 || attestedAt > generatedAt + MAX_CLOCK_SKEW_MS) {
      throw new Error('provider-scope attestation must be completed within 24 hours before manifest generation');
    }
    verifyScopeAttestationSignature(attestation as unknown as ExternalInventoryProviderScopeAttestation, {
      tenantId: manifest.tenant_id,
      categoryCode: manifest.category_code,
      manifestId: manifest.manifest_id,
      scopeSha256: manifest.scope_sha256,
    }, trustedKeys);

    // Ensure every global account/project/region is attributed to exactly one provider.
  }
  if (JSON.stringify([...coveredAccounts].sort()) !== JSON.stringify(globalAccounts)
    || JSON.stringify([...coveredProjects].sort()) !== JSON.stringify(globalProjects)
    || JSON.stringify([...coveredRegions].sort()) !== JSON.stringify(globalRegions)) {
    throw new Error('provider-scope attestations do not cover the complete declared account/project/region scope');
  }
  return manifest.provider_scope_attestations as ExternalInventoryProviderScopeAttestation[];
}

function assertAllowedFields(value: Record<string, unknown>, allowed: string[], label: string): void {
  const fields = new Set(allowed);
  if (Object.keys(value).some((field) => !fields.has(field))) {
    throw new Error(label + ' contains unsupported fields; provider credentials and opaque session tokens are not permitted');
  }
}

function parseArtifact(bytes: Buffer, name: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')) as unknown; } catch {
    throw new Error(name + ' evidence artifact must contain valid JSON');
  }
  const artifact = object(parsed);
  if (!artifact) throw new Error(name + ' evidence artifact must be an object');
  return artifact;
}

function assertExactStringArray(actual: unknown, expected: string[], field: string): void {
  const values = stringArray(actual, field);
  if (JSON.stringify(values) !== JSON.stringify([...expected].sort())) {
    throw new Error(field + ' does not match the signed provider-scope attestation');
  }
}

/** Independently re-reads and semantically verifies provider identity, effective
 * permissions, complete scope enumeration, and provider audit artifacts. */
export async function verifyExternalInventoryProviderScopeArtifacts(
  attestations: ExternalInventoryProviderScopeAttestation[],
  manifest: ManifestLike,
  reader: ProviderScopeArtifactReader,
  seenReferences: Set<string>,
  manifestArtifactReference: string,
): Promise<void> {
  const sourceRuns = manifest.sources.map((source) => source.collection_run_reference).sort();
  const sourceStartedAt = Math.min(...manifest.sources.map((source) => Date.parse(source.started_at)));
  const sourceCompletedAt = Math.max(...manifest.sources.map((source) => Date.parse(source.completed_at)));

  for (const attestation of attestations) {
    const expectedArtifacts = [
      { label: 'provider identity', reference: attestation.identity_artifact_reference, sha: attestation.identity_artifact_sha256, sizeBytes: attestation.identity_artifact_size_bytes },
      { label: 'read-only permissions', reference: attestation.permission_artifact_reference, sha: attestation.permission_artifact_sha256, sizeBytes: attestation.permission_artifact_size_bytes },
      { label: 'scope enumeration', reference: attestation.enumeration_artifact_reference, sha: attestation.enumeration_artifact_sha256, sizeBytes: attestation.enumeration_artifact_size_bytes },
      { label: 'provider audit', reference: attestation.audit_artifact_reference, sha: attestation.audit_artifact_sha256, sizeBytes: attestation.audit_artifact_size_bytes },
    ];
    const decoded = new Map<string, Record<string, unknown>>();
    for (const expected of expectedArtifacts) {
      if (expected.reference === manifestArtifactReference || seenReferences.has(expected.reference)) {
        throw new Error('provider-scope evidence artifacts must be distinct from the manifest and all source artifacts');
      }
      seenReferences.add(expected.reference);
      const readBack = await reader.readVerifiedArtifact(expected.reference, expected.sha);
      if (readBack.reference !== expected.reference || readBack.sha256 !== expected.sha
        || readBack.sizeBytes !== expected.sizeBytes || readBack.bytes.length !== expected.sizeBytes) {
        throw new Error(expected.label + ' artifact read-back does not match its signed digest and byte count');
      }
      decoded.set(expected.label, parseArtifact(readBack.bytes, expected.label));
    }

    const identity = decoded.get('provider identity')!;
    assertAllowedFields(identity, ['schema','provider_reference','principal_reference','principal_type','session_reference','identity_verified','provider_request_reference','observed_at'], 'provider identity');
    if (identity.schema !== EXTERNAL_INVENTORY_PROVIDER_IDENTITY_SCHEMA
      || identity.provider_reference !== attestation.provider_reference
      || identity.principal_reference !== attestation.principal_reference
      || identity.principal_type !== attestation.principal_type
      || identity.session_reference !== attestation.session_reference
      || identity.identity_verified !== true) {
      throw new Error('provider identity evidence does not match the independently attested caller identity');
    }
    safeReference(identity.provider_request_reference, 'provider_request_reference');
    timestamp(identity.observed_at, 'provider identity observed_at', Date.now());

    const permissions = decoded.get('read-only permissions')!;
    assertAllowedFields(permissions, ['schema','provider_reference','principal_reference','evaluator_reference','evaluated_scope_sha256','evaluation_complete','decision','effective_read_action_count','effective_write_actions','wildcard_write_grants','unresolved_permission_edges','policy_snapshot_sha256','evaluated_at'], 'read-only permission');
    if (permissions.schema !== EXTERNAL_INVENTORY_READ_ONLY_PERMISSION_SCHEMA
      || permissions.provider_reference !== attestation.provider_reference
      || permissions.principal_reference !== attestation.principal_reference
      || permissions.evaluator_reference !== attestation.attestation_owner_reference
      || permissions.evaluated_scope_sha256 !== attestation.provider_scope_sha256
      || permissions.evaluation_complete !== true
      || permissions.decision !== 'READ_ONLY'
      || !Number.isSafeInteger(permissions.effective_read_action_count)
      || (permissions.effective_read_action_count as number) < 1
      || !Array.isArray(permissions.effective_write_actions) || permissions.effective_write_actions.length !== 0
      || !Array.isArray(permissions.wildcard_write_grants) || permissions.wildcard_write_grants.length !== 0
      || !Array.isArray(permissions.unresolved_permission_edges) || permissions.unresolved_permission_edges.length !== 0) {
      throw new Error('effective permission evidence is incomplete or includes write capability');
    }
    digest(permissions.policy_snapshot_sha256, 'policy_snapshot_sha256');
    timestamp(permissions.evaluated_at, 'permission evaluation evaluated_at', Date.now());

    const enumeration = decoded.get('scope enumeration')!;
    assertAllowedFields(enumeration, ['schema','provider_reference','enumeration_complete','pagination_exhausted','pages_fetched','account_references','project_references','region_references','resource_count','enumerator_reference','observed_at'], 'scope enumeration');
    if (enumeration.schema !== EXTERNAL_INVENTORY_SCOPE_ENUMERATION_SCHEMA
      || enumeration.provider_reference !== attestation.provider_reference
      || enumeration.enumeration_complete !== true || enumeration.pagination_exhausted !== true
      || !Number.isSafeInteger(enumeration.pages_fetched) || (enumeration.pages_fetched as number) < 1
      || (enumeration.pages_fetched as number) > MAX_PAGES) {
      throw new Error('provider scope enumeration is incomplete or pagination is not exhausted');
    }
    assertExactStringArray(enumeration.account_references, attestation.account_references, 'enumeration.account_references');
    assertExactStringArray(enumeration.project_references, attestation.project_references, 'enumeration.project_references');
    assertExactStringArray(enumeration.region_references, attestation.region_references, 'enumeration.region_references');
    if (!Number.isSafeInteger(enumeration.resource_count) || (enumeration.resource_count as number) < 0
      || enumeration.resource_count !== attestation.account_references.length
        + attestation.project_references.length + attestation.region_references.length) {
      throw new Error('provider scope enumeration resource_count does not reconcile to its scope references');
    }
    safeReference(enumeration.enumerator_reference, 'enumerator_reference');
    timestamp(enumeration.observed_at, 'scope enumeration observed_at', Date.now());

    const audit = decoded.get('provider audit')!;
    assertAllowedFields(audit, ['schema','provider_reference','principal_reference','audit_coverage_complete','audit_source_reference','coverage_start_utc','coverage_end_utc','events','event_count','write_event_count'], 'provider audit');
    if (audit.schema !== EXTERNAL_INVENTORY_PROVIDER_AUDIT_SCHEMA
      || audit.provider_reference !== attestation.provider_reference
      || audit.principal_reference !== attestation.principal_reference
      || audit.audit_coverage_complete !== true) {
      throw new Error('provider-native audit evidence is missing or does not match the attested provider principal');
    }
    safeReference(audit.audit_source_reference, 'audit_source_reference');
    const coverageStart = timestamp(audit.coverage_start_utc, 'audit.coverage_start_utc', Date.now());
    const coverageEnd = timestamp(audit.coverage_end_utc, 'audit.coverage_end_utc', Date.now());
    if (coverageStart > sourceStartedAt || coverageEnd < sourceCompletedAt || coverageEnd < coverageStart) {
      throw new Error('provider audit coverage does not span every source collection run');
    }
    if (!Array.isArray(audit.events) || audit.events.length < sourceRuns.length
      || !Number.isSafeInteger(audit.event_count) || audit.event_count !== audit.events.length) {
      throw new Error('provider audit evidence must include the declared events and event_count');
    }
    const coveredRuns = new Set<string>();
    for (const eventValue of audit.events) {
      const event = object(eventValue);
      if (!event) throw new Error('provider audit event must be an object');
      assertAllowedFields(event, ['collection_run_reference','request_reference','operation'], 'provider audit event');
      const runReference = safeReference(event.collection_run_reference, 'audit.event.collection_run_reference');
      safeReference(event.request_reference, 'audit.event.request_reference');
      if (!sourceRuns.includes(runReference) || !READ_ONLY_AUDIT_OPERATIONS.has(String(event.operation))) {
        throw new Error('provider audit evidence contains an unknown run or non-read operation');
      }
      coveredRuns.add(runReference);
    }
    if ([...coveredRuns].sort().join('|') !== sourceRuns.join('|')) {
      throw new Error('provider audit evidence does not cover every signed source collection run');
    }
    if (audit.write_event_count !== 0) {
      throw new Error('provider audit evidence contains a write event');
    }
  }
}
