import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'sign-external-copy-coverage-evidence.mjs');
const tenantId = '28000000-0000-4000-8000-000000000001';
const inventorySourceKinds = [
  'TENANT_SCOPE_CATALOG', 'RESOURCE_TYPE_CATALOG', 'IAM_WRITER_PRINCIPALS',
  'REPLICATION_AND_DELIVERY', 'SCHEDULED_AND_DELAYED_WRITERS',
  'RESTORE_AND_DR_PATHS', 'SECONDARY_EXTERNAL_STORES',
];

function sourceReceiptClaims(receipt, context) {
  return JSON.stringify({
    schema: 'factoryos.external-store-inventory-source-receipt/v3',
    attestationKeyId: receipt.attestation_key_id,
    attestationOwnerReference: receipt.attestation_owner_reference,
    tenantId: context.tenantId.toLowerCase(),
    categoryCode: context.categoryCode,
    manifestId: context.manifestId.toLowerCase(),
    sourceKind: receipt.source_kind,
    sourceReference: receipt.source_reference,
    collectionRunReference: receipt.collection_run_reference,
    status: receipt.status,
    paginationExhausted: receipt.pagination_exhausted,
    pagesFetched: receipt.pages_fetched,
    itemCount: receipt.item_count,
    resultSha256: receipt.result_sha256,
    resultArtifactReference: receipt.result_artifact_reference,
    resultArtifactSizeBytes: receipt.result_artifact_size_bytes,
    querySha256: receipt.query_sha256,
    paginationProofReference: receipt.pagination_proof_reference,
    paginationProofSha256: receipt.pagination_proof_sha256,
    paginationProofSizeBytes: receipt.pagination_proof_size_bytes,
    scopeSha256: receipt.scope_sha256,
    startedAt: receipt.started_at,
    completedAt: receipt.completed_at,
  });
}

function completeInventoryEvidence(categoryCode = 'BUSINESS_DATA') {
  const now = new Date().toISOString();
  const manifestId = '28000000-0000-4000-8000-000000000099';
  const scope = {
    provider_references: ['provider.aws-account-001'],
    account_references: ['account.001'],
    project_references: ['project.factoryos'],
    region_references: ['region.ap-southeast-1'],
  };
  const scopeSha256 = createHash('sha256').update(JSON.stringify(scope), 'utf8').digest('hex');
  const trustedKeys = [];
  const sources = inventorySourceKinds.map((sourceKind) => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keyId = 'collector.' + sourceKind.toLowerCase();
    const ownerReference = 'owner.collector.' + sourceKind.toLowerCase();
    trustedKeys.push({
      keyId,
      ownerReference,
      sourceKinds: [sourceKind],
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    });
    const receipt = {
      source_kind: sourceKind,
      source_reference: 'discovery.' + sourceKind.toLowerCase(),
      collection_run_reference: 'collector-run.' + sourceKind.toLowerCase(),
      status: 'COMPLETE',
      pagination_exhausted: true,
      pages_fetched: 1,
      item_count: 0,
      result_sha256: createHash('sha256').update(sourceKind).digest('hex'),
      result_artifact_reference: 'artifact.' + sourceKind.toLowerCase(),
      result_artifact_size_bytes: sourceKind.length,
      query_sha256: createHash('sha256').update('query:' + sourceKind).digest('hex'),
      pagination_proof_reference: 'artifact.pagination.' + sourceKind.toLowerCase(),
      pagination_proof_sha256: createHash('sha256').update('proof:' + sourceKind).digest('hex'),
      pagination_proof_size_bytes: Buffer.byteLength('proof:' + sourceKind, 'utf8'),
      scope_sha256: scopeSha256,
      started_at: now,
      completed_at: now,
      attestation_key_id: keyId,
      attestation_owner_reference: ownerReference,
    };
    receipt.attestation_signature = sign(
      null,
      Buffer.from(sourceReceiptClaims(receipt, { tenantId, categoryCode, manifestId }), 'utf8'),
      privateKey,
    ).toString('base64url');
    return receipt;
  });

  const providerReference = scope.provider_references[0];
  const accountReferences = [...scope.account_references].sort();
  const projectReferences = [...scope.project_references].sort();
  const regionReferences = [...scope.region_references].sort();
  const providerScopeSha256 = createHash('sha256').update(JSON.stringify({
    provider_reference: providerReference,
    account_references: accountReferences,
    project_references: projectReferences,
    region_references: regionReferences,
  }), 'utf8').digest('hex');
  const { publicKey: scopePublicKey, privateKey: scopePrivateKey } = generateKeyPairSync('ed25519');
  const scopeKeyId = 'scope-attester.aws.v1';
  const scopeOwnerReference = 'owner.scope-attester.aws';
  const sourceRuns = sources.map((source) => source.collection_run_reference).sort();
  const identityBytes = Buffer.from(JSON.stringify({
    schema: 'factoryos.external-inventory-provider-identity-observation/v1',
    provider_reference: providerReference,
    principal_reference: 'principal.aws.inventory-reader',
    principal_type: 'FEDERATED_ROLE',
    session_reference: 'session.inventory.reader.v1',
    identity_verified: true,
    provider_request_reference: 'provider-request.identity.v1',
    observed_at: now,
  }), 'utf8');
  const permissionBytes = Buffer.from(JSON.stringify({
    schema: 'factoryos.external-inventory-read-only-permission-evaluation/v1',
    provider_reference: providerReference,
    principal_reference: 'principal.aws.inventory-reader',
    evaluator_reference: scopeOwnerReference,
    evaluated_scope_sha256: providerScopeSha256,
    evaluation_complete: true,
    decision: 'READ_ONLY',
    effective_read_action_count: 7,
    effective_write_actions: [],
    wildcard_write_grants: [],
    unresolved_permission_edges: [],
    policy_snapshot_sha256: createHash('sha256').update('synthetic-effective-policy-snapshot').digest('hex'),
    evaluated_at: now,
  }), 'utf8');
  const enumerationBytes = Buffer.from(JSON.stringify({
    schema: 'factoryos.external-inventory-provider-scope-enumeration/v1',
    provider_reference: providerReference,
    enumeration_complete: true,
    pagination_exhausted: true,
    pages_fetched: 1,
    account_references: accountReferences,
    project_references: projectReferences,
    region_references: regionReferences,
    resource_count: accountReferences.length + projectReferences.length + regionReferences.length,
    enumerator_reference: 'enumerator.aws.control-plane',
    observed_at: now,
  }), 'utf8');
  const auditEvents = sources.map((source) => ({
    collection_run_reference: source.collection_run_reference,
    request_reference: 'cloudtrail.request.' + source.source_kind.toLowerCase(),
    operation: 'LIST',
  }));
  const auditBytes = Buffer.from(JSON.stringify({
    schema: 'factoryos.external-inventory-provider-audit-evidence/v1',
    provider_reference: providerReference,
    principal_reference: 'principal.aws.inventory-reader',
    audit_coverage_complete: true,
    audit_source_reference: 'cloudtrail.export.aws-account-001',
    coverage_start_utc: new Date(Date.parse(now) - 60_000).toISOString(),
    coverage_end_utc: new Date(Date.parse(now) + 60_000).toISOString(),
    events: auditEvents,
    event_count: auditEvents.length,
    write_event_count: 0,
  }), 'utf8');
  const scopeArtifacts = {
    identity_artifact_reference: 'artifact.scope.identity.v1',
    permission_artifact_reference: 'artifact.scope.permissions.v1',
    enumeration_artifact_reference: 'artifact.scope.enumeration.v1',
    audit_artifact_reference: 'artifact.scope.audit.v1',
  };
  const artifactBytes = {
    identity: identityBytes,
    permission: permissionBytes,
    enumeration: enumerationBytes,
    audit: auditBytes,
  };
  const scopeAttestation = {
    schema: 'factoryos.external-store-inventory-provider-scope-attestation/v1',
    provider_reference: providerReference,
    principal_reference: 'principal.aws.inventory-reader',
    principal_type: 'FEDERATED_ROLE',
    session_reference: 'session.inventory.reader.v1',
    account_references: accountReferences,
    project_references: projectReferences,
    region_references: regionReferences,
    provider_scope_sha256: providerScopeSha256,
    ...scopeArtifacts,
    identity_artifact_sha256: createHash('sha256').update(identityBytes).digest('hex'),
    identity_artifact_size_bytes: identityBytes.length,
    permission_artifact_sha256: createHash('sha256').update(permissionBytes).digest('hex'),
    permission_artifact_size_bytes: permissionBytes.length,
    enumeration_artifact_sha256: createHash('sha256').update(enumerationBytes).digest('hex'),
    enumeration_artifact_size_bytes: enumerationBytes.length,
    audit_artifact_sha256: createHash('sha256').update(auditBytes).digest('hex'),
    audit_artifact_size_bytes: auditBytes.length,
    source_collection_run_references: sourceRuns,
    attested_at: now,
    attestation_key_id: scopeKeyId,
    attestation_owner_reference: scopeOwnerReference,
  };
  const scopeClaims = JSON.stringify({
    schema: 'factoryos.external-store-inventory-provider-scope-attestation/v1',
    attestationKeyId: scopeKeyId,
    attestationOwnerReference: scopeOwnerReference,
    tenantId: tenantId.toLowerCase(),
    categoryCode,
    manifestId: manifestId.toLowerCase(),
    scopeSha256,
    providerReference,
    principalReference: scopeAttestation.principal_reference,
    principalType: scopeAttestation.principal_type,
    sessionReference: scopeAttestation.session_reference,
    accountReferences,
    projectReferences,
    regionReferences,
    providerScopeSha256,
    identityArtifactReference: scopeArtifacts.identity_artifact_reference,
    identityArtifactSha256: scopeAttestation.identity_artifact_sha256,
    identityArtifactSizeBytes: scopeAttestation.identity_artifact_size_bytes,
    permissionArtifactReference: scopeArtifacts.permission_artifact_reference,
    permissionArtifactSha256: scopeAttestation.permission_artifact_sha256,
    permissionArtifactSizeBytes: scopeAttestation.permission_artifact_size_bytes,
    enumerationArtifactReference: scopeArtifacts.enumeration_artifact_reference,
    enumerationArtifactSha256: scopeAttestation.enumeration_artifact_sha256,
    enumerationArtifactSizeBytes: scopeAttestation.enumeration_artifact_size_bytes,
    auditArtifactReference: scopeArtifacts.audit_artifact_reference,
    auditArtifactSha256: scopeAttestation.audit_artifact_sha256,
    auditArtifactSizeBytes: scopeAttestation.audit_artifact_size_bytes,
    sourceCollectionRunReferences: sourceRuns,
    attestedAt: now,
  });
  scopeAttestation.attestation_signature = sign(null, Buffer.from(scopeClaims, 'utf8'), scopePrivateKey).toString('base64url');

  const manifest = {
    schema: 'factoryos.external-store-inventory/v5',
    manifest_id: manifestId,
    tenant_id: tenantId,
    category_code: categoryCode,
    generated_at: now,
    scope,
    scope_sha256: scopeSha256,
    inventory_complete: true,
    unclassified_store_count: 0,
    discovered_store_kinds: ['OBJECT_STORAGE', 'CACHE', 'BACKUP'],
    sources,
    provider_scope_attestations: [scopeAttestation],
  };
  return {
    bytes: Buffer.from(JSON.stringify(manifest), 'utf8'),
    trustJson: JSON.stringify(trustedKeys),
    scopeTrustJson: JSON.stringify([{
      keyId: scopeKeyId,
      ownerReference: scopeOwnerReference,
      providerReferences: [providerReference],
      publicKeyPem: scopePublicKey.export({ type: 'spki', format: 'pem' }).toString(),
    }]),
    scopeArtifactBytes: artifactBytes,
  };
}

function canonicalClaims(body) {
  return JSON.stringify({
    schema: 'factoryos.external-copy-coverage-evidence-attestation/v1',
    attestationKeyId: body.attestation_key_id,
    attestationOwnerReference: body.attestation_owner_reference,
    tenantId,
    categoryCode: body.category_code,
    storeKind: body.store_kind,
    disposition: body.disposition,
    evidenceReference: body.evidence_reference,
    evidenceSha256: body.evidence_sha256,
    evidenceAt: new Date(body.evidence_at).toISOString(),
    dataOwnerReference: body.data_owner_reference,
    infrastructureOwnerReference: body.infrastructure_owner_reference,
    policyReference: body.policy_reference,
    reason: body.reason.trim(),
  });
}

test('external coverage signer hashes the local evidence file and emits a verifiable store-kind signature', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-external-copy-attestation-'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keyPath = join(directory, 'owner-private.pem');
    const evidencePath = join(directory, 'evidence-pack.bin');
    const payloadPath = join(directory, 'payload.json');
    const evidence = Buffer.from('synthetic exhaustive external provider inventory evidence', 'utf8');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(evidencePath, evidence);
    const payload = {
      category_code: 'BUSINESS_DATA',
      store_kind: 'OBJECT_STORAGE',
      disposition: 'NOT_APPLICABLE',
      evidence_reference: 'external.inventory.object-storage.v1',
      evidence_sha256: createHash('sha256').update(evidence).digest('hex'),
      evidence_at: new Date().toISOString(),
      attestation_key_id: 'external-copy-owner-test-v1',
      attestation_owner_reference: 'owner.infrastructure.v1',
      data_owner_reference: 'owner.data.v1',
      infrastructure_owner_reference: 'owner.infrastructure.v1',
      policy_reference: 'policy.retention.v1',
      reason: 'Exhaustive provider inventory returned no matching copies',
      idempotency_key: 'external-copy-inventory-v1',
    };
    writeFileSync(payloadPath, JSON.stringify(payload));
    const result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const signedBody = JSON.parse(result.stdout);
    assert.match(signedBody.attestation_signature, /^[A-Za-z0-9_-]{86}$/);
    assert.equal(verify(
      null,
      Buffer.from(canonicalClaims(signedBody), 'utf8'),
      publicKey,
      Buffer.from(signedBody.attestation_signature, 'base64url'),
    ), true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('external coverage signer rejects unknown store kinds and path-like evidence references', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-external-copy-attestation-reject-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const keyPath = join(directory, 'owner-private.pem');
    const evidencePath = join(directory, 'evidence-pack.bin');
    const payloadPath = join(directory, 'payload.json');
    const evidence = Buffer.from('inventory evidence', 'utf8');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(evidencePath, evidence);
    const base = {
      category_code: 'BUSINESS_DATA', store_kind: 'NEW_UNKNOWN_STORE',
      disposition: 'UNRESOLVED', evidence_reference: 'external.inventory.v1',
      evidence_sha256: createHash('sha256').update(evidence).digest('hex'),
      evidence_at: new Date().toISOString(), attestation_key_id: 'external-copy-test-v1',
      attestation_owner_reference: 'owner.infrastructure.v1', data_owner_reference: 'owner.data.v1',
      infrastructure_owner_reference: 'owner.infrastructure.v1', policy_reference: 'policy.retention.v1',
      reason: 'Unknown store needs review', idempotency_key: 'unknown-store-v1',
    };
    writeFileSync(payloadPath, JSON.stringify(base));
    let result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /store_kind is not in the required external-store catalog/);
    writeFileSync(payloadPath, JSON.stringify({ ...base, store_kind: 'OBJECT_STORAGE', evidence_reference: '../outside' }));
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /single opaque artifact identifier/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('external coverage signer allows only fail-closed dispositions for an unclassified external store', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-external-copy-attestation-unclassified-'));
  const priorSourceTrust = process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON;
  const priorScopeTrust = process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const keyPath = join(directory, 'owner-private.pem');
    const evidencePath = join(directory, 'evidence-pack.bin');
    const payloadPath = join(directory, 'payload.json');
    const evidence = Buffer.from('unclassified external source inventory', 'utf8');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(evidencePath, evidence);
    const payload = {
      category_code: 'BUSINESS_DATA', store_kind: 'UNCLASSIFIED_EXTERNAL_STORE',
      disposition: 'SUPPORTED', evidence_reference: 'external.inventory.unclassified.v1',
      evidence_sha256: createHash('sha256').update(evidence).digest('hex'),
      evidence_at: new Date().toISOString(), attestation_key_id: 'external-copy-test-v1',
      attestation_owner_reference: 'owner.infrastructure.v1', data_owner_reference: 'owner.data.v1',
      infrastructure_owner_reference: 'owner.infrastructure.v1', policy_reference: 'policy.retention.v1',
      reason: 'A newly discovered provider store has not been classified', idempotency_key: 'unclassified-supported-v1',
    };
    writeFileSync(payloadPath, JSON.stringify(payload));
    let result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /cannot be marked SUPPORTED/);
    writeFileSync(payloadPath, JSON.stringify({ ...payload, disposition: 'UNRESOLVED' }));
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).attestation_signature, /^[A-Za-z0-9_-]{86}$/);
    writeFileSync(payloadPath, JSON.stringify({ ...payload, disposition: 'NOT_APPLICABLE' }));
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /complete, current, scope-bound external inventory manifest/);

    const completeEvidence = completeInventoryEvidence();
    process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON = completeEvidence.trustJson;
    process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = completeEvidence.scopeTrustJson;
    const staleSourceManifest = JSON.parse(completeEvidence.bytes.toString('utf8'));
    staleSourceManifest.sources[0].started_at = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
    staleSourceManifest.sources[0].completed_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const staleSourceBytes = Buffer.from(JSON.stringify(staleSourceManifest), 'utf8');
    writeFileSync(evidencePath, staleSourceBytes);
    const acceptedPayload = {
      ...payload,
      disposition: 'NOT_APPLICABLE',
      evidence_sha256: createHash('sha256').update(staleSourceBytes).digest('hex'),
    };
    writeFileSync(payloadPath, JSON.stringify(acceptedPayload));
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /within 24 hours before manifest generation/);

    const invalidSourceManifest = JSON.parse(completeEvidence.bytes.toString('utf8'));
    invalidSourceManifest.sources[0].item_count = 7;
    const tamperedBytes = Buffer.from(JSON.stringify(invalidSourceManifest), 'utf8');
    writeFileSync(evidencePath, tamperedBytes);
    acceptedPayload.evidence_sha256 = createHash('sha256').update(tamperedBytes).digest('hex');
    writeFileSync(payloadPath, JSON.stringify(acceptedPayload));
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /source receipt signature does not match its claims/);

    writeFileSync(evidencePath, completeEvidence.bytes);
    acceptedPayload.evidence_sha256 = createHash('sha256').update(completeEvidence.bytes).digest('hex');
    writeFileSync(payloadPath, JSON.stringify(acceptedPayload));
    delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON;
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /independent source receipt trust is not configured/);

    process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON = completeEvidence.trustJson;
    delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /independent provider-scope attester trust is not configured/);

    process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = completeEvidence.scopeTrustJson;
    result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).attestation_signature, /^[A-Za-z0-9_-]{86}$/);
  } finally {
    if (priorSourceTrust === undefined) delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON;
    else process.env.FACTORYOS_EXTERNAL_INVENTORY_SOURCE_TRUSTED_KEYS_JSON = priorSourceTrust;
    if (priorScopeTrust === undefined) delete process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON;
    else process.env.FACTORYOS_EXTERNAL_INVENTORY_SCOPE_TRUSTED_KEYS_JSON = priorScopeTrust;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('external coverage signer refuses a mismatched evidence digest', () => {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-external-copy-attestation-digest-'));
  try {
    const { privateKey } = generateKeyPairSync('ed25519');
    const keyPath = join(directory, 'owner-private.pem');
    const evidencePath = join(directory, 'evidence-pack.bin');
    const payloadPath = join(directory, 'payload.json');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(evidencePath, 'actual evidence');
    writeFileSync(payloadPath, JSON.stringify({
      category_code: 'BUSINESS_DATA', store_kind: 'OBJECT_STORAGE', disposition: 'UNRESOLVED',
      evidence_reference: 'external.inventory.v1', evidence_sha256: 'a'.repeat(64),
      evidence_at: new Date().toISOString(), attestation_key_id: 'external-copy-test-v1',
      attestation_owner_reference: 'owner.infrastructure.v1', data_owner_reference: 'owner.data.v1',
      infrastructure_owner_reference: 'owner.infrastructure.v1', policy_reference: 'policy.retention.v1',
      reason: 'Inventory needs reconciliation', idempotency_key: 'digest-mismatch-v1',
    }));
    const result = spawnSync(process.execPath, [
      script, '--payload', payloadPath, '--evidence-file', evidencePath,
      '--private-key-file', keyPath, '--tenant-id', tenantId,
    ], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Evidence pack digest does not match/);
    assert.doesNotMatch(result.stdout, /attestation_signature/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
