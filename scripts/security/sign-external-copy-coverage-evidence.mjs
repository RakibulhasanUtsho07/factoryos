#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

const STORE_KINDS = new Set([
  'OBJECT_STORAGE', 'CACHE', 'SEARCH_INDEX', 'VECTOR_STORE',
  'LEARNING_ARTIFACT', 'EXTERNAL_PROVIDER', 'REPLICA', 'BACKUP', 'UNCLASSIFIED_EXTERNAL_STORE',
]);
const INVENTORY_SOURCE_KINDS = [
  'TENANT_SCOPE_CATALOG', 'RESOURCE_TYPE_CATALOG', 'IAM_WRITER_PRINCIPALS',
  'REPLICATION_AND_DELIVERY', 'SCHEDULED_AND_DELAYED_WRITERS',
  'RESTORE_AND_DR_PATHS', 'SECONDARY_EXTERNAL_STORES',
];
const INVENTORY_STORE_KINDS = new Set([
  'OBJECT_STORAGE', 'CACHE', 'SEARCH_INDEX', 'VECTOR_STORE',
  'LEARNING_ARTIFACT', 'EXTERNAL_PROVIDER', 'REPLICA', 'BACKUP',
]);
const SAFE_INVENTORY_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const SAFE_ARTIFACT_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const MAX_SOURCE_RESULT_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_PAGINATION_PROOF_ARTIFACT_BYTES = 16 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SOURCE_COMPLETION_AGE_MS = 24 * 60 * 60 * 1000;

function validateExternalInventoryManifest(bytes, body, tenantId) {
  if (body.store_kind !== 'UNCLASSIFIED_EXTERNAL_STORE' || body.disposition !== 'NOT_APPLICABLE') return;
  const fail = (reason) => {
    throw new Error('UNCLASSIFIED_EXTERNAL_STORE NOT_APPLICABLE requires a complete, current, scope-bound external inventory manifest: ' + reason);
  };
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch { fail('evidence is not valid JSON'); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
    || manifest.schema !== 'factoryos.external-store-inventory/v5'
    || typeof manifest.tenant_id !== 'string' || manifest.tenant_id.toLowerCase() !== tenantId.toLowerCase()
    || manifest.category_code !== body.category_code
    || typeof manifest.manifest_id !== 'string' || !UUID.test(manifest.manifest_id)) {
    fail('schema, tenant, category or manifest ID mismatch');
  }
  const now = Date.now();
  const validTime = (value) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed <= now + 5 * 60 * 1000
      && parsed >= now - 30 * 24 * 60 * 60 * 1000 ? parsed : null;
  };
  const generatedAt = validTime(manifest.generated_at);
  if (generatedAt === null) fail('generated_at is stale or invalid');
  if (manifest.inventory_complete !== true || manifest.unclassified_store_count !== 0) fail('inventory is incomplete or contains an unclassified store');
  if (!Array.isArray(manifest.discovered_store_kinds)
    || manifest.discovered_store_kinds.some((kind) => typeof kind !== 'string' || !INVENTORY_STORE_KINDS.has(kind))
    || new Set(manifest.discovered_store_kinds).size !== manifest.discovered_store_kinds.length) fail('discovered store kinds are not a unique known catalog');
  const scope = manifest.scope;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) fail('scope must be an object');
  const normalizedScope = {};
  for (const field of ['provider_references', 'account_references', 'project_references', 'region_references']) {
    if (!Array.isArray(scope[field])) fail('scope.' + field + ' must be an array');
    const values = scope[field];
    if (values.some((value) => typeof value !== 'string' || !SAFE_INVENTORY_REFERENCE.test(value)
      || value.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(value))
      || new Set(values).size !== values.length) fail('scope.' + field + ' contains an invalid or duplicate reference');
    normalizedScope[field] = [...values].sort();
  }
  if (normalizedScope.provider_references.length + normalizedScope.account_references.length
    + normalizedScope.project_references.length === 0) fail('scope does not identify a provider, account or project');
  const scopeDigest = createHash('sha256').update(JSON.stringify(normalizedScope), 'utf8').digest('hex');
  if (manifest.scope_sha256 !== scopeDigest) fail('canonical scope digest does not match');
  if (!Array.isArray(manifest.sources) || manifest.sources.length !== INVENTORY_SOURCE_KINDS.length) {
    fail('required discovery source set is incomplete');
  }
  const rawTrust = process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON;
  if (!rawTrust?.trim() || rawTrust.length > 256 * 1024) {
    fail('independent source receipt trust is not configured or exceeds the size limit');
  }
  let parsedTrust;
  try { parsedTrust = JSON.parse(rawTrust); } catch { fail('source receipt trusted-key configuration is invalid'); }
  if (!Array.isArray(parsedTrust) || parsedTrust.length < 1 || parsedTrust.length > 200) {
    fail('source receipt trusted-key configuration is invalid');
  }
  const trustedKeys = new Map();
  const publicKeyFingerprints = new Set();
  for (const entry of parsedTrust) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.keyId !== 'string' || !KEY_ID.test(entry.keyId)
      || typeof entry.ownerReference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(entry.ownerReference)
      || entry.ownerReference.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(entry.ownerReference)
      || !Array.isArray(entry.sourceKinds) || entry.sourceKinds.length < 1
      || entry.sourceKinds.some((kind) => !INVENTORY_SOURCE_KINDS.includes(kind))
      || new Set(entry.sourceKinds).size !== entry.sourceKinds.length
      || typeof entry.publicKeyPem !== 'string' || entry.publicKeyPem.length > 4096
      || !entry.publicKeyPem.includes('-----BEGIN PUBLIC KEY-----')
      || entry.publicKeyPem.includes('PRIVATE KEY') || trustedKeys.has(entry.keyId)) {
      fail('source receipt trusted-key configuration is invalid');
    }
    let publicKey;
    try {
      publicKey = createPublicKey(entry.publicKeyPem);
      if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 is required');
    } catch {
      fail('source receipt trusted-key configuration is invalid');
    }
    const fingerprint = createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    if (publicKeyFingerprints.has(fingerprint)) fail('source receipt trusted-key configuration contains a duplicate public key');
    publicKeyFingerprints.add(fingerprint);
    trustedKeys.set(entry.keyId, entry);
  }

  const seen = new Set();
  const collectionRuns = new Set();
  const resultArtifactReferences = new Set();
  for (const source of manifest.sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)
      || !INVENTORY_SOURCE_KINDS.includes(source.source_kind) || seen.has(source.source_kind)) {
      fail('discovery source is missing, duplicated or unsupported');
    }
    seen.add(source.source_kind);
    if (typeof source.source_reference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(source.source_reference)
      || source.source_reference.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(source.source_reference)
      || typeof source.collection_run_reference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(source.collection_run_reference)
      || collectionRuns.has(source.collection_run_reference)
      || source.status !== 'COMPLETE' || source.pagination_exhausted !== true
      || !Number.isSafeInteger(source.pages_fetched) || source.pages_fetched < 1 || source.pages_fetched > 10000
      || !Number.isSafeInteger(source.item_count) || source.item_count < 0
      || typeof source.result_sha256 !== 'string' || !SHA256.test(source.result_sha256)
      || typeof source.result_artifact_reference !== 'string' || !SAFE_ARTIFACT_REFERENCE.test(source.result_artifact_reference)
      || resultArtifactReferences.has(source.result_artifact_reference)
      || !Number.isSafeInteger(source.result_artifact_size_bytes) || source.result_artifact_size_bytes < 1
      || source.result_artifact_size_bytes > MAX_SOURCE_RESULT_ARTIFACT_BYTES
      || typeof source.query_sha256 !== 'string' || !SHA256.test(source.query_sha256)
      || typeof source.pagination_proof_reference !== 'string'
      || !SAFE_ARTIFACT_REFERENCE.test(source.pagination_proof_reference)
      || source.pagination_proof_reference === source.result_artifact_reference
      || source.result_artifact_reference === body.evidence_reference
      || source.pagination_proof_reference === body.evidence_reference
      || /(secret|password|credential|access[-_]?key|token)/i.test(source.result_artifact_reference)
      || /(secret|password|credential|access[-_]?key|token)/i.test(source.pagination_proof_reference)
      || resultArtifactReferences.has(source.pagination_proof_reference)
      || typeof source.pagination_proof_sha256 !== 'string' || !SHA256.test(source.pagination_proof_sha256)
      || !Number.isSafeInteger(source.pagination_proof_size_bytes) || source.pagination_proof_size_bytes < 1
      || source.pagination_proof_size_bytes > MAX_PAGINATION_PROOF_ARTIFACT_BYTES
      || source.scope_sha256 !== scopeDigest
      || typeof source.attestation_key_id !== 'string' || !KEY_ID.test(source.attestation_key_id)
      || typeof source.attestation_owner_reference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(source.attestation_owner_reference)
      || typeof source.attestation_signature !== 'string' || !SIGNATURE.test(source.attestation_signature)) {
      fail('discovery source is incomplete or not bound to the declared scope');
    }
    collectionRuns.add(source.collection_run_reference);
    resultArtifactReferences.add(source.result_artifact_reference);
    resultArtifactReferences.add(source.pagination_proof_reference);
    const startedAt = validTime(source.started_at);
    const completedAt = validTime(source.completed_at);
    if (startedAt === null || completedAt === null || completedAt < startedAt) {
      fail('discovery source timestamps are invalid or incomplete');
    }
    if (startedAt < generatedAt - MAX_SOURCE_COMPLETION_AGE_MS
      || completedAt > generatedAt + 5 * 60 * 1000) {
      fail('discovery source receipts must complete within 24 hours before manifest generation');
    }
    const trustedKey = trustedKeys.get(source.attestation_key_id);
    if (!trustedKey || trustedKey.ownerReference !== source.attestation_owner_reference
      || !trustedKey.sourceKinds.includes(source.source_kind)) {
      fail('source receipt signer is not independently trusted for ' + source.source_kind);
    }
    const signature = Buffer.from(source.attestation_signature, 'base64url');
    if (signature.length !== 64 || signature.toString('base64url') !== source.attestation_signature) {
      fail('source receipt signature is not canonical');
    }
    const receiptClaims = JSON.stringify({
      schema: 'factoryos.external-store-inventory-source-receipt/v3',
      attestationKeyId: source.attestation_key_id,
      attestationOwnerReference: source.attestation_owner_reference,
      tenantId: tenantId.toLowerCase(),
      categoryCode: body.category_code,
      manifestId: manifest.manifest_id.toLowerCase(),
      sourceKind: source.source_kind,
      sourceReference: source.source_reference,
      collectionRunReference: source.collection_run_reference,
      status: source.status,
      paginationExhausted: source.pagination_exhausted,
      pagesFetched: source.pages_fetched,
      itemCount: source.item_count,
      resultSha256: source.result_sha256,
      resultArtifactReference: source.result_artifact_reference,
      resultArtifactSizeBytes: source.result_artifact_size_bytes,
      querySha256: source.query_sha256,
      paginationProofReference: source.pagination_proof_reference,
      paginationProofSha256: source.pagination_proof_sha256,
      paginationProofSizeBytes: source.pagination_proof_size_bytes,
      scopeSha256: source.scope_sha256,
      startedAt: source.started_at,
      completedAt: source.completed_at,
    });
    if (!verify(null, Buffer.from(receiptClaims, 'utf8'),
      createPublicKey(trustedKey.publicKeyPem), signature)) {
      fail('source receipt signature does not match its claims for ' + source.source_kind);
    }
  }
  if (INVENTORY_SOURCE_KINDS.some((kind) => !seen.has(kind))) fail('required discovery source is missing');

  const scopeAttestations = manifest.provider_scope_attestations;
  if (!Array.isArray(scopeAttestations) || scopeAttestations.length !== normalizedScope.provider_references.length) {
    fail('every provider reference requires an independent provider-scope attestation');
  }
  const rawScopeTrust = process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
  if (!rawScopeTrust?.trim() || rawScopeTrust.length > 128 * 1024) {
    fail('independent provider-scope attester trust is not configured or exceeds the size limit');
  }
  let parsedScopeTrust;
  try { parsedScopeTrust = JSON.parse(rawScopeTrust); } catch { fail('provider-scope trusted-key configuration is invalid'); }
  if (!Array.isArray(parsedScopeTrust) || parsedScopeTrust.length < 1 || parsedScopeTrust.length > 100) {
    fail('provider-scope trusted-key configuration is invalid');
  }
  const scopeTrustedKeys = new Map();
  const scopeFingerprints = new Set();
  for (const entry of parsedScopeTrust) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.keyId !== 'string' || !KEY_ID.test(entry.keyId)
      || typeof entry.ownerReference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(entry.ownerReference)
      || entry.ownerReference.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(entry.ownerReference)
      || !Array.isArray(entry.providerReferences) || entry.providerReferences.length < 1
      || entry.providerReferences.some((provider) => typeof provider !== 'string' || !SAFE_INVENTORY_REFERENCE.test(provider)
        || provider.includes('://') || /(secret|password|credential|access[-_]?key|token)/i.test(provider))
      || new Set(entry.providerReferences).size !== entry.providerReferences.length
      || typeof entry.publicKeyPem !== 'string' || entry.publicKeyPem.length > 4096
      || !entry.publicKeyPem.includes('-----BEGIN PUBLIC KEY-----')
      || entry.publicKeyPem.includes('PRIVATE KEY') || scopeTrustedKeys.has(entry.keyId)) {
      fail('provider-scope trusted-key configuration is invalid');
    }
    let publicKey;
    try {
      publicKey = createPublicKey(entry.publicKeyPem);
      if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 is required');
    } catch { fail('provider-scope trusted-key configuration is invalid'); }
    const fingerprint = createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    if (scopeFingerprints.has(fingerprint) || publicKeyFingerprints.has(fingerprint)) {
      fail('provider-scope attesters must use keys distinct from source collectors');
    }
    scopeFingerprints.add(fingerprint);
    scopeTrustedKeys.set(entry.keyId, entry);
  }

  const coveredProviders = new Set();
  const coveredAccounts = new Set();
  const coveredProjects = new Set();
  const coveredRegions = new Set();
  const providerArtifacts = new Set(resultArtifactReferences);
  const sourceRuns = [...collectionRuns].sort();
  for (const attestation of scopeAttestations) {
    const allowedAttestationFields = new Set([
      'schema', 'provider_reference', 'principal_reference', 'principal_type', 'session_reference',
      'account_references', 'project_references', 'region_references', 'provider_scope_sha256',
      'identity_artifact_reference', 'identity_artifact_sha256', 'identity_artifact_size_bytes',
      'permission_artifact_reference', 'permission_artifact_sha256', 'permission_artifact_size_bytes',
      'enumeration_artifact_reference', 'enumeration_artifact_sha256', 'enumeration_artifact_size_bytes',
      'audit_artifact_reference', 'audit_artifact_sha256', 'audit_artifact_size_bytes',
      'source_collection_run_references', 'attested_at', 'attestation_key_id',
      'attestation_owner_reference', 'attestation_signature',
    ]);
    if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation)
      || Object.keys(attestation).some((field) => !allowedAttestationFields.has(field))
      || attestation.schema !== 'factoryos.external-store-inventory-provider-scope-attestation/v1'
      || typeof attestation.provider_reference !== 'string'
      || !normalizedScope.provider_references.includes(attestation.provider_reference)
      || coveredProviders.has(attestation.provider_reference)
      || typeof attestation.principal_reference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(attestation.principal_reference)
      || /(secret|password|credential|access[-_]?key|token)/i.test(attestation.principal_reference)
      || typeof attestation.principal_type !== 'string'
      || !['FEDERATED_ROLE','IAM_ROLE','SERVICE_PRINCIPAL','WORKLOAD_IDENTITY','MANAGED_IDENTITY'].includes(attestation.principal_type)
      || typeof attestation.session_reference !== 'string' || !SAFE_INVENTORY_REFERENCE.test(attestation.session_reference)
      || /(secret|password|credential|access[-_]?key|token)/i.test(attestation.session_reference)) {
      fail('provider-scope attestation identity or provider binding is invalid');
    }
    coveredProviders.add(attestation.provider_reference);
    const normalizeRefs = (values, field) => {
      if (!Array.isArray(values) || values.some((value) => typeof value !== 'string'
        || !SAFE_INVENTORY_REFERENCE.test(value) || value.includes('://')
        || /(secret|password|credential|access[-_]?key|token)/i.test(value))
        || new Set(values).size !== values.length) fail(field + ' contains invalid or duplicate references');
      return [...values].sort();
    };
    const accounts = normalizeRefs(attestation.account_references, 'provider-scope account_references');
    const projects = normalizeRefs(attestation.project_references, 'provider-scope project_references');
    const regions = normalizeRefs(attestation.region_references, 'provider-scope region_references');
    for (const [values, global, covered, name] of [
      [accounts, normalizedScope.account_references, coveredAccounts, 'account'],
      [projects, normalizedScope.project_references, coveredProjects, 'project'],
      [regions, normalizedScope.region_references, coveredRegions, 'region'],
    ]) {
      for (const value of values) {
        if (!global.includes(value) || covered.has(value)) fail('provider-scope ' + name + ' coverage is outside or duplicates the declared scope');
        covered.add(value);
      }
    }
    const providerScopeSha = createHash('sha256').update(JSON.stringify({
      provider_reference: attestation.provider_reference,
      account_references: accounts, project_references: projects, region_references: regions,
    }), 'utf8').digest('hex');
    if (attestation.provider_scope_sha256 !== providerScopeSha) fail('provider-scope digest does not match its canonical scope');
    const runs = normalizeRefs(attestation.source_collection_run_references, 'source_collection_run_references');
    if (JSON.stringify(runs) !== JSON.stringify(sourceRuns)) fail('provider audit attestation must bind all seven source collection runs');

    const artifacts = [
      ['identity', attestation.identity_artifact_reference, attestation.identity_artifact_sha256, attestation.identity_artifact_size_bytes],
      ['permission', attestation.permission_artifact_reference, attestation.permission_artifact_sha256, attestation.permission_artifact_size_bytes],
      ['enumeration', attestation.enumeration_artifact_reference, attestation.enumeration_artifact_sha256, attestation.enumeration_artifact_size_bytes],
      ['audit', attestation.audit_artifact_reference, attestation.audit_artifact_sha256, attestation.audit_artifact_size_bytes],
    ];
    for (const [kind, reference, sha, size] of artifacts) {
      if (typeof reference !== 'string' || !SAFE_ARTIFACT_REFERENCE.test(reference)
        || /(secret|password|credential|access[-_]?key|token)/i.test(reference)
        || reference === body.evidence_reference || providerArtifacts.has(reference)
        || typeof sha !== 'string' || !SHA256.test(sha)
        || !Number.isSafeInteger(size) || size < 1 || size > MAX_PAGINATION_PROOF_ARTIFACT_BYTES) {
        fail('provider-scope ' + kind + ' artifact identity, digest or size is invalid');
      }
      providerArtifacts.add(reference);
    }
    const attestedAt = validTime(attestation.attested_at);
    if (attestedAt === null || attestedAt < generatedAt - MAX_SOURCE_COMPLETION_AGE_MS
      || attestedAt > generatedAt + 5 * 60 * 1000) {
      fail('provider-scope attestation timestamp is stale or outside manifest generation window');
    }
    if (typeof attestation.attestation_key_id !== 'string' || !KEY_ID.test(attestation.attestation_key_id)
      || typeof attestation.attestation_owner_reference !== 'string'
      || !SAFE_INVENTORY_REFERENCE.test(attestation.attestation_owner_reference)
      || attestation.attestation_owner_reference.includes('://')
      || /(secret|password|credential|access[-_]?key|token)/i.test(attestation.attestation_owner_reference)
      || typeof attestation.attestation_signature !== 'string' || !SIGNATURE.test(attestation.attestation_signature)) {
      fail('provider-scope attestation signing metadata is invalid');
    }
    const trustedScopeKey = scopeTrustedKeys.get(attestation.attestation_key_id);
    if (!trustedScopeKey || trustedScopeKey.ownerReference !== attestation.attestation_owner_reference
      || !trustedScopeKey.providerReferences.includes(attestation.provider_reference)) {
      fail('provider-scope signer is not independently trusted for ' + attestation.provider_reference);
    }
    const scopeSignature = Buffer.from(attestation.attestation_signature, 'base64url');
    if (scopeSignature.length !== 64 || scopeSignature.toString('base64url') !== attestation.attestation_signature) {
      fail('provider-scope attestation signature is not canonical');
    }
    const claims = JSON.stringify({
      schema: 'factoryos.external-store-inventory-provider-scope-attestation/v1',
      attestationKeyId: attestation.attestation_key_id,
      attestationOwnerReference: attestation.attestation_owner_reference,
      tenantId: tenantId.toLowerCase(),
      categoryCode: body.category_code,
      manifestId: manifest.manifest_id.toLowerCase(),
      scopeSha256: scopeDigest,
      providerReference: attestation.provider_reference,
      principalReference: attestation.principal_reference,
      principalType: attestation.principal_type,
      sessionReference: attestation.session_reference,
      accountReferences: accounts,
      projectReferences: projects,
      regionReferences: regions,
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
      sourceCollectionRunReferences: runs,
      attestedAt: attestation.attested_at,
    });
    if (!verify(null, Buffer.from(claims, 'utf8'), createPublicKey(trustedScopeKey.publicKeyPem), scopeSignature)) {
      fail('provider-scope attestation signature does not match its claims');
    }
  }
  if (JSON.stringify([...coveredProviders].sort()) !== JSON.stringify(normalizedScope.provider_references)
    || JSON.stringify([...coveredAccounts].sort()) !== JSON.stringify(normalizedScope.account_references)
    || JSON.stringify([...coveredProjects].sort()) !== JSON.stringify(normalizedScope.project_references)
    || JSON.stringify([...coveredRegions].sort()) !== JSON.stringify(normalizedScope.region_references)) {
    fail('independent provider-scope attestations do not cover the complete declared provider/account/project/region scope');
  }
}

function usage() {
  throw new Error(
    'Usage: node scripts/security/sign-external-copy-coverage-evidence.mjs --payload <api-body.json> --evidence-file <evidence-pack> --private-key-file <ed25519-private.pem> --tenant-id <tenant-uuid>',
  );
}

function argumentsMap(argv) {
  const result = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith('--') || !value || result.has(name)) usage();
    result.set(name, value);
  }
  for (const name of ['--payload', '--evidence-file', '--private-key-file', '--tenant-id']) {
    if (!result.has(name)) usage();
  }
  if (result.size !== 4) usage();
  return result;
}

function requiredString(value, name) {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0) {
    throw new Error(`Payload field ${name} must be a non-empty, unpadded string`);
  }
  return value;
}

function canonicalClaims(body, tenantId) {
  const keyId = requiredString(body.attestation_key_id, 'attestation_key_id');
  const ownerReference = requiredString(body.attestation_owner_reference, 'attestation_owner_reference');
  const dataOwnerReference = requiredString(body.data_owner_reference, 'data_owner_reference');
  const infrastructureOwnerReference = requiredString(body.infrastructure_owner_reference, 'infrastructure_owner_reference');
  if (ownerReference !== dataOwnerReference && ownerReference !== infrastructureOwnerReference) {
    throw new Error('attestation_owner_reference must equal the declared data or infrastructure owner');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(keyId)) throw new Error('Invalid attestation_key_id');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error('--tenant-id must be a UUID');
  }
  if (!/^[a-f0-9]{64}$/.test(requiredString(body.evidence_sha256, 'evidence_sha256'))) {
    throw new Error('evidence_sha256 must be a lowercase SHA-256 digest');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(requiredString(body.evidence_reference, 'evidence_reference'))) {
    throw new Error('evidence_reference must be a single opaque artifact identifier, not a URL or path');
  }
  const evidenceDate = new Date(requiredString(body.evidence_at, 'evidence_at'));
  if (!Number.isFinite(evidenceDate.getTime())) throw new Error('evidence_at must be a valid timestamp');
  const age = Date.now() - evidenceDate.getTime();
  if (age < -5 * 60 * 1000 || age > 30 * 24 * 60 * 60 * 1000) {
    throw new Error('evidence_at must be current and no more than 30 days old');
  }
  const storeKind = requiredString(body.store_kind, 'store_kind');
  if (!STORE_KINDS.has(storeKind)) throw new Error('store_kind is not in the required external-store catalog');
  const disposition = requiredString(body.disposition, 'disposition');
  if (!['SUPPORTED', 'NOT_APPLICABLE', 'UNRESOLVED'].includes(disposition)) throw new Error('Invalid disposition');
  if (storeKind === 'UNCLASSIFIED_EXTERNAL_STORE' && disposition === 'SUPPORTED') {
    throw new Error('UNCLASSIFIED_EXTERNAL_STORE cannot be marked SUPPORTED; classify the discovered store and register its dedicated provider adapter');
  }

  return {
    schema: 'factoryos.external-copy-coverage-evidence-attestation/v1',
    attestationKeyId: keyId,
    attestationOwnerReference: ownerReference,
    tenantId: tenantId.toLowerCase(),
    categoryCode: requiredString(body.category_code, 'category_code'),
    storeKind,
    disposition,
    evidenceReference: body.evidence_reference,
    evidenceSha256: body.evidence_sha256,
    evidenceAt: evidenceDate.toISOString(),
    dataOwnerReference,
    infrastructureOwnerReference,
    policyReference: requiredString(body.policy_reference, 'policy_reference'),
    reason: requiredString(body.reason, 'reason').trim(),
  };
}

function main() {
  const args = argumentsMap(process.argv.slice(2));
  const body = JSON.parse(readFileSync(args.get('--payload'), 'utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Payload must be a JSON object');
  if ('attestation_signature' in body) throw new Error('Remove attestation_signature before signing a new evidence claim');

  const evidencePath = args.get('--evidence-file');
  if (!lstatSync(evidencePath).isFile()) throw new Error('--evidence-file must be a regular file, not a symlink');
  const evidenceBytes = readFileSync(evidencePath);
  const evidenceDigest = createHash('sha256').update(evidenceBytes).digest('hex');
  if (evidenceDigest !== body.evidence_sha256) {
    throw new Error('Evidence pack digest does not match payload evidence_sha256; no signature was created');
  }

  validateExternalInventoryManifest(evidenceBytes, body, args.get('--tenant-id'));
  const privateKey = createPrivateKey(readFileSync(args.get('--private-key-file'), 'utf8'));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Evidence signing key must be Ed25519');
  const claims = canonicalClaims(body, args.get('--tenant-id'));
  const signature = sign(null, Buffer.from(JSON.stringify(claims), 'utf8'), privateKey).toString('base64url');
  process.stdout.write(JSON.stringify({ ...body, attestation_signature: signature }, null, 2) + '\n');
}

try {
  main();
} catch (error) {
  process.stderr.write(`external-copy-coverage attestation refused: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
}
