import assert from 'node:assert/strict';
import {
  createHash, generateKeyPairSync, sign, verify,
} from 'node:crypto';
import {
  chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'sign-external-inventory-provider-scope-attestation.mjs');
const tenantId = '28000000-0000-4000-8000-000000000001';
const manifestId = '28000000-0000-4000-8000-000000000099';
const categoryCode = 'BUSINESS_DATA';
const providerReference = 'provider.aws-account-001';
const principalReference = 'principal.aws.inventory-reader';
const principalType = 'FEDERATED_ROLE';
const sessionReference = 'session.inventory.reader.v1';
const scope = {
  provider_references: [providerReference],
  account_references: ['account.001'],
  project_references: ['project.factoryos'],
  region_references: ['region.ap-southeast-1'],
};
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sourceKinds = [
  'TENANT_SCOPE_CATALOG', 'RESOURCE_TYPE_CATALOG', 'IAM_WRITER_PRINCIPALS',
  'REPLICATION_AND_DELIVERY', 'SCHEDULED_AND_DELAYED_WRITERS',
  'RESTORE_AND_DR_PATHS', 'SECONDARY_EXTERNAL_STORES',
];

function sourceRows(now) {
  return sourceKinds.map((kind) => ({
    source_kind: kind,
    collection_run_reference: 'collector-run.' + kind.toLowerCase(),
    started_at: now,
    completed_at: now,
  }));
}

function stableJson(filePath, value) {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  writeFileSync(filePath, bytes, { mode: 0o400 });
  chmodSync(filePath, 0o400);
  return bytes;
}

function createFixture(options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'factoryos-provider-scope-signer-'));
  const now = new Date().toISOString();
  const manifest = {
    schema: 'factoryos.external-store-inventory/v5',
    manifest_id: manifestId,
    tenant_id: tenantId,
    category_code: categoryCode,
    generated_at: now,
    scope: {
      provider_references: [...scope.provider_references],
      account_references: [...scope.account_references],
      project_references: [...scope.project_references],
      region_references: [...scope.region_references],
    },
    scope_sha256: digest(Buffer.from(JSON.stringify(scope), 'utf8')),
    sources: sourceRows(now),
  };
  const accountReferences = [...scope.account_references];
  const projectReferences = [...scope.project_references];
  const regionReferences = [...scope.region_references];
  const providerScopeSha = digest(Buffer.from(JSON.stringify({
    provider_reference: providerReference,
    account_references: accountReferences,
    project_references: projectReferences,
    region_references: regionReferences,
  }), 'utf8'));

  const identity = {
    schema: 'factoryos.external-inventory-provider-identity-observation/v1',
    provider_reference: providerReference,
    principal_reference: principalReference,
    principal_type: principalType,
    session_reference: sessionReference,
    identity_verified: true,
    provider_request_reference: 'provider-request.identity.001',
    observed_at: now,
  };
  const permissions = {
    schema: 'factoryos.external-inventory-read-only-permission-evaluation/v1',
    provider_reference: providerReference,
    principal_reference: principalReference,
    evaluator_reference: 'owner.scope-attester.aws',
    evaluated_scope_sha256: providerScopeSha,
    evaluation_complete: true,
    decision: 'READ_ONLY',
    effective_read_action_count: 7,
    effective_write_actions: [],
    wildcard_write_grants: [],
    unresolved_permission_edges: [],
    policy_snapshot_sha256: digest(Buffer.from('effective-policy-snapshot-v1')),
    evaluated_at: now,
    ...(options.permissionOverrides ?? {}),
  };
  const enumeration = {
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
    ...(options.enumerationOverrides ?? {}),
  };
  const auditEvents = manifest.sources.map((source) => ({
    collection_run_reference: source.collection_run_reference,
    request_reference: 'cloudtrail.request.' + source.source_kind.toLowerCase(),
    operation: 'LIST',
  }));
  if (options.auditMissingRun) auditEvents.pop();
  const audit = {
    schema: 'factoryos.external-inventory-provider-audit-evidence/v1',
    provider_reference: providerReference,
    principal_reference: principalReference,
    audit_coverage_complete: true,
    audit_source_reference: 'cloudtrail.export.account-001',
    coverage_start_utc: new Date(Date.parse(now) - 60_000).toISOString(),
    coverage_end_utc: new Date(Date.parse(now) + 60_000).toISOString(),
    events: auditEvents,
    event_count: auditEvents.length,
    write_event_count: 0,
    ...(options.auditOverrides ?? {}),
  };

  const manifestPath = join(directory, 'manifest.json');
  const attestationPath = join(directory, 'attestation.json');
  const privateKeyPath = join(directory, 'scope-attester-private.pem');
  const identityPath = join(directory, 'identity.json');
  const permissionPath = join(directory, 'permissions.json');
  const enumerationPath = join(directory, 'enumeration.json');
  const auditPath = join(directory, 'audit.json');
  stableJson(manifestPath, manifest);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: options.privateKeyMode ?? 0o400 });
  chmodSync(privateKeyPath, options.privateKeyMode ?? 0o400);

  const identityBytes = stableJson(identityPath, identity);
  const permissionBytes = stableJson(permissionPath, permissions);
  const enumerationBytes = stableJson(enumerationPath, enumeration);
  const auditBytes = stableJson(auditPath, audit);
  const sourceRuns = manifest.sources.map((source) => source.collection_run_reference).sort();
  const references = {
    identity_artifact_reference: 'provider.identity.artifact.001',
    permission_artifact_reference: 'provider.permission.artifact.001',
    enumeration_artifact_reference: 'provider.enumeration.artifact.001',
    audit_artifact_reference: 'provider.audit.artifact.001',
  };
  const unsigned = {
    schema: 'factoryos.external-store-inventory-provider-scope-attestation/v1',
    provider_reference: providerReference,
    principal_reference: principalReference,
    principal_type: principalType,
    session_reference: sessionReference,
    account_references: accountReferences,
    project_references: projectReferences,
    region_references: regionReferences,
    provider_scope_sha256: providerScopeSha,
    ...references,
    source_collection_run_references: sourceRuns,
    attested_at: now,
    attestation_key_id: 'scope-attester.aws.v1',
    attestation_owner_reference: 'owner.scope-attester.aws',
  };
  stableJson(attestationPath, unsigned);
  return {
    directory, now, manifest, manifestPath, attestationPath, privateKeyPath, publicKey,
    identityPath, permissionPath, enumerationPath, auditPath,
    identityBytes, permissionBytes, enumerationBytes, auditBytes, unsigned,
  };
}

function invoke(fixture, options = {}) {
  const args = [
    script,
    '--attestation', fixture.attestationPath,
    '--manifest-file', options.manifestPath ?? fixture.manifestPath,
    '--identity-artifact-file', options.identityPath ?? fixture.identityPath,
    '--permission-artifact-file', options.permissionPath ?? fixture.permissionPath,
    '--enumeration-artifact-file', options.enumerationPath ?? fixture.enumerationPath,
    '--audit-artifact-file', options.auditPath ?? fixture.auditPath,
    '--private-key-file', options.privateKeyPath ?? fixture.privateKeyPath,
  ];
  return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

function canonicalClaims(attestation, fixture) {
  return JSON.stringify({
    schema: 'factoryos.external-store-inventory-provider-scope-attestation/v1',
    attestationKeyId: attestation.attestation_key_id,
    attestationOwnerReference: attestation.attestation_owner_reference,
    tenantId: tenantId.toLowerCase(),
    categoryCode,
    manifestId: manifestId.toLowerCase(),
    scopeSha256: fixture.manifest.scope_sha256,
    providerReference: attestation.provider_reference,
    principalReference: attestation.principal_reference,
    principalType: attestation.principal_type,
    sessionReference: attestation.session_reference,
    accountReferences: attestation.account_references,
    projectReferences: attestation.project_references,
    regionReferences: attestation.region_references,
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
    sourceCollectionRunReferences: attestation.source_collection_run_references,
    attestedAt: attestation.attested_at,
  });
}

test('provider scope signer hashes exact evidence bytes and emits a verifiable independent Ed25519 attestation', () => {
  const fixture = createFixture();
  try {
    const result = invoke(fixture);
    assert.equal(result.status, 0, result.stderr);
    const attestation = JSON.parse(result.stdout);
    assert.match(attestation.attestation_signature, /^[A-Za-z0-9_-]{86}$/);
    assert.equal(attestation.identity_artifact_sha256, digest(fixture.identityBytes));
    assert.equal(attestation.permission_artifact_sha256, digest(fixture.permissionBytes));
    assert.equal(attestation.enumeration_artifact_sha256, digest(fixture.enumerationBytes));
    assert.equal(attestation.audit_artifact_sha256, digest(fixture.auditBytes));
    assert.equal(verify(
      null,
      Buffer.from(canonicalClaims(attestation, fixture), 'utf8'),
      fixture.publicKey,
      Buffer.from(attestation.attestation_signature, 'base64url'),
    ), true);
    assert.deepEqual(attestation.source_collection_run_references, fixture.manifest.sources.map(x => x.collection_run_reference).sort());
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test('provider scope signer rejects raw session-token fields in provider identity evidence', () => {
  const fixture = createFixture();
  try {
    const identity = JSON.parse(fixture.identityBytes.toString('utf8'));
    identity.raw_session_token = 'must-never-be-persisted';
    rmSync(fixture.identityPath, { force: true });
    stableJson(fixture.identityPath, identity);
    const result = invoke(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /do not persist provider credentials or raw session tokens/);
    assert.doesNotMatch(result.stdout, /attestation_signature/);
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test('provider scope signer refuses effective permission sets that contain write actions or unresolved edges', () => {
  const fixture = createFixture({ permissionOverrides: { effective_write_actions: ['s3:PutObject'] } });
  try {
    const result = invoke(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /effective permission evidence is incomplete or includes write capability/);
    assert.doesNotMatch(result.stdout, /attestation_signature/);
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test('provider scope signer refuses audit evidence that does not cover every source collection run', () => {
  const fixture = createFixture({ auditMissingRun: true });
  try {
    const result = invoke(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must include at least one read event for every source collection run/);
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test('provider scope signer refuses non-exhaustive enumeration and insecure provider evidence files', () => {
  const fixture = createFixture({ enumerationOverrides: { pagination_exhausted: false } });
  try {
    const result = invoke(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /provider scope enumeration is incomplete or its resource count does not reconcile/);
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test('provider scope signer refuses writable artifact files, symlinks and exposed private keys', () => {
  const writable = createFixture();
  try {
    chmodSync(writable.permissionPath, 0o600);
    const result = invoke(writable);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /permission artifact must be a non-empty, single-link, read-only regular file/);
  } finally {
    rmSync(writable.directory, { recursive: true, force: true });
  }

  const linked = createFixture();
  try {
    const link = join(linked.directory, 'identity-link.json');
    symlinkSync(linked.identityPath, link);
    const result = invoke(linked, { identityPath: link });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /identity artifact must be a non-empty, single-link, read-only regular file/);
  } finally {
    rmSync(linked.directory, { recursive: true, force: true });
  }

  const exposedKey = createFixture({ privateKeyMode: 0o440 });
  try {
    const result = invoke(exposedKey);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /private-key-file must be owner-only/);
  } finally {
    rmSync(exposedKey.directory, { recursive: true, force: true });
  }
});

test('provider scope signer rejects a manifest whose scope digest or collection run set has drifted', () => {
  const fixture = createFixture();
  try {
    const badManifest = { ...fixture.manifest, scope_sha256: 'f'.repeat(64) };
    const badPath = join(fixture.directory, 'bad-manifest.json');
    stableJson(badPath, badManifest);
    const badDigest = invoke(fixture, { manifestPath: badPath });
    assert.notEqual(badDigest.status, 0);
    assert.match(badDigest.stderr, /manifest.scope_sha256 does not match its canonical scope/);

    const badRuns = JSON.parse(JSON.stringify(fixture.manifest));
    badRuns.sources.pop();
    const badRunsPath = join(fixture.directory, 'bad-source-runs.json');
    stableJson(badRunsPath, badRuns);
    const runMismatch = invoke(fixture, { manifestPath: badRunsPath });
    assert.notEqual(runMismatch.status, 0);
    assert.match(runMismatch.stderr, /all seven source receipts/);
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});
